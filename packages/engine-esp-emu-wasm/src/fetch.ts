/**
 * Gets the pinned esp-emu WASM build: from the cache, or downloaded from
 * Espressif's GitHub release and checked against its SHA-256.
 *
 * esp-emu is Apache-2.0 (Copyright Espressif Systems); its LICENSE is kept
 * next to the files in the cache.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const ESP_EMU_VERSION = '1.6.0';
const ARCHIVE = `esp-emu-${ESP_EMU_VERSION}-wasm.tar.gz`;
const URL = `https://github.com/espressif/esp-emulator/releases/download/v${ESP_EMU_VERSION}/${ARCHIVE}`;
const SHA256 = '781d255ed43d25341c14ee420b4c8ee2d0d80e7c4a7a2287e4abdbd0567e568b';
const FILES = ['esp_emu.js', 'esp_emu_bg.wasm', 'LICENSE'];
/**
 * What runs virtual parts, from the release's www/ folder: the glue that runs
 * one part (part-worker.js), what it imports, and the parts themselves
 * (www/*.wasm), kept under cosim/ and parts/.
 */
const COSIM_FILES = ['part-worker.js', 'cosim.js', 'vendor/esp_cosim_pb.js'];
/** Written last, so its presence means the entry is complete. */
const PARTS_INDEX = 'parts/index.json';

function cacheRoot(): string {
  if (process.env.ESP_TEST_BENCH_CACHE) return process.env.ESP_TEST_BENCH_CACHE;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, 'esp-test-bench', 'cache');
  }
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'esp-test-bench');
}

/**
 * Directory with esp_emu.js and esp_emu_bg.wasm, and with cosim/ and parts/
 * (see COSIM_FILES). `ESP_TEST_BENCH_ESP_EMU_WASM` points at an unpacked
 * build instead (offline use): the release's www/pkg/ folder, whose parent
 * www/ then has the parts.
 */
export async function espEmuPackageDir(): Promise<string> {
  const override = process.env.ESP_TEST_BENCH_ESP_EMU_WASM;
  if (override) return override;

  const dir = join(cacheRoot(), 'engines', 'esp-emu-wasm', ESP_EMU_VERSION);
  if (complete(dir)) return dir;

  const response = await fetch(URL);
  if (!response.ok) throw new Error(`downloading ${URL}: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(archive).digest('hex');
  if (digest !== SHA256) {
    throw new Error(`${ARCHIVE}: SHA-256 ${digest} does not match the pinned ${SHA256}`);
  }

  // Take only the files we use out of the archive, in Node: no `tar` on PATH is
  // needed (on Windows, Git Bash's GNU tar reads C:\... as a remote host).
  const www = `esp-emu-${ESP_EMU_VERSION}-wasm/www/`;
  const entries = tarEntries(gunzipSync(archive));
  const take = (from: string, to: string) => {
    const data = entries.get(www + from);
    if (!data) throw new Error(`${ARCHIVE}: ${www + from} is missing`);
    return [to, data] as const;
  };
  const parts = [...entries.keys()]
    .filter((name) => name.startsWith(www) && /^[a-z0-9_]+\.wasm$/.test(name.slice(www.length)))
    .map((name) => name.slice(www.length, -'.wasm'.length))
    .sort();
  const wanted = [
    ...FILES.map((f) => take(`pkg/${f}`, f)),
    ...COSIM_FILES.map((f) => take(f, `cosim/${f}`)),
    ...parts.map((part) => take(`${part}.wasm`, `parts/${part}.wasm`)),
    [PARTS_INDEX, Buffer.from(JSON.stringify(parts))] as const,
  ];

  // Parallel workers may download at the same time. Each writes a directory of
  // its own next to the cache entry and renames the whole directory into place:
  // the first rename wins, the others find the entry complete and drop theirs.
  // Files are never renamed over ones another process may have open (Windows
  // refuses that with EPERM).
  const parent = dirname(dir);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, `${ESP_EMU_VERSION}.tmp-`));
  try {
    for (const [f, data] of wanted) {
      mkdirSync(dirname(join(staging, f)), { recursive: true });
      writeFileSync(join(staging, f), data);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(staging, dir);
        return dir;
      } catch (error) {
        if (complete(dir)) return dir; // another worker was first
        if (attempt > 0 || !existsSync(dir)) throw error;
        // An incomplete entry, left by an older version that wrote file by file.
        rmSync(dir, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function complete(dir: string): boolean {
  // An entry from before parts were taken lacks PARTS_INDEX, and is replaced.
  return [...FILES, PARTS_INDEX].every((f) => existsSync(join(dir, f)));
}

/** Where the parts and the glue that runs them are, for the build in `packageDir`. */
export function cosimDirs(packageDir: string): { cosim: string; parts: string } {
  if (existsSync(join(packageDir, PARTS_INDEX))) {
    return { cosim: join(packageDir, 'cosim'), parts: join(packageDir, 'parts') };
  }
  const www = dirname(packageDir); // an unpacked release, given as its www/pkg/
  return { cosim: www, parts: www };
}

/**
 * The regular files of a tar archive by path. Understands ustar names with a
 * prefix, GNU long names and pax `path` records; other entries are skipped.
 */
export function tarEntries(tar: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const text = (from: number, length: number) => {
    const field = tar.subarray(from, from + length);
    const end = field.indexOf(0);
    return field.subarray(0, end === -1 ? length : end).toString('utf8');
  };
  let offset = 0;
  let nextName: string | undefined;
  while (offset + 512 <= tar.length) {
    const header = offset;
    if (tar.subarray(header, header + 512).every((b) => b === 0)) break; // end of archive
    const size = parseInt(text(header + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(tar[header + 156] || 0x30);
    const body = tar.subarray(header + 512, header + 512 + size);
    offset = header + 512 + Math.ceil(size / 512) * 512;

    if (type === 'L') { // GNU long name for the next entry
      nextName = body.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (type === 'x') { // pax extended header for the next entry
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
      if (path) nextName = path[1];
      continue;
    }
    const prefix = text(header + 345, 155);
    const name = nextName ?? (prefix ? `${prefix}/${text(header, 100)}` : text(header, 100));
    nextName = undefined;
    if (type === '0' || type === '\0' || type === '7') files.set(name.replace(/^\.\//, ''), Buffer.from(body));
  }
  return files;
}
