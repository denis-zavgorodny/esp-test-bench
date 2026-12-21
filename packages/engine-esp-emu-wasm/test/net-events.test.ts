import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseNetEvents } from '../src/index.ts';

function frame(type: number, body: number[]): number[] {
  const len = body.length + 1;
  return [len & 0xff, (len >> 8) & 0xff, 0, 0, type, ...body];
}

test('parses TCP open, data and close, and UDP', () => {
  const buf = Uint8Array.from([
    ...frame(1, [7, 0, 0, 0, 10, 0, 2, 1, 0xfb, 0x20]),         // open flow 7 to 10.0.2.1:8443
    ...frame(2, [7, 0, 0, 0, 0x68, 0x69]),                       // "hi"
    ...frame(3, [7, 0, 0, 0, 1]),                                // reset
    ...frame(4, [0x40, 0x9c, 192, 168, 4, 1, 0x0f, 0x27, 0x70]), // 40000 -> 192.168.4.1:9999 "p"
  ]);
  assert.deepEqual(parseNetEvents(buf, 5), [
    { kind: 'tcp_open', at: 5, flow: 7, ip: '10.0.2.1', port: 8443 },
    { kind: 'tcp_data', at: 5, flow: 7, data: Uint8Array.from([0x68, 0x69]) },
    { kind: 'tcp_close', at: 5, flow: 7, reset: true },
    { kind: 'udp', at: 5, srcPort: 40000, ip: '192.168.4.1', port: 9999, data: Uint8Array.from([0x70]) },
  ]);
});
