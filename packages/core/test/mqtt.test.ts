import assert from 'node:assert/strict';
import { duplexPair } from 'node:stream';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';

import { mqttBroker, mqttString, packet, readRemainingLength, topicMatches, validFilter,
  type MqttBrokerOptions } from '../src/mqtt.ts';
import type { BenchRecord } from '../src/recording.ts';
import type { ServiceContext } from '../src/services.ts';

const CONNECT = 1, PUBLISH = 3, PUBACK = 4, PUBREC = 5, PUBREL = 6, SUBSCRIBE = 8, PINGREQ = 12, DISCONNECT = 14;

interface Packet { type: number; flags: number; body: Buffer }

function parse(stream: Buffer): Packet[] {
  const out: Packet[] = [];
  let at = 0;
  while (at < stream.length) {
    const length = readRemainingLength(stream, at + 1)!;
    const start = at + 1 + length.bytes;
    out.push({ type: stream[at]! >> 4, flags: stream[at]! & 0x0f, body: stream.subarray(start, start + length.value) });
    at = start + length.value;
  }
  return out;
}

function u16(n: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
}

interface ConnectOptions {
  clientId?: string;
  keepalive?: number;
  will?: { topic: string; payload: string; qos?: number; retain?: boolean };
  username?: string;
  password?: string;
  protocol?: string;
  level?: number;
}

function connect(o: ConnectOptions = {}): Buffer {
  let flags = 0x02; // clean session
  const payload = [mqttString(o.clientId ?? 'lamp')];
  if (o.will) {
    flags |= 0x04 | ((o.will.qos ?? 0) << 3) | (o.will.retain ? 0x20 : 0);
    payload.push(mqttString(o.will.topic), mqttString(o.will.payload));
  }
  if (o.username !== undefined) {
    flags |= 0x80;
    payload.push(mqttString(o.username));
  }
  if (o.password !== undefined) {
    flags |= 0x40;
    payload.push(mqttString(o.password));
  }
  return packet(CONNECT, 0, Buffer.concat([mqttString(o.protocol ?? 'MQTT'), Buffer.from([o.level ?? 4, flags]),
    u16(o.keepalive ?? 15), ...payload]));
}

function publish(topic: string, payload: string, qos = 0, retain = false, id = 1): Buffer {
  return packet(PUBLISH, (qos << 1) | (retain ? 1 : 0),
    Buffer.concat([mqttString(topic), qos > 0 ? u16(id) : Buffer.alloc(0), Buffer.from(payload)]));
}

function subscribe(filter: string, qos = 0, id = 1): Buffer {
  return packet(SUBSCRIBE, 0x02, Buffer.concat([u16(id), mqttString(filter), Buffer.from([qos])]));
}

/** A broker with a fake bench around it: a clock the test moves, the records, and client connections. */
function setup(options: Partial<MqttBrokerOptions> = {}) {
  let now = 0;
  const records: BenchRecord[] = [];
  const context: ServiceContext = { now: () => now, record: (r) => records.push(r) };
  const broker = mqttBroker({ name: 'broker', port: 1883, ...options });

  function client() {
    const [firmware, bench] = duplexPair();
    const received: Buffer[] = [];
    let ended = false;
    firmware.on('data', (chunk: Buffer) => received.push(chunk));
    firmware.on('end', () => { ended = true; });
    firmware.on('close', () => { ended = true; });
    bench.on('close', () => { ended = true; }); // the broker reset it
    broker.connect(bench, context);
    return {
      async send(...packets: Buffer[]) {
        for (const p of packets) firmware.write(p);
        for (let i = 0; i < 5; i++) await nextTurn();
      },
      packets: () => parse(Buffer.concat(received)),
      take() {
        const all = parse(Buffer.concat(received));
        received.length = 0;
        return all;
      },
      get ended() { return ended; },
      close: () => firmware.end(),
    };
  }

  return {
    broker, records, client,
    of: <K extends BenchRecord['kind']>(kind: K) => records.filter((r) => r.kind === kind) as Extract<BenchRecord, { kind: K }>[],
    async advance(seconds: number) {
      now += seconds * 1e6;
      broker.tick!(context);
      for (let i = 0; i < 5; i++) await nextTurn();
    },
  };
}

