/**
 * An MQTT 3.1.1 broker for the bench, written for it rather than borrowed:
 * keep-alive and every other timeout count emulated time, so a test that
 * runs five emulated minutes sees the same disconnects in two host seconds
 * on any machine. The broker serves the firmware's connections (MQTT 3.1
 * too) and records everything it sees and sends.
 *
 * Built: QoS 0, 1 and 2 both ways, retained messages, wildcard filters
 * (`+`, `#`), will messages, keep-alive, login, client take-over, TLS.
 * Not built: persistent sessions (every session is clean, so CONNACK never
 * reports one present), messages queued for a client that is offline, and
 * resending unacknowledged messages.
 */
import type { Duplex } from 'node:stream';
import { TLSSocket, createSecureContext } from 'node:tls';

import type { Microseconds } from '@esp-test-bench/engine-api';

import type { BenchRecord } from './recording.ts';
import type { Endpoint, ServiceContext, TcpService, TlsOptions } from './services.ts';

export type MqttQos = 0 | 1 | 2;

/**
 * How the broker fails, from the moment it is set:
 * - "down": open connections close and new ones are refused, as when the broker stops;
 * - "timeout": connections open, but the broker answers nothing, keep-alive pings included;
 * - a number 1–5: CONNACK refuses each new connection with that return code
 *   (3 is "server unavailable", 4 "bad user name or password", 5 "not authorized").
 */
export type MqttFailure = 'down' | 'timeout' | number;

export interface MqttWill {
  topic: string;
  payload: string;
  qos: MqttQos;
  retain: boolean;
}

/** Why a connection ended, as the broker saw it. */
export type MqttDisconnectReason =
  /** The client sent DISCONNECT: its will is dropped. */
  | 'disconnect'
  /** The client closed the connection without DISCONNECT. */
  | 'closed'
  /** Nothing came from the client for 1.5 times its keep-alive. */
  | 'keepalive'
  /** A new connection with the same client id took the session over. */
  | 'taken_over'
  /** The test dropped it (`drop()`), or the broker went down. */
  | 'dropped'
  /** The client broke the protocol; the broker closed the connection. */
  | 'protocol_error';

export interface MqttBrokerOptions extends Endpoint {
  name: string;
  tls?: TlsOptions;
  /** The login the broker requires; any login, or none, is accepted if left out. */
  username?: string;
  password?: string;
}

export interface MqttBroker extends TcpService {
  /** Publish as the bench: routed to every matching subscription, and kept if `retain`. */
  publish(topic: string, payload: string | Uint8Array, qos?: MqttQos, retain?: boolean): void;
  /** Close every open connection, as a broken link would; wills go out. */
  drop(): void;
  /** Fail from now on (see MqttFailure); undefined: work again. */
  fail(failure: MqttFailure | undefined): void;
}

const T = {
  CONNECT: 1, CONNACK: 2, PUBLISH: 3, PUBACK: 4, PUBREC: 5, PUBREL: 6, PUBCOMP: 7,
  SUBSCRIBE: 8, SUBACK: 9, UNSUBSCRIBE: 10, UNSUBACK: 11, PINGREQ: 12, PINGRESP: 13, DISCONNECT: 14,
} as const;

/** The largest packet the broker takes; the ESP32 clients' buffers are far smaller. */
const MAX_PACKET = 1 << 20;

class ProtocolError extends Error {}

/** The fixed header's remaining length: bytes used and value, or undefined if more bytes are needed. */
export function readRemainingLength(buf: Uint8Array, at: number): { value: number; bytes: number } | undefined {
  let value = 0;
  for (let i = 0; i < 4; i++) {
    const byte = buf[at + i];
    if (byte === undefined) return undefined;
    value += (byte & 0x7f) * 128 ** i;
    if ((byte & 0x80) === 0) return { value, bytes: i + 1 };
  }
  throw new ProtocolError('remaining length longer than 4 bytes');
}

export function encodeRemainingLength(n: number): Buffer {
  const out: number[] = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    out.push(byte);
  } while (n > 0);
  return Buffer.from(out);
}

