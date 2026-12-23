import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { BenchRecord } from '../src/recording.ts';
import { sntpService } from '../src/services.ts';

const NTP_UNIX_OFFSET_S = 2_208_988_800;

/** A request as lwIP's SNTP client sends it: version 4, client mode, its transmit time set. */
function request(): Uint8Array {
  const q = new Uint8Array(48);
  q[0] = (4 << 3) | 3;
  q.set([1, 2, 3, 4, 5, 6, 7, 8], 40);
  return q;
}

function ask(q: Uint8Array, answering = true) {
  const records: BenchRecord[] = [];
  const replies: Buffer[] = [];
  const service = sntpService({ name: 'ntp', port: 123, clock: (now) => Date.UTC(2026, 5, 1, 12) + now / 1000,
    answering: () => answering });
  service.receive(q, (r) => replies.push(Buffer.from(r)), { now: () => 1_500_000, record: (r) => records.push(r) });
  return { records, replies };
}

test('a request is answered with the clock at that moment', () => {
  const { records, replies } = ask(request());
  const want = Date.UTC(2026, 5, 1, 12) + 1500;
  assert.equal(replies.length, 1);
  const r = replies[0]!;
  assert.equal(r.length, 48);
  assert.equal(r[0]! & 0x07, 4, 'server mode');
  assert.equal((r[0]! >> 3) & 0x07, 4, 'the client\'s version');
  assert.equal(r[0]! >> 6, 0, 'no leap warning');
  assert.equal(r[1], 1, 'stratum 1');
  assert.deepEqual([...r.subarray(24, 32)], [1, 2, 3, 4, 5, 6, 7, 8], 'originate = the client\'s transmit time');
  const seconds = r.readUInt32BE(40) - NTP_UNIX_OFFSET_S;
  const fraction = r.readUInt32BE(44) / 2 ** 32;
  assert.equal(seconds, Math.floor(want / 1000));
  assert.ok(Math.abs(fraction - 0.5) < 1e-6, `fraction ${fraction}`);
  assert.deepEqual(records, [{ at: 1_500_000, kind: 'ntp', service: 'ntp', time: want }]);
});

test('a server that does not answer still records the request', () => {
  const { records, replies } = ask(request(), false);
  assert.deepEqual(replies, []);
  assert.deepEqual(records, [{ at: 1_500_000, kind: 'ntp', service: 'ntp', time: null }]);
});

test('what is not a client request is ignored', () => {
  const serverMode = request();
  serverMode[0] = (4 << 3) | 4;
  assert.deepEqual(ask(serverMode).replies, []);
  assert.deepEqual(ask(new Uint8Array(12)).records, []);
});
