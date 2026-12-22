/**
 * The firmware a bench runs: a ready image, or a PlatformIO environment the
 * bench builds. Engines take one merged flash image (bootloader, partition
 * table, app at their offsets) and, if there is one, the app's ELF.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import type { FirmwareImage } from '@esp-test-bench/engine-api';

import { benchDir, writeFirmwareHeader } from './ca.ts';
import { withFileLock } from './lock.ts';

const run = promisify(execFile);

export const DEFAULT_WIFI = { ssid: 'esp-test-bench', password: 'esp-test-bench' } as const;

export type FirmwareSource =
  | { kind: 'image'; chip: string; flash: string; elf?: string }
  | { kind: 'platformio'; project: string; env: string };

export interface BuiltFirmware {
  image: FirmwareImage;
  /** The project the firmware was built from; its test CA signs the bench's services. */
  project?: string;
  flashPath: string;
  elfPath?: string;
}

/** Load a merged image as it is. */
export function loadImage(source: Extract<FirmwareSource, { kind: 'image' }>): BuiltFirmware {
  return {
    image: {
      chip: source.chip,
      flash: new Uint8Array(readFileSync(source.flash)),
      elf: source.elf ? new Uint8Array(readFileSync(source.elf)) : undefined,
    },
    flashPath: source.flash,
    elfPath: source.elf,
  };
}

function pio(): string {
  if (process.env.ESP_TEST_BENCH_PIO) return process.env.ESP_TEST_BENCH_PIO;
  const bundled = join(process.env.PLATFORMIO_CORE_DIR ?? join(homedir(), '.platformio'), 'penv',
    process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'pio.exe' : 'pio');
  return existsSync(bundled) ? bundled : 'pio';
}

