/**
 * The bench host for other languages: JSON-RPC 2.0 over stdin/stdout, one
 * message per line. The Python layer (and any other front end) drives a
 * bench through it; the step loop and the services stay in this process.
 *
 * Methods:
 *   ping                                   -> "pong"
 *   start {engine, firmware, wifi?, step_us?, epoch_ms?, services?, parts?, project?}
 *                                          -> {engine, chip, flash, project, hosts}
 *     services: HTTP(S) services; one with a `host` is found by that name through the bench's DNS
 *     parts: virtual parts, plugged in before the firmware runs (see PartSpec)
 *     firmware: {kind: "image", chip, flash, elf?} | {kind: "platformio", project, env}
 *   now                                    -> emulated µs
 *   phase {name}
 *   set_pin {pin, level}
 *   power {on}                             the board's power (EN pin)
 *   reset                                  the board's reset (EN) button
 *   pin_level {pin}                        -> true | false | null
 *   uart_write {text, port?}
 *   part_input {name, input}               an interaction with a part, or a value: "set:temperature=21.5"
 *   part_state {name}                      -> what the part shows, {name: value}, or null
 *   part_render {name}                     -> what it draws, base64 in the layout it states, or null
 *   run {us}
 *   run_until {match, timeout_us}          -> the matching record
 *   recording {since?}                     -> records (engine diagnostics left out)
 *   note {text}                            a bench note in the recording
 *   stats
 *   service_set {name, rules?, failure?}  change a running HTTP service
 *   service_set {name, time_ms?, failure?} set a time server's clock (from now on), or stop it answering
 *   service_set {name, publish?, drop?, failure?}  an MQTT broker: publish {topic, payload | payload_hex, qos?, retain?}
 *                                          as the bench, drop every connection, or fail ("down", "timeout",
 *                                          a CONNACK code; null: work again)
 *   close
 *
 * `match` is a record pattern: every key must equal the record's value, or
 * match it if given as {"re": "..."}; "body_json" matches the parsed body.
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

import { Bench, BenchTimeout, FirmwareFault } from './bench.ts';
import type { BenchRecord } from './recording.ts';
import { foreignCa, projectCa } from './ca.ts';
import { DEFAULT_WIFI, loadFirmware, type FirmwareSource } from './firmware.ts';
import { DEFAULT_EPOCH_MS, type Microseconds } from '@esp-test-bench/engine-api';

import { mqttBroker, type MqttBroker, type MqttFailure, type MqttQos } from './mqtt.ts';
import { dnsService, httpService, sntpService, type Service, type TlsOptions } from './services.ts';

interface Request { jsonrpc: '2.0'; id: number | string; method: string; params?: Record<string, unknown> }

type Pattern = Record<string, unknown>;

export function matches(record: unknown, pattern: Pattern): boolean {
  if (typeof record !== 'object' || record === null) return false;
  const r = record as Record<string, unknown>;
  for (const [key, want] of Object.entries(pattern)) {
    if (key === 'body_json') {
      let body: unknown;
      try { body = JSON.parse(String(r.body)); } catch { return false; }
      if (!matches(body, want as Pattern)) return false;
      continue;
    }
    const have = r[key];
    if (want !== null && typeof want === 'object' && 're' in want) {
      if (typeof have !== 'string' || !new RegExp(String((want as { re: string }).re)).test(have)) return false;
    } else if (want !== null && typeof want === 'object') {
      if (!matches(have, want as Pattern)) return false;
    } else if (have !== want) {
      return false;
    }
  }
  return true;
}

/** One answer rule of an HTTP service; rules are tried in order. */
interface Rule {
  method: string;
  path: string;
  status?: number;
  body?: string;
  content_type?: string;
  /** Answer this many requests, then step aside for the next matching rule. */
  times?: number;
}

/** What the service does instead of its rules: answer every request with a status, reset, or stay silent. */
type Failure = number | 'reset' | 'timeout';

