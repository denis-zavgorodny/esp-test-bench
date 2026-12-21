import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mergeImages } from '../src/firmware.ts';

test('images land at their offsets; gaps and the tail are erased flash', () => {
  const flash = mergeImages([{ offset: 4, data: Uint8Array.of(9, 9) }, { offset: 0, data: Uint8Array.of(1) }], 8);
  assert.deepEqual([...flash], [1, 0xff, 0xff, 0xff, 9, 9, 0xff, 0xff]);
});

test('overlapping images and images past the flash are refused', () => {
  assert.throws(() => mergeImages([{ offset: 0, data: new Uint8Array(4) }, { offset: 2, data: new Uint8Array(1) }]), /overlap/);
  assert.throws(() => mergeImages([{ offset: 6, data: new Uint8Array(4) }], 8), /flash holds 8/);
});