export function packet(type: number, flags: number, body: Uint8Array = new Uint8Array()): Buffer {
  return Buffer.concat([Buffer.from([(type << 4) | flags]), encodeRemainingLength(body.length), body]);
}

export function mqttString(text: string | Uint8Array): Buffer {
  const bytes = typeof text === 'string' ? Buffer.from(text, 'utf8') : Buffer.from(text);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

/** Reads the fields of one packet's body in order. */
class Reader {
  private at = 0;
  private readonly buf: Buffer;

  constructor(buf: Buffer) {
    this.buf = buf;
  }

  get left(): number {
    return this.buf.length - this.at;
  }

  byte(): number {
    if (this.left < 1) throw new ProtocolError('packet too short');
    return this.buf[this.at++]!;
  }

  u16(): number {
    if (this.left < 2) throw new ProtocolError('packet too short');
    const v = this.buf.readUInt16BE(this.at);
    this.at += 2;
    return v;
  }

  binary(): Buffer {
    const n = this.u16();
    if (this.left < n) throw new ProtocolError('string longer than the packet');
    const v = this.buf.subarray(this.at, this.at + n);
    this.at += n;
    return v;
  }

  string(): string {
    const bytes = this.binary();
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ProtocolError('a string that is not UTF-8');
    }
  }

  rest(): Buffer {
    const v = this.buf.subarray(this.at);
    this.at = this.buf.length;
    return v;
  }
}

/** Whether `filter` (with `+` and `#`) matches `topic`; wildcards at the start never match a `$` topic. */
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split('/');
  const t = topic.split('/');
  if (topic.startsWith('$') && (f[0] === '+' || f[0] === '#')) return false;
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true; // "a/#" matches "a" too
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

export function validFilter(filter: string): boolean {
  if (filter.length === 0) return false;
  const levels = filter.split('/');
  return levels.every((level, i) =>
    (level === '#' ? i === levels.length - 1 : !level.includes('#')) && (level === '+' || !level.includes('+')));
}

function validTopic(topic: string): boolean {
  return topic.length > 0 && !topic.includes('+') && !topic.includes('#');
}

/** A payload as the recording keeps it: its text, or null and its bytes in hex if it is not UTF-8. */
function shownPayload(payload: Uint8Array): { payload: string | null; payload_hex?: string } {
  try {
    return { payload: new TextDecoder('utf-8', { fatal: true }).decode(payload) };
  } catch {
    return { payload: null, payload_hex: Buffer.from(payload).toString('hex') };
  }
}

interface Connection {
  socket: Duplex;
  buffer: Buffer;
  /** Set by CONNECT once the broker accepted it. */
  clientId?: string;
  keepaliveUs: Microseconds;
  lastHeard: Microseconds;
  will?: { topic: string; payload: Buffer; qos: MqttQos; retain: boolean };
  /** Filter → the QoS granted for it. */
  subscriptions: Map<string, MqttQos>;
  nextId: number;
  /** QoS 2 messages from the client between PUBLISH and PUBREL: not routed twice. */
  receiving: Set<number>;
  /** Messages to the client that wait for PUBACK, or PUBREC/PUBCOMP. */
  unacked: Set<number>;
  ended: boolean;
}

interface Message {
  topic: string;
  payload: Buffer;
  qos: MqttQos;
}