async function pioJson(args: string[]): Promise<any> {
  const { stdout } = await run(pio(), [...args, '--json-output'], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export class FirmwareBuildError extends Error {
  readonly output: string;

  constructor(message: string, output: string) {
    super(message);
    this.name = 'FirmwareBuildError';
    this.output = output;
  }
}

/**
 * Lay images out at their offsets in one flash image; gaps and the rest of
 * the chip up to `flashSize` are erased flash (0xFF), as on a fresh board.
 */
export function mergeImages(images: Array<{ offset: number; data: Uint8Array }>, flashSize = 0): Uint8Array {
  const sorted = [...images].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    if (prev.offset + prev.data.length > sorted[i]!.offset) {
      throw new Error(`flash images overlap at 0x${sorted[i]!.offset.toString(16)}`);
    }
  }
  const last = sorted.at(-1);
  const used = last ? last.offset + last.data.length : 0;
  if (flashSize && used > flashSize) throw new Error(`images need ${used} bytes; the flash holds ${flashSize}`);
  const size = Math.max(used, flashSize);
  const flash = new Uint8Array(size).fill(0xff);
  for (const { offset, data } of sorted) flash.set(data, offset);
  return flash;
}

const built = new Map<string, Promise<BuiltFirmware>>();

/** The build another worker of the same run (ESP_TEST_BENCH_RUN_ID) made, if there is one. */
function readStamp(path: string, runId: string, wifi: { ssid: string; password: string },
  project: string): BuiltFirmware | undefined {
  try {
    const stamp = JSON.parse(readFileSync(path, 'utf8'));
    if (stamp.runId !== runId || stamp.wifi?.ssid !== wifi.ssid || stamp.wifi?.password !== wifi.password) return undefined;
    return {
      image: { chip: stamp.chip, flash: new Uint8Array(readFileSync(stamp.flashPath)),
        elf: new Uint8Array(readFileSync(stamp.elfPath)) },
      project,
      flashPath: stamp.flashPath,
      elfPath: stamp.elfPath,
    };
  } catch {
    return undefined;
  }
}

/**
 * Build a PlatformIO environment and merge its image. Runs once per process
 * for each project and environment; PlatformIO itself rebuilds only what
 * changed. Before building, writes the project's esp_test_bench.h. Parallel
 * workers build one at a time (a lock in .esp-test-bench): the first builds,
 * the others find nothing left to do.
 */
export function buildPlatformio(source: Extract<FirmwareSource, { kind: 'platformio' }>,
  wifi: { ssid: string; password: string } = DEFAULT_WIFI): Promise<BuiltFirmware> {
  const project = resolve(source.project);
  const id = `${project}\0${source.env}`;
  let result = built.get(id);
  if (!result) {
    result = withFileLock(join(benchDir(project), `build-${source.env}.lock`), async () => {
      // Parallel workers of one test run share the first one's build.
      const stampPath = join(benchDir(project), `build-${source.env}.json`);
      const runId = process.env.ESP_TEST_BENCH_RUN_ID;
      const shared = runId ? readStamp(stampPath, runId, wifi, project) : undefined;
      if (shared) return shared;

      await writeFirmwareHeader(project, { wifi });
      try {
        await run(pio(), ['run', '-e', source.env, '-d', project], { maxBuffer: 64 * 1024 * 1024 });
      } catch (error) {
        const e = error as { stdout?: string; stderr?: string };
        const output = `${e.stdout ?? ''}${e.stderr ?? ''}`;
        throw new FirmwareBuildError(`pio run -e ${source.env} failed in ${project}:\n` +
          output.split('\n').slice(-30).join('\n'), output);
      }

      const metadata = (await pioJson(['project', 'metadata', '-e', source.env, '-d', project]))[source.env];
      const config: Array<[string, Array<[string, unknown]>]> = await pioJson(['project', 'config', '-d', project]);
      const board = String(option(config, source.env, 'board') ?? '');
      if (!board) throw new Error(`no board for PlatformIO environment ${source.env}`);
      const boards: Array<{ id: string; mcu: string; rom: number }> = await pioJson(['boards', board]);
      const info = boards.find((b) => b.id === board);
      if (!info) throw new Error(`PlatformIO does not know board ${board}`);
      const mcu = info.mcu;
      const flashSize = parseSize(option(config, source.env, 'board_upload.flash_size')) ?? info.rom;

      const elfPath: string = metadata.prog_path;
      const appPath = elfPath.replace(/\.elf$/, '.bin');
      const images = [
        ...(metadata.extra?.flash_images ?? []).map((i: { offset: string; path: string }) =>
          ({ offset: Number(i.offset), path: i.path })),
        { offset: Number(metadata.extra?.application_offset ?? 0x10000), path: appPath },
      ];
      const flash = mergeImages(
        images.map((i) => ({ offset: i.offset, data: new Uint8Array(readFileSync(i.path)) })), flashSize);
      const flashPath = join(project, '.pio', 'build', source.env, 'esp-test-bench.bin');
      writeFileSync(flashPath, flash);

      if (runId) writeFileSync(stampPath, JSON.stringify({ runId, wifi, chip: mcu.toLowerCase(), flashPath, elfPath }));
      return {
        image: { chip: mcu.toLowerCase(), flash, elf: new Uint8Array(readFileSync(elfPath)) },
        project,
        flashPath,
        elfPath,
      };
    });
    built.set(id, result);
    result.catch(() => built.delete(id));
  }
  return result;
}

/** An option of an environment, following `extends` and the shared [env] section. */
function option(config: Array<[string, Array<[string, unknown]>]>, env: string, name: string): unknown {
  const sections = new Map(config.map(([section, options]) => [section, new Map(options)]));
  const seen = new Set<string>();
  let section: string | undefined = `env:${env}`;
  while (section && !seen.has(section)) {
    seen.add(section);
    const options = sections.get(section);
    if (options?.has(name)) return options.get(name);
    const parent = options?.get('extends');
    section = (Array.isArray(parent) ? parent[0] : parent) as string | undefined;
  }
  return sections.get('env')?.get(name);
}

/** "4MB", "512KB" or bytes. */
function parseSize(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const match = String(value).trim().match(/^(\d+)\s*(MB|KB|B)?$/i);
  if (!match) throw new Error(`not a flash size: ${String(value)}`);
  const unit = (match[2] ?? 'B').toUpperCase();
  return Number(match[1]) * (unit === 'MB' ? 1 << 20 : unit === 'KB' ? 1 << 10 : 1);
}

export function loadFirmware(source: FirmwareSource, wifi?: { ssid: string; password: string }):
  Promise<BuiltFirmware> {
  return source.kind === 'image' ? Promise.resolve(loadImage(source)) : buildPlatformio(source, wifi);
}