test('topic filters: + is one level, # the rest, and wildcards skip $ topics at the start', () => {
  assert.ok(topicMatches('home/+/state', 'home/lamp/state'));
  assert.ok(!topicMatches('home/+/state', 'home/lamp/x/state'));
  assert.ok(topicMatches('home/#', 'home/lamp/state'));
  assert.ok(topicMatches('home/#', 'home'));
  assert.ok(topicMatches('#', 'anything/at/all'));
  assert.ok(!topicMatches('#', '$SYS/load'));
  assert.ok(!topicMatches('+/load', '$SYS/load'));
  assert.ok(topicMatches('$SYS/#', '$SYS/load'));
  assert.ok(!topicMatches('home/lamp', 'home/lamp/state'));
  assert.ok(validFilter('home/+/#'));
  assert.ok(!validFilter('home/#/state'));
  assert.ok(!validFilter('home/la+'));
  assert.ok(!validFilter(''));
});

test('CONNECT is accepted and recorded with its will and login', async () => {
  const bench = setup();
  const c = bench.client();
  await c.send(connect({ will: { topic: 'home/lamp/status', payload: 'offline', qos: 1, retain: true },
    username: 'lamp', password: 'secret' }));
  assert.deepEqual(c.packets().map((p) => [p.type, [...p.body]]), [[2, [0, 0]]]);
  assert.deepEqual(bench.of('mqtt_connect'), [{ at: 0, service: 'broker', kind: 'mqtt_connect', client_id: 'lamp',
    protocol: 'MQTT 4', clean: true, keepalive_s: 15, username: 'lamp',
    will: { topic: 'home/lamp/status', payload: 'offline', qos: 1, retain: true }, return_code: 0 }]);
});

test('a wrong login is refused with return code 4 and the connection closes', async () => {
  const bench = setup({ username: 'lamp', password: 'secret' });
  const c = bench.client();
  await c.send(connect({ username: 'lamp', password: 'wrong' }));
  assert.deepEqual(c.packets().map((p) => [p.type, [...p.body]]), [[2, [0, 4]]]);
  assert.ok(c.ended);
  assert.equal(bench.of('mqtt_connect')[0]!.return_code, 4);
});

test('MQTT 3.1 (MQIsdp) is accepted, other protocols get return code 1', async () => {
  const bench = setup();
  const old = bench.client();
  await old.send(connect({ protocol: 'MQIsdp', level: 3 }));
  assert.equal([...old.packets()[0]!.body][1], 0);
  const v5 = bench.client();
  await v5.send(connect({ clientId: 'other', level: 5 }));
  assert.equal([...v5.packets()[0]!.body][1], 1);
});

test('a subscriber gets what matches its filter, at the lower of the two QoS', async () => {
  const bench = setup();
  const lamp = bench.client();
  await lamp.send(connect(), subscribe('home/lamp/+', 1));
  lamp.take();
  bench.broker.publish('home/lamp/set', 'on', 1);
  bench.broker.publish('home/other/set', 'on', 1);
  await lamp.send();
  const [p, ...rest] = lamp.take();
  assert.equal(rest.length, 0);
  assert.equal(p!.type, PUBLISH);
  assert.equal((p!.flags >> 1) & 3, 1, 'QoS 1');
  assert.equal(p!.body.subarray(2, 2 + 13).toString(), 'home/lamp/set');
  assert.equal(p!.body.subarray(17).toString(), 'on');
  assert.equal(bench.of('mqtt_delivered').length, 1);
});

test('QoS 1 and 2 from the client are acknowledged, and a QoS 2 resend is routed once', async () => {
  const bench = setup();
  const watcher = bench.client();
  await watcher.send(connect({ clientId: 'watcher' }), subscribe('#', 2));
  watcher.take();
  const lamp = bench.client();
  await lamp.send(connect(), publish('a', '1', 1, false, 7), publish('b', '2', 2, false, 8), publish('b', '2', 2, false, 8));
  const acks = lamp.take().slice(1).map((p) => [p.type, p.body.readUInt16BE(0)]);
  assert.deepEqual(acks, [[PUBACK, 7], [PUBREC, 8], [PUBREC, 8]]);
  await lamp.send(packet(PUBREL, 0x02, u16(8)));
  assert.deepEqual(lamp.take().map((p) => p.type), [7]); // PUBCOMP
  assert.deepEqual(watcher.take().map((p) => p.body.subarray(2, 3).toString()), ['a', 'b']);
});