export interface HttpServiceSpec {
  type: 'http';
  name: string;
  ip?: string;
  /**
   * Name the firmware connects to; goes in the certificate, and the bench's
   * DNS answers it with `ip`, or with an address of its own if `ip` is left out.
   */
  host?: string;
  port: number;
  /**
   * "auto": a certificate for `host` or `ip`, signed by the project's test CA.
   * "foreign": the same, signed by a CA no firmware trusts (see foreignCa).
   * Or PEM files of a certificate the firmware trusts some other way.
   */
  tls?: 'auto' | 'foreign' | { cert: string; key: string; ciphers?: string; max_version?: 'TLSv1.2' | 'TLSv1.3' };
  rules?: Rule[];
}

export interface NtpServiceSpec {
  type: 'ntp';
  name: string;
  ip?: string;
  /** Name the firmware asks for, such as "pool.ntp.org"; the bench's DNS answers it as for HTTP services. */
  host?: string;
  port?: number;
  /** Unix ms the server's clock reads when the bench starts. Default: DEFAULT_EPOCH_MS. */
  time_ms?: number;
}

export interface MqttServiceSpec {
  type: 'mqtt';
  name: string;
  ip?: string;
  /** Name the firmware connects to; the bench's DNS answers it as for HTTP services. */
  host?: string;
  port: number;
  /** As for HTTP services; no TLS if left out. */
  tls?: HttpServiceSpec['tls'];
  /** The login the broker requires; any login is accepted if left out. */
  username?: string;
  password?: string;
  /** Retained messages the broker holds when the bench starts. */
  retained?: Array<{ topic: string; payload: string; qos?: MqttQos }>;
}

export type ServiceSpec = HttpServiceSpec | NtpServiceSpec | MqttServiceSpec;

/** A virtual part on the board, plugged in before the firmware runs. */
export interface PartSpec {
  name: string;
  /** One the engine ships, by name, or the path of a .wasm part of the test's own. */
  module: { shipped: string } | { path: string };
  /** The part's own pin names to GPIO numbers. */
  pins: Record<string, number>;
  addr?: number;
  /** Interactions or values to give it before the firmware runs. */
  inputs?: string[];
}

async function plugParts(bench: Bench, parts: PartSpec[] = []): Promise<void> {
  for (const part of parts) {
    const wiring = { pins: part.pins, ...(part.addr !== undefined ? { addr: part.addr } : {}) };
    if ('shipped' in part.module) await bench.addPart(part.name, part.module.shipped, wiring);
    else await bench.addPart(part.name, new Uint8Array(readFileSync(part.module.path)), wiring, part.module.path);
    for (const input of part.inputs ?? []) await bench.partInput(part.name, input);
  }
}

interface LiveService {
  rules: Array<Rule & { used: number }>;
  failure?: Failure;
}

/** A time server's clock: it read `ms` at emulated time `at`, and runs with emulated time. */
interface LiveClock {
  ms: number;
  at: Microseconds;
  failure?: 'timeout';
}

const liveServices = new Map<string, LiveService>();
const liveClocks = new Map<string, LiveClock>();
const liveBrokers = new Map<string, MqttBroker>();

/**
 * Where names without an address of their own live: TEST-NET-2, a block
 * reserved for documentation, so it is never a real server's address.
 */
const NAME_NET = '198.51.100.';

/** The address each named service answers on: its own `ip`, or one from NAME_NET per name. */
export function assignAddresses(specs: ServiceSpec[]): Record<string, string> {
  const hosts: Record<string, string> = {};
  for (const spec of specs) {
    if (spec.host === undefined || spec.ip === undefined) continue;
    const host = spec.host.toLowerCase();
    if (hosts[host] !== undefined && hosts[host] !== spec.ip) {
      throw new Error(`service ${spec.name}: ${spec.host} is already at ${hosts[host]}, not ${spec.ip}`);
    }
    hosts[host] = spec.ip;
  }
  const taken = new Set(specs.map((s) => s.ip).filter((ip) => ip !== undefined));
  let next = 1;
  for (const spec of specs) {
    if (spec.host === undefined || spec.ip !== undefined) continue;
    const host = spec.host.toLowerCase();
    if (hosts[host] === undefined) {
      while (taken.has(NAME_NET + next)) next++;
      if (next > 254) throw new Error('too many named services');
      hosts[host] = NAME_NET + next;
      taken.add(hosts[host]);
    }
    spec.ip = hosts[host];
  }
  return hosts;
}

