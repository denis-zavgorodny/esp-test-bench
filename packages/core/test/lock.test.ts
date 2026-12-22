import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { withFileLock } from '../src/lock.ts';

test('withFileLock runs holders one at a time and removes the lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'etb-lock-'));
  try {
    const lock = join(dir, 'x.lock');
    const events: string[] = [];
    const holder = (name: string) => withFileLock(lock, async () => {
      events.push(`${name} in`);
      await sleep(50);
      events.push(`${name} out`);
    });
    await Promise.all([holder('a'), holder('b'), holder('c')]);
    for (let i = 0; i < events.length; i += 2) {
      assert.equal(events[i]!.split(' ')[0], events[i + 1]!.split(' ')[0], `no overlap: ${events.join(', ')}`);
    }
    assert.ok(!existsSync(lock));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a lock left by a process that is gone is taken over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'etb-lock-'));
  try {
    const lock = join(dir, 'x.lock');
    writeFileSync(lock, '2147483646'); // no such process
    assert.equal(await withFileLock(lock, async () => 'ran', 2000), 'ran');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