/** An MQTT broker on `ip:port` (any IP if left out); see the module comment for what it does. */
export function mqttBroker(options: MqttBrokerOptions): MqttBroker {
  const secureContext = options.tls ? createSecureContext(options.tls) : undefined;
  const connections = new Set<Connection>();
  const retained = new Map<string, Message>();
  let failure: MqttFailure | undefined;
  let context: ServiceContext | undefined;
  let anonymous = 0;
  const name = options.name;

  const record = (fields: Record<string, unknown>) => {
    context?.record({ at: context.now(), service: name, ...fields } as BenchRecord);
  };

  const send = (c: Connection, data: Buffer) => {
    if (!c.ended) c.socket.write(data);
  };

  function deliver(c: Connection, message: Message, qos: MqttQos, retain: boolean): void {
    let body = mqttString(message.topic);
    if (qos > 0) {
      c.nextId = (c.nextId % 0xffff) + 1;
      const id = Buffer.alloc(2);
      id.writeUInt16BE(c.nextId);
      body = Buffer.concat([body, id]);
      c.unacked.add(c.nextId);
    }
    send(c, packet(T.PUBLISH, (qos << 1) | (retain ? 1 : 0), Buffer.concat([body, message.payload])));
    record({ kind: 'mqtt_delivered', client_id: c.clientId, topic: message.topic, ...shownPayload(message.payload),
      qos, retain });
  }

  /** Send `message` to every client with a matching subscription, once each, at the highest QoS granted. */
  function route(message: Message, retain: boolean): void {
    if (retain) {
      if (message.payload.length === 0) retained.delete(message.topic);
      else retained.set(message.topic, message);
    }
    for (const c of connections) {
      if (c.clientId === undefined || c.ended) continue;
      let granted = -1;
      for (const [filter, qos] of c.subscriptions) {
        if (topicMatches(filter, message.topic)) granted = Math.max(granted, qos);
      }
      // An established subscription gets the message without the retain flag (MQTT-3.3.1-9).
      if (granted >= 0) deliver(c, message, Math.min(granted, message.qos) as MqttQos, false);
    }
  }

  /** The connection ends: its will goes out unless the client said DISCONNECT. */
  function end(c: Connection, reason: MqttDisconnectReason, close: 'end' | 'reset' | 'none'): void {
    if (c.ended) return;
    c.ended = true;
    connections.delete(c);
    if (c.clientId !== undefined) {
      record({ kind: 'mqtt_disconnect', client_id: c.clientId, reason });
      if (c.will && reason !== 'disconnect') {
        const will = c.will;
        record({ kind: 'mqtt_publish', by: 'will', client_id: c.clientId, topic: will.topic,
          ...shownPayload(will.payload), qos: will.qos, retain: will.retain });
        route({ topic: will.topic, payload: will.payload, qos: will.qos }, will.retain);
      }
    }
    if (close === 'end') c.socket.end();
    else if (close === 'reset') c.socket.destroy();
  }

  function connack(c: Connection, code: number): void {
    send(c, packet(T.CONNACK, 0, Buffer.from([0, code])));
  }

  function onConnect(c: Connection, r: Reader): void {
    const protocol = r.string();
    const level = r.byte();
    const flags = r.byte();
    const keepalive = r.u16();
    if ((flags & 0x01) !== 0) throw new ProtocolError('reserved CONNECT flag set');
    const clean = (flags & 0x02) !== 0;
    const hasWill = (flags & 0x04) !== 0;
    const willQos = ((flags >> 3) & 0x03) as MqttQos;
    const willRetain = (flags & 0x20) !== 0;
    const hasPassword = (flags & 0x40) !== 0;
    const hasUsername = (flags & 0x80) !== 0;
    if (willQos === 3 as number) throw new ProtocolError('will QoS 3');
    let clientId = r.string();
    const will = hasWill ? { topic: r.string(), payload: r.binary(), qos: willQos, retain: willRetain } : undefined;
    const username = hasUsername ? r.string() : undefined;
    const password = hasPassword ? r.binary().toString('utf8') : undefined;

    let code = 0;
    if (!((protocol === 'MQTT' && level === 4) || (protocol === 'MQIsdp' && level === 3))) code = 1;
    else if (clientId === '' && !clean) code = 2;
    else if (typeof failure === 'number') code = failure;
    else if (options.username !== undefined && (username !== options.username || password !== options.password)) {
      code = 4;
    }
    if (clientId === '') clientId = `auto-${++anonymous}`;

    record({ kind: 'mqtt_connect', client_id: clientId, protocol: `${protocol} ${level}`, clean,
      keepalive_s: keepalive, username: username ?? null,
      will: will ? { topic: will.topic, ...shownPayload(will.payload), qos: will.qos, retain: will.retain } : null,
      return_code: code });
    connack(c, code);
    if (code !== 0) {
      end(c, 'protocol_error', 'end');
      return;
    }
    for (const other of connections) {
      if (other !== c && other.clientId === clientId) end(other, 'taken_over', 'end');
    }
    c.clientId = clientId;
    c.keepaliveUs = keepalive * 1e6;
    c.will = will ? { ...will, payload: Buffer.from(will.payload) } : undefined;
  }

  function onPublish(c: Connection, flags: number, r: Reader): void {
    const qos = ((flags >> 1) & 0x03) as MqttQos;
    const retain = (flags & 0x01) !== 0;
    if (qos === 3 as number) throw new ProtocolError('PUBLISH with QoS 3');
    const topic = r.string();
    if (!validTopic(topic)) throw new ProtocolError(`PUBLISH to ${JSON.stringify(topic)}`);
    const id = qos > 0 ? r.u16() : 0;
    const payload = Buffer.from(r.rest());
    const duplicate = qos === 2 && c.receiving.has(id);
    record({ kind: 'mqtt_publish', by: 'firmware', client_id: c.clientId, topic, ...shownPayload(payload), qos,
      retain, dup: (flags & 0x08) !== 0 });
    const ack = Buffer.alloc(2);
    ack.writeUInt16BE(id);
    if (qos === 1) send(c, packet(T.PUBACK, 0, ack));
    if (qos === 2) {
      c.receiving.add(id);
      send(c, packet(T.PUBREC, 0, ack));
    }
    if (!duplicate) route({ topic, payload, qos }, retain);
  }

  function onSubscribe(c: Connection, r: Reader): void {
    const id = r.u16();
    const filters: Array<{ filter: string; qos: number }> = [];
    while (r.left > 0) filters.push({ filter: r.string(), qos: r.byte() & 0x03 });
    if (filters.length === 0) throw new ProtocolError('SUBSCRIBE without a filter');
    const granted = filters.map(({ filter, qos }) => (validFilter(filter) && qos < 3 ? qos : 0x80));
    filters.forEach(({ filter, qos }, i) => {
      record({ kind: 'mqtt_subscribe', client_id: c.clientId, filter, qos, granted: granted[i] });
    });
    const head = Buffer.alloc(2);
    head.writeUInt16BE(id);
    send(c, packet(T.SUBACK, 0, Buffer.concat([head, Buffer.from(granted)])));
    filters.forEach(({ filter }, i) => {
      const qos = granted[i]!;
      if (qos === 0x80) return;
      c.subscriptions.set(filter, qos as MqttQos);
      // A new subscription gets the retained messages it matches, with the retain flag (MQTT-3.3.1-6).
      for (const message of retained.values()) {
        if (topicMatches(filter, message.topic)) deliver(c, message, Math.min(qos, message.qos) as MqttQos, true);
      }
    });
  }

  function onUnsubscribe(c: Connection, r: Reader): void {
    const id = r.u16();
    const filters: string[] = [];
    while (r.left > 0) filters.push(r.string());
    for (const filter of filters) c.subscriptions.delete(filter);
    record({ kind: 'mqtt_unsubscribe', client_id: c.clientId, filters });
    const body = Buffer.alloc(2);
    body.writeUInt16BE(id);
    send(c, packet(T.UNSUBACK, 0, body));
  }

  function handle(c: Connection, type: number, flags: number, body: Buffer): void {
    const r = new Reader(body);
    if (c.clientId === undefined) {
      if (type !== T.CONNECT) throw new ProtocolError(`packet type ${type} before CONNECT`);
      return onConnect(c, r);
    }
    switch (type) {
      case T.CONNECT: throw new ProtocolError('a second CONNECT');
      case T.PUBLISH: return onPublish(c, flags, r);
      case T.PUBACK: c.unacked.delete(r.u16()); return;
      case T.PUBREC: {
        const id = r.u16();
        const body2 = Buffer.alloc(2);
        body2.writeUInt16BE(id);
        send(c, packet(T.PUBREL, 0x02, body2));
        return;
      }
      case T.PUBREL: {
        const id = r.u16();
        c.receiving.delete(id);
        const body2 = Buffer.alloc(2);
        body2.writeUInt16BE(id);
        send(c, packet(T.PUBCOMP, 0, body2));
        return;
      }
      case T.PUBCOMP: c.unacked.delete(r.u16()); return;
      case T.SUBSCRIBE: return onSubscribe(c, r);
      case T.UNSUBSCRIBE: return onUnsubscribe(c, r);
      case T.PINGREQ:
        record({ kind: 'mqtt_ping', client_id: c.clientId });
        send(c, packet(T.PINGRESP, 0));
        return;
      case T.DISCONNECT: return end(c, 'disconnect', 'end');
      default: throw new ProtocolError(`packet type ${type} from a client`);
    }
  }

  function onData(c: Connection, chunk: Buffer): void {
    if (c.ended) return;
    c.buffer = c.buffer.length ? Buffer.concat([c.buffer, chunk]) : chunk;
    try {
      for (;;) {
        if (c.buffer.length < 2) return;
        const length = readRemainingLength(c.buffer, 1);
        if (!length) return;
        if (length.value > MAX_PACKET) throw new ProtocolError(`a packet of ${length.value} bytes`);
        const start = 1 + length.bytes;
        if (c.buffer.length < start + length.value) return;
        const first = c.buffer[0]!;
        const body = c.buffer.subarray(start, start + length.value);
        c.buffer = c.buffer.subarray(start + length.value);
        if (context) c.lastHeard = context.now();
        // A broker that times out takes everything in and answers nothing.
        if (failure === 'timeout') continue;
        handle(c, first >> 4, first & 0x0f, Buffer.from(body));
        if (c.ended) return;
      }
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      record({ kind: 'mqtt_protocol_error', client_id: c.clientId ?? null, reason: error.message });
      end(c, 'protocol_error', 'reset');
    }
  }

  const matches = (ip: string, port: number) => port === options.port && (options.ip === undefined || options.ip === ip);

  return {
    name,
    matches,
    accepting: () => failure !== 'down',
    connect(socket, ctx) {
      context = ctx;
      let stream: Duplex = socket;
      if (secureContext) {
        const tls = new TLSSocket(socket, { isServer: true, secureContext });
        let secure = false;
        tls.once('secure', () => { secure = true; });
        tls.on('error', (error: NodeJS.ErrnoException) => {
          if (!secure) {
            ctx.record({ at: ctx.now(), kind: 'tls_handshake_failed', service: name,
              reason: error.code ?? error.message });
          }
          socket.destroy();
        });
        stream = tls;
      }
      const c: Connection = { socket: stream, buffer: Buffer.alloc(0), keepaliveUs: 0, lastHeard: ctx.now(),
        subscriptions: new Map(), nextId: 0, receiving: new Set(), unacked: new Set(), ended: false };
      connections.add(c);
      stream.on('data', (chunk: Buffer) => onData(c, chunk));
      stream.on('end', () => end(c, 'closed', 'end'));
      stream.on('close', () => end(c, 'closed', 'none'));
      stream.on('error', () => end(c, 'closed', 'none'));
    },
    tick(ctx) {
      context = ctx;
      const now = ctx.now();
      for (const c of [...connections]) {
        // MQTT-3.1.2-24: one and a half times the keep-alive without a packet.
        if (c.clientId !== undefined && c.keepaliveUs > 0 && now - c.lastHeard > 1.5 * c.keepaliveUs) {
          end(c, 'keepalive', 'end');
        }
      }
    },
    publish(topic, payload, qos = 0, retain = false) {
      if (!validTopic(topic)) throw new Error(`cannot publish to ${JSON.stringify(topic)}: no wildcards, not empty`);
      const bytes = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);
      record({ kind: 'mqtt_publish', by: 'bench', client_id: null, topic, ...shownPayload(bytes), qos, retain });
      route({ topic, payload: bytes, qos }, retain);
    },
    drop() {
      for (const c of [...connections]) end(c, 'dropped', 'reset');
    },
    fail(next) {
      failure = next;
      if (next === 'down') for (const c of [...connections]) end(c, 'dropped', 'reset');
    },
  };
}