test('a retained message goes to each new subscriber with the retain flag, and an empty one clears it', async () => {
  const bench = setup();
  bench.broker.publish('home/lamp/set', 'on', 0, true);
  const lamp = bench.client();
  await lamp.send(connect(), subscribe('home/lamp/set'));
  const delivered = lamp.take().filter((p) => p.type === PUBLISH);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]!.flags & 1, 1, 'retain flag');
  bench.broker.publish('home/lamp/set', '', 0, true);
  const later = bench.client();
  await later.send(connect({ clientId: 'later' }), subscribe('home/lamp/set'));
  assert.equal(later.take().filter((p) => p.type === PUBLISH).length, 0);
});

test('the will goes out when the connection is dropped, not after DISCONNECT', async () => {
  const bench = setup();
  const watcher = bench.client();
  await watcher.send(connect({ clientId: 'watcher' }), subscribe('home/lamp/status'));
  const will = { topic: 'home/lamp/status', payload: 'offline', retain: true };
  const polite = bench.client();
  await polite.send(connect({ will }), packet(DISCONNECT, 0));
  bench.broker.drop(); // drops the watcher too, so connect it again
  const watcher2 = bench.client();
  await watcher2.send(connect({ clientId: 'watcher' }), subscribe('home/lamp/status'));
  assert.deepEqual(bench.of('mqtt_publish').filter((r) => r.by === 'will').map((r) => r.client_id), []);
  const rude = bench.client();
  await rude.send(connect({ will }));
  rude.close();
  await rude.send();
  const wills = bench.of('mqtt_publish').filter((r) => r.by === 'will');
  assert.deepEqual(wills.map((r) => [r.client_id, r.payload]), [['lamp', 'offline']]);
  assert.deepEqual(bench.of('mqtt_disconnect').map((r) => [r.client_id, r.reason]),
    [['lamp', 'disconnect'], ['watcher', 'dropped'], ['lamp', 'closed']]);
});

test('keep-alive: a client silent for 1.5 times its interval is disconnected; a ping keeps it', async () => {
  const bench = setup();
  const c = bench.client();
  await c.send(connect({ keepalive: 10 }));
  await bench.advance(14);
  await c.send(packet(PINGREQ, 0));
  assert.deepEqual(c.take().map((p) => p.type), [2, 13]);
  await bench.advance(14);
  assert.ok(!c.ended);
  await bench.advance(2);
  assert.ok(c.ended);
  assert.deepEqual(bench.of('mqtt_disconnect').map((r) => r.reason), ['keepalive']);
});

test('a second connection with the same client id takes the session over', async () => {
  const bench = setup();
  const first = bench.client();
  await first.send(connect());
  const second = bench.client();
  await second.send(connect());
  assert.ok(first.ended);
  assert.ok(!second.ended);
  assert.deepEqual(bench.of('mqtt_disconnect').map((r) => r.reason), ['taken_over']);
});

test('fail: a CONNACK code refuses, "timeout" answers nothing, "down" closes and refuses', async () => {
  const bench = setup();
  bench.broker.fail(3);
  const refused = bench.client();
  await refused.send(connect());
  assert.deepEqual([...refused.packets()[0]!.body], [0, 3]);

  bench.broker.fail('timeout');
  const silent = bench.client();
  await silent.send(connect({ clientId: 'silent' }));
  assert.deepEqual(silent.packets(), []);
  assert.ok(!silent.ended);

  bench.broker.fail(undefined);
  const open = bench.client();
  await open.send(connect({ clientId: 'open' }));
  assert.equal(bench.broker.accepting!(), true);
  bench.broker.fail('down');
  await open.send();
  assert.ok(open.ended);
  assert.equal(bench.broker.accepting!(), false);
});

test('a packet before CONNECT is a protocol error: recorded, and the connection reset', async () => {
  const bench = setup();
  const c = bench.client();
  await c.send(subscribe('x'));
  assert.ok(c.ended);
  assert.deepEqual(bench.of('mqtt_protocol_error').map((r) => r.reason), ['packet type 8 before CONNECT']);
});

test('a payload that is not UTF-8 is recorded in hex', async () => {
  const bench = setup();
  const c = bench.client();
  await c.send(connect(), packet(PUBLISH, 0, Buffer.concat([mqttString('raw'), Buffer.from([0xff, 0x00])])));
  const [r] = bench.of('mqtt_publish');
  assert.equal(r!.payload, null);
  assert.equal(r!.payload_hex, 'ff00');
});
