/**
 * Builds the reference firmware with PlatformIO and merges it into one flash
 * image, as the engines load it.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FirmwareImage } from '@esp-test-bench/engine-api';

const FIRMWARE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'firmware');

/** Arduino-ESP32 flash layout of the classic ESP32. */
const ESP32_LAYOUT: ReadonlyArray<[string, string]> = [
  ['0x1000', 'bootloader.bin'],
  ['0x8000', 'partitions.bin'],
  ['0xe000', 'BOOT_APP0'],
  ['0x10000', 'firmware.bin'],
];

function platformioHome(): string {
  return process.env.PLATFORMIO_CORE_DIR ?? join(homedir(), '.platformio');
}

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of execFileSync('find', [dir, '-type', 'f', '-not', '-path', '*/.pio/*'], { encoding: 'utf8' })
    .split('\n').filter(Boolean)) {
    newest = Math.max(newest, statSync(entry).mtimeMs);
  }
  return newest;
}

/** Build `name` (a directory under firmware/) unless its merged image is newer than its sources. */
export function buildFirmware(name: string, env = 'esp32'): FirmwareImage {
  const project = join(FIRMWARE_DIR, name);
  const build = join(project, '.pio', 'build', env);
  const merged = join(build, 'merged.bin');

  if (!existsSync(merged) || statSync(merged).mtimeMs < newestMtime(project)) {
    execFileSync('pio', ['run', '-e', env, '-d', project], { stdio: ['ignore', 'ignore', 'inherit'] });
    const pio = platformioHome();
    const bootApp0 = join(pio, 'packages', 'framework-arduinoespressif32', 'tools', 'partitions', 'boot_app0.bin');
    const args = ESP32_LAYOUT.flatMap(([offset, file]) =>
      [offset, file === 'BOOT_APP0' ? bootApp0 : join(build, file)]);
    execFileSync(join(pio, 'penv', 'bin', 'python'), [
      join(pio, 'packages', 'tool-esptoolpy', 'esptool.py'),
      '--chip', 'esp32', 'merge_bin', '--fill-flash-size', '4MB', '-o', merged, ...args,
    ], { stdio: ['ignore', 'ignore', 'inherit'] });
  }

  return {
    chip: 'esp32',
    flash: new Uint8Array(readFileSync(merged)),
    elf: new Uint8Array(readFileSync(join(build, 'firmware.elf'))),
  };
}
