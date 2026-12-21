/**
 * Gets the pinned esp-emu WASM build: from the cache, or downloaded from
 * Espressif's GitHub release and checked against its SHA-256.
 *
 * esp-emu is Apache-2.0 (Copyright Espressif Systems); its LICENSE is kept
 * next to the files in the cache.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const ESP_EMU_VERSION = '1.6.0';
const ARCHIVE = `esp-emu-${ESP_EMU_VERSION}-wasm.tar.gz`;
const URL = `https://github.com/espressif/esp-emulator/releases/download/v${ESP_EMU_VERSION}/${ARCHIVE}`;
const SHA256 = '781d255ed43d25341c14ee420b4c8ee2d0d80e7c4a7a2287e4abdbd0567e568b';
const FILES = ['esp_emu.js', 'esp_emu_bg.wasm', 'LICENSE'];

function cacheRoot(): string {
  if (process.env.ESP_TEST_BENCH_CACHE) return process.env.ESP_TEST_BENCH_CACHE;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, 'esp-test-bench', 'cache');
  }
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'esp-test-bench');
}

/**
 * Directory with esp_emu.js and esp_emu_bg.wasm.
 * `ESP_TEST_BENCH_ESP_EMU_WASM` points at an unpacked build instead (offline use).
 */
export async function espEmuPackageDir(): Promise<string> {
  const override = process.env.ESP_TEST_BENCH_ESP_EMU_WASM;
  if (override) return override;

  const dir = join(cacheRoot(), 'engines', 'esp-emu-wasm', ESP_EMU_VERSION);
  if (FILES.every((f) => existsSync(join(dir, f)))) return dir;

  const response = await fetch(URL);
  if (!response.ok) throw new Error(`downloading ${URL}: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha256').update(archive).digest('hex');
  if (digest !== SHA256) {
    throw new Error(`${ARCHIVE}: SHA-256 ${digest} does not match the pinned ${SHA256}`);
  }

  // Unpack into a fresh directory of its own, then move only the files we use.
  mkdirSync(join(cacheRoot(), 'tmp'), { recursive: true });
  const staging = mkdtempSync(join(cacheRoot(), 'tmp', 'esp-emu-'));
  try {
    const archivePath = join(staging, ARCHIVE);
    writeFileSync(archivePath, archive);
    const unpacked = join(staging, 'unpacked');
    mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', archivePath, '-C', unpacked]);
    const pkg = join(unpacked, `esp-emu-${ESP_EMU_VERSION}-wasm`, 'www', 'pkg');
    mkdirSync(dir, { recursive: true });
    for (const f of FILES) renameSync(join(pkg, f), join(dir, f));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return dir;
}