async function buildServices(specs: ServiceSpec[] = [], project: string):
  Promise<{ services: Service[]; hosts: Record<string, string> }> {
  liveServices.clear();
  liveClocks.clear();
  liveBrokers.clear();
  specs = specs.map((spec) => ({ ...spec }));
  const hosts = assignAddresses(specs);
  const services: Service[] = [];
  for (const spec of specs) {
    services.push(spec.type === 'ntp' ? ntpFromSpec(spec)
      : spec.type === 'mqtt' ? await mqttFromSpec(spec, project) : await httpFromSpec(spec, project));
  }
  // Last, so a service of the test's own on port 53 comes first.
  services.push(dnsService({ hosts }));
  return { services, hosts };
}

function ntpFromSpec(spec: NtpServiceSpec): Service {
  const clock: LiveClock = { ms: spec.time_ms ?? DEFAULT_EPOCH_MS, at: 0 };
  liveClocks.set(spec.name, clock);
  return sntpService({
    name: spec.name, ip: spec.ip, port: spec.port ?? 123,
    clock: (now) => clock.ms + Math.floor((now - clock.at) / 1000),
    answering: () => clock.failure === undefined,
  });
}

async function tlsFromSpec(spec: HttpServiceSpec | MqttServiceSpec, project: string): Promise<TlsOptions | undefined> {
  if (spec.tls === 'auto' || spec.tls === 'foreign') {
    const name = spec.host ?? spec.ip;
    if (!name) throw new Error(`service ${spec.name}: tls "${spec.tls}" needs ip or host`);
    const ca = spec.tls === 'auto' ? await projectCa(project) : await foreignCa();
    return ca.issue([name]);
  }
  if (spec.tls) {
    return { cert: readFileSync(spec.tls.cert), key: readFileSync(spec.tls.key),
      ciphers: spec.tls.ciphers, maxVersion: spec.tls.max_version };
  }
  return undefined;
}

async function mqttFromSpec(spec: MqttServiceSpec, project: string): Promise<Service> {
  const broker = mqttBroker({ name: spec.name, ip: spec.ip, port: spec.port, tls: await tlsFromSpec(spec, project),
    username: spec.username, password: spec.password });
  for (const message of spec.retained ?? []) broker.publish(message.topic, message.payload, message.qos ?? 0, true);
  liveBrokers.set(spec.name, broker);
  return broker;
}

async function httpFromSpec(spec: HttpServiceSpec, project: string): Promise<Service> {
  const tls = await tlsFromSpec(spec, project);
  const live: LiveService = { rules: (spec.rules ?? []).map((r) => ({ ...r, used: 0 })) };
  liveServices.set(spec.name, live);
  return httpService({
    name: spec.name, ip: spec.ip, port: spec.port, tls,
    handler(request, response) {
      if (live.failure === 'timeout') return; // never answer
      if (live.failure === 'reset') {
        request.socket.destroy();
        return;
      }
      if (typeof live.failure === 'number') {
        response.statusCode = live.failure;
        response.end();
        return;
      }
      const rule = live.rules.find((r) => r.method === request.method && r.path === request.url &&
        (r.times === undefined || r.used < r.times));
      if (!rule) {
        response.statusCode = 404;
        response.end();
        return;
      }
      rule.used++;
      response.statusCode = rule.status ?? 200;
      if (rule.content_type) response.setHeader('content-type', rule.content_type);
      response.end(rule.body ?? '');
    },
  });
}

const visible = (records: BenchRecord[]) => records.filter((r) => r.kind !== 'engine_log');

