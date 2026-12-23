import assert from 'node:assert/strict';
import { test } from 'node:test';

import { assignAddresses, type ServiceSpec } from '../src/host.ts';
import type { BenchRecord } from '../src/recording.ts';
import { dnsService } from '../src/services.ts';

/** A query as lwIP sends it: id, RD flag, one question. */
function query(name: string, type = 1, id = 0xbbca): Uint8Array {
  const labels = name.split('.').flatMap((l) => [l.length, ...Buffer.from(l)]);
  return new Uint8Array([id >> 8, id & 0xff, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, ...labels, 0, type >> 8, type & 0xff, 0, 1]);
}

function ask(hosts: Record<string, string>, q: Uint8Array) {
  const records: BenchRecord[] = [];
  const replies: Buffer[] = [];
  dnsService({ hosts }).receive(q, (r) => replies.push(Buffer.from(r)), { now: () => 5, record: (r) => records.push(r) });
  return { records, replies };
}

test('a known name is answered with its address', () => {
  const q = query('API.example.com');
  const { records, replies } = ask({ 'api.example.com': '198.51.100.1' }, q);
  assert.equal(replies.length, 1);
  const r = replies[0]!;
  assert.equal(r.readUInt16BE(0), 0xbbca, 'same id');
  assert.equal(r[2]! & 0x80, 0x80, 'a response');
  assert.equal(r[3]! & 0x0f, 0, 'no error');
  assert.equal(r.readUInt16BE(6), 1, 'one answer');
  assert.deepEqual([...r.subarray(r.length - 4)], [198, 51, 100, 1]);
  assert.deepEqual(r.subarray(12, q.length), Buffer.from(q.subarray(12)), 'the question is echoed');
  assert.deepEqual(records, [{ at: 5, kind: 'dns', name: 'api.example.com', type: 'A', answer: '198.51.100.1', known: true }]);
});

test('an unknown name gets "no such name" at once', () => {
  const { records, replies } = ask({}, query('pool.ntp.org'));
  assert.equal(replies[0]![3]! & 0x0f, 3, 'NXDOMAIN');
  assert.equal(replies[0]!.readUInt16BE(6), 0);
  assert.equal(records[0]?.kind === 'dns' && records[0].known, false);
});

test('a known name has no IPv6 address', () => {
  const { records, replies } = ask({ 'api.example.com': '198.51.100.1' }, query('api.example.com', 28));
  assert.equal(replies[0]![3]! & 0x0f, 0, 'the name exists');
  assert.equal(replies[0]!.readUInt16BE(6), 0, 'but no AAAA record');
  assert.deepEqual(records.map((r) => r.kind === 'dns' && [r.type, r.answer]), [['AAAA', null]]);
});

test('what is not a DNS query is ignored', () => {
  assert.deepEqual(ask({}, new Uint8Array([1, 2, 3])).replies, []);
  const response = query('a.b');
  response[2]! |= 0x80;
  assert.deepEqual(ask({}, response).replies, []);
});

test('named services get addresses: their own, or one per name from TEST-NET-2', () => {
  const specs: ServiceSpec[] = [
    { type: 'http', name: 'api', host: 'api.example.com', port: 443 },
    { type: 'http', name: 'plain', host: 'API.example.com', port: 80 },
    { type: 'http', name: 'fixed', host: 'fixed.example.com', ip: '198.51.100.1', port: 443 },
    { type: 'http', name: 'other', host: 'other.example.com', port: 443 },
    { type: 'http', name: 'byip', ip: '10.0.2.1', port: 443 },
    { type: 'ntp', name: 'ntp', host: 'pool.ntp.org' },
  ];
  const hosts = assignAddresses(specs);
  assert.deepEqual(hosts, {
    'fixed.example.com': '198.51.100.1', 'api.example.com': '198.51.100.2', 'other.example.com': '198.51.100.3',
    'pool.ntp.org': '198.51.100.4' });
  assert.deepEqual(specs.map((s) => s.ip),
    ['198.51.100.2', '198.51.100.2', '198.51.100.1', '198.51.100.3', '10.0.2.1', '198.51.100.4']);
});

test('one name cannot be at two addresses', () => {
  assert.throws(() => assignAddresses([
    { type: 'http', name: 'a', host: 'x.example.com', ip: '10.0.2.1', port: 443 },
    { type: 'http', name: 'b', host: 'x.example.com', ip: '10.0.2.2', port: 80 },
  ]), /already at 10\.0\.2\.1/);
});
