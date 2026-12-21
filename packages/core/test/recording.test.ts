import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Recording, type BenchRecord } from '../src/recording.ts';

function recording(records: BenchRecord[]): Recording {
  const r = new Recording();
  for (const record of records) r.add(record);
  return r;
}

const line = (at: number, text: string): BenchRecord => ({ at, kind: 'uart', port: 0, line: text });

test('runs a few ms apart are the same within the tolerance', () => {
  const a = recording([line(1000, 'boot'), line(1_690_000, 'POST'), { at: 5, kind: 'engine_log', level: 'info', text: 'x' }]);
  const b = recording([line(1000, 'boot'), line(1_693_000, 'POST')]);
  assert.deepEqual(a.compare(b, 10_000), { same: true, maxDriftUs: 3000 });
});

test('drift beyond the tolerance is reported', () => {
  const result = recording([line(0, 'POST')]).compare(recording([line(12_000, 'POST')]), 10_000);
  assert.equal(result.same, false);
  assert.match(!result.same ? result.reason : '', /12\.000 ms apart/);
});

test('a different record or a missing one is reported', () => {
  const different = recording([line(0, 'on')]).compare(recording([line(0, 'off')]), 10_000);
  assert.equal(!different.same && different.reason, 'different records');
  const missing = recording([line(0, 'on'), line(1, 'x')]).compare(recording([line(0, 'on')]), 10_000);
  assert.equal(!missing.same && missing.index, 1);
});

test("the firmware's own log timestamps are masked before comparing", () => {
  const a = recording([line(1_690_000, '[      1555] POST /sensor -> 200'), line(1_700_000, 'I (1560) wifi: up')]);
  const b = recording([line(1_693_000, '[      1558] POST /sensor -> 200'), line(1_703_000, 'I (1563) wifi: up')]);
  assert.equal(a.compare(b, 10_000).same, true);
  assert.equal(a.compare(b, 10_000, (r) => r).same, false);
});
