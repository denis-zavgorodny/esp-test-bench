import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { tarEntries } from '../src/fetch.ts';

test('tarEntries reads regular files, long names included', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'etb-tar-'));
  try {
    const deep = join(dir, 'src', 'a'.repeat(60), 'b'.repeat(60));
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(dir, 'src', 'short.txt'), 'short');
    writeFileSync(join(deep, 'long.bin'), Buffer.alloc(1300, 7));
    const archive = execFileSync('tar', ['-cf', '-', '-C', dir, 'src']);
    const files = tarEntries(archive);
    assert.equal(files.get('src/short.txt')?.toString(), 'short');
    const long = `src/${'a'.repeat(60)}/${'b'.repeat(60)}/long.bin`;
    assert.deepEqual(files.get(long), readFileSync(join(deep, 'long.bin')));
    assert.ok(![...files.keys()].some((k) => k.endsWith('/')), 'directories are skipped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