async function main(): Promise<void> {
  // stdout carries the protocol and nothing else: whatever an engine or a plugin
  // prints with console.log or console.info goes to stderr, where the Python
  // side keeps it for error reports.
  console.log = console.error;
  console.info = console.error;
  let bench: Bench | undefined;
  const need = () => {
    if (!bench) throw new Error('no bench: call start first');
    return bench;
  };

  const methods: Record<string, (p: Record<string, any>) => unknown> = {
    ping: () => 'pong',
    async start(p) {
      if (bench) throw new Error('a bench is already running');
      const wifi = p.wifi ?? DEFAULT_WIFI;
      const firmware = await loadFirmware(p.firmware as FirmwareSource, wifi);
      const project = firmware.project ?? p.project ?? process.cwd();
      const { services, hosts } = await buildServices(p.services, project);
      bench = await Bench.start({
        engine: p.engine ?? 'esp-emu-wasm', firmware: firmware.image,
        wifi, stepUs: p.step_us, epochMs: p.epoch_ms, services,
      });
      try {
        await plugParts(bench, p.parts);
      } catch (error) {
        await bench.close();
        bench = undefined;
        throw error;
      }
      return { engine: bench.engine.info, chip: firmware.image.chip, flash: firmware.flashPath, project, hosts };
    },
    now: () => need().now(),
    phase: (p) => need().phase(p.name),
    set_pin: (p) => need().setPin(p.pin, p.level),
    pin_level: (p) => need().pinLevel(p.pin) ?? null,
    uart_write: (p) => need().uartWrite(p.text, p.port ?? 0),
    part_input: (p) => need().partInput(p.name, p.input),
    part_state: (p) => need().partState(p.name),
    async part_render(p) {
      const picture = await need().partRender(p.name);
      return picture ? Buffer.from(picture).toString('base64') : null;
    },
    power: (p) => need().power(p.on),
    reset: () => need().reset(),
    run: (p) => need().run(p.us),
    run_until: (p) => need().runUntil((r) => matches(r, p.match), p.timeout_us, JSON.stringify(p.match)),
    recording: (p) => visible(p.since === undefined ? need().recording.records : need().recording.since(p.since)),
    note: (p) => need().note(p.text),
    stats: () => need().stats,
    /** Change a running service: replace its rules, or make it fail (null: stop failing). */
    service_set(p) {
      const broker = liveBrokers.get(p.name);
      if (broker) {
        if (p.publish) {
          const { topic, payload, payload_hex: hex, qos, retain } = p.publish;
          broker.publish(topic, hex !== undefined ? Buffer.from(hex, 'hex') : payload, qos ?? 0, retain ?? false);
        }
        if (p.drop) broker.drop();
        if ('failure' in p) broker.fail((p.failure ?? undefined) as MqttFailure | undefined);
        return;
      }
      const clock = liveClocks.get(p.name);
      if (clock) {
        if (typeof p.time_ms === 'number') Object.assign(clock, { ms: p.time_ms, at: need().now() });
        if ('failure' in p) clock.failure = p.failure ?? undefined;
        return;
      }
      const live = liveServices.get(p.name);
      if (!live) throw new Error(`no service ${p.name}`);
      if (p.rules) live.rules = p.rules.map((r: Rule) => ({ ...r, used: 0 }));
      if ('failure' in p) live.failure = p.failure ?? undefined;
    },
    async close() {
      await bench?.close();
      bench = undefined;
    },
  };

  const out = (message: unknown): void => {
    process.stdout.write(JSON.stringify(message) + '\n');
  };
  // Requests are handled one at a time, in order: the bench is a single timeline.
  let queue = Promise.resolve();
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    queue = queue.then(async () => {
      let request: Request;
      try {
        request = JSON.parse(line);
      } catch {
        return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
      }
      const method = methods[request.method];
      if (!method) {
        return out({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `no method ${request.method}` } });
      }
      try {
        const result = await method(request.params ?? {});
        out({ jsonrpc: '2.0', id: request.id, result: result ?? null });
      } catch (error) {
        const type = error instanceof BenchTimeout ? 'BenchTimeout'
          : error instanceof FirmwareFault ? 'FirmwareFault' : (error as Error)?.name ?? 'Error';
        out({ jsonrpc: '2.0', id: request.id, error: {
          code: type === 'BenchTimeout' ? 1 : type === 'FirmwareFault' ? 2 : -32000,
          message: error instanceof Error ? error.message : String(error),
          data: { type, ...(error instanceof FirmwareFault ? { report: error.report, at: error.at } : {}) } } });
      }
    });
  }
  await queue;
  await bench?.close();
}

if (import.meta.main) await main();
