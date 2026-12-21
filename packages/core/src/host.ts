/**
 * The bench host for other languages: JSON-RPC 2.0 over stdin/stdout, one
 * message per line. The Python layer (and any other front end) drives a
 * bench through it; the step loop and the services stay in this process.
 *
 * Methods:
 *   ping                                   -> "pong"
 *   start {engine, firmware: {chip, flash, elf?}, wifi?, step_us?, epoch_ms?, services?}
 *   now                                    -> emulated µs
 *   phase {name}
 *   set_pin {pin, level}
 *   pin_level {pin}                        -> true | false | null
 *   uart_write {text, port?}
 *   run {us}
 *   run_until {match, timeout_us}          -> the matching record
 *   recording {since?}                     -> records (engine diagnostics left out)
 *   stats
 *   close
 *
 * `match` is a record pattern: every key must equal the record's value, or
 * match it if given as {"re": "..."}; "body_json" matches the parsed body.
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

import { Bench, BenchTimeout } from './bench.ts';
import type { BenchRecord } from './recording.ts';
import { httpService, type Service } from './services.ts';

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

interface HttpServiceSpec {
  type: 'http';
  name: string;
  ip?: string;
  port: number;
  tls?: { cert: string; key: string; ciphers?: string; max_version?: 'TLSv1.2' | 'TLSv1.3' };
  /** Answers by "METHOD /path"; anything else gets 404. */
  routes: Record<string, { status?: number; body?: string; content_type?: string }>;
}

function buildServices(specs: HttpServiceSpec[] = []): Service[] {
  return specs.map((spec) => httpService({
    name: spec.name, ip: spec.ip, port: spec.port,
    tls: spec.tls && { cert: readFileSync(spec.tls.cert), key: readFileSync(spec.tls.key),
      ciphers: spec.tls.ciphers, maxVersion: spec.tls.max_version },
    handler(request, response) {
      const route = spec.routes[`${request.method} ${request.url}`];
      response.statusCode = route ? (route.status ?? 200) : 404;
      if (route?.content_type) response.setHeader('content-type', route.content_type);
      response.end(route?.body ?? '');
    },
  }));
}

const visible = (records: BenchRecord[]) => records.filter((r) => r.kind !== 'engine_log');

async function main(): Promise<void> {
  let bench: Bench | undefined;
  const need = () => {
    if (!bench) throw new Error('no bench: call start first');
    return bench;
  };

  const methods: Record<string, (p: Record<string, any>) => unknown> = {
    ping: () => 'pong',
    async start(p) {
      if (bench) throw new Error('a bench is already running');
      bench = await Bench.start({
        engine: p.engine ?? 'esp-emu-wasm',
        firmware: { chip: p.firmware.chip, flash: new Uint8Array(readFileSync(p.firmware.flash)),
          elf: p.firmware.elf ? new Uint8Array(readFileSync(p.firmware.elf)) : undefined },
        wifi: p.wifi, stepUs: p.step_us, epochMs: p.epoch_ms, services: buildServices(p.services),
      });
      return { engine: bench.engine.info };
    },
    now: () => need().now(),
    phase: (p) => need().phase(p.name),
    set_pin: (p) => need().setPin(p.pin, p.level),
    pin_level: (p) => need().pinLevel(p.pin) ?? null,
    uart_write: (p) => need().uartWrite(p.text, p.port ?? 0),
    run: (p) => need().run(p.us),
    run_until: (p) => need().runUntil((r) => matches(r, p.match), p.timeout_us, JSON.stringify(p.match)),
    recording: (p) => visible(p.since === undefined ? need().recording.records : need().recording.since(p.since)),
    stats: () => need().stats,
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
        const timeout = error instanceof BenchTimeout;
        out({ jsonrpc: '2.0', id: request.id, error: {
          code: timeout ? 1 : -32000, message: error instanceof Error ? error.message : String(error),
          data: { type: timeout ? 'BenchTimeout' : (error as Error)?.name ?? 'Error' } } });
      }
    });
  }
  await queue;
  await bench?.close();
}

if (import.meta.main) await main();
