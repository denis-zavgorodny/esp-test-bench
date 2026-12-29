/**
 * The bench: one engine, the services around it, and the step loop that
 * moves emulated time and carries everything between them.
 */
import { Duplex } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';

import {
  requireCapability, type Engine, type EngineEvent, type EnginePlugin, type FirmwareImage, type Microseconds,
  type NetEvent, type PartWiring, type Pin, type WifiNetwork,
} from '@esp-test-bench/engine-api';

import { loadEngine } from './engines.ts';
import { Recording, type BenchRecord } from './recording.ts';
import { isUdpService, type Service, type ServiceContext, type TcpService } from './services.ts';

export interface BenchOptions {
  /** Engine plugin, or its name: "esp-emu-wasm". */
  engine: string | EnginePlugin;
  firmware: FirmwareImage;
  wifi?: WifiNetwork;
  services?: Service[];
  /** Emulated time per step. Pin changes and service answers are resolved to it. */
  stepUs?: Microseconds;
  /** Wall-clock time the firmware's world starts at, in Unix ms. */
  epochMs?: number;
}

/** The firmware stopped on a fault (panic, abort, exception): emulated time cannot move on. */
export class FirmwareFault extends Error {
  readonly report: string;
  readonly at: Microseconds;

  constructor(report: string, at: Microseconds) {
    super(`the firmware faulted at ${(at / 1e6).toFixed(3)} s emulated:\n${report}`);
    this.name = 'FirmwareFault';
    this.report = report;
    this.at = at;
  }
}

export class BenchTimeout extends Error {
  constructor(what: string, at: Microseconds) {
    super(`${what}: not seen by ${(at / 1e6).toFixed(3)} s emulated`);
    this.name = 'BenchTimeout';
  }
}

interface Flow {
  socket: Duplex;
  closedByFirmware: boolean;
  closedByBench: boolean;
}

export class Bench {
  readonly recording = new Recording();
  readonly engine: Engine;
  readonly stepUs: Microseconds;

  private readonly services: Service[];
  /** Services with timeouts of their own, told after every step. */
  private readonly ticking: TcpService[];
  private readonly flows = new Map<number, Flow>();
  private readonly uartBuffers = new Map<number, string>();
  /** Counts bytes moved by services, so the loop knows when they have settled. */
  private activity = 0;
  /** Host time of the last yield to the event loop. */
  private lastYield = performance.now();
  private readonly context: ServiceContext;
  /** Where the host's time went, for tuning. */
  readonly stats = { steps: 0, engineMs: 0, settleMs: 0, settleTurns: 0 };

  static async start(options: BenchOptions): Promise<Bench> {
    const plugin = typeof options.engine === 'string' ? await loadEngine(options.engine) : options.engine;
    const engine = await plugin.create({ firmware: options.firmware, wifi: options.wifi, epochMs: options.epochMs });
    requireCapability(engine, 'clock'); // the spike supports host-clocked engines only
    return new Bench(engine, options);
  }

  private constructor(engine: Engine, options: BenchOptions) {
    this.engine = engine;
    this.stepUs = options.stepUs ?? 1000;
    this.services = options.services ?? [];
    this.ticking = this.services.filter((s): s is TcpService => !isUdpService(s) && s.tick !== undefined);
    this.context = { now: () => this.now(), record: (r) => this.recording.add(r) };
    // A connection no service takes is refused as soon as the engine sees it,
    // so the firmware's connect() fails as it does against a closed port.
    engine.net?.screen?.((ip, port) => this.tcpServiceFor(ip, port) !== undefined);
  }

  now(): Microseconds {
    return this.engine.now();
  }

  /** Mark the start of a test phase in the recording. */
  phase(name: string): void {
    this.recording.add({ at: this.now(), kind: 'phase', phase: name });
  }

  setPin(pin: Pin, level: boolean): void {
    requireCapability(this.engine, 'gpio').setInput(pin, level);
    this.recording.add({ at: this.now(), kind: 'pin', pin, level, by: 'bench' });
  }

  /** Level the firmware drives on `pin`, or undefined if it does not drive it. */
  pinLevel(pin: Pin): boolean | undefined {
    return requireCapability(this.engine, 'gpio').output(pin);
  }

  /** Power the board on or off (its EN pin). The firmware boots again when power comes back. */
  power(on: boolean): void {
    requireCapability(this.engine, 'power').power(on);
    this.recording.add({ at: this.now(), kind: 'power', on });
  }

  /** Press the board's reset (EN) button: the firmware boots again with a power-on reset. */
  reset(): void {
    const power = requireCapability(this.engine, 'power');
    power.power(false);
    power.power(true);
    this.recording.add({ at: this.now(), kind: 'reset' });
  }

  /**
   * Plug a virtual part in (the engine's `virtual_parts`): `module` names one
   * the engine ships, such as "dht22", or is a part's .wasm bytes; `label`
   * says in the recording which file that was.
   */
  async addPart(name: string, module: string | Uint8Array, wiring: PartWiring, label?: string): Promise<void> {
    await requireCapability(this.engine, 'parts').add(name, module, wiring);
    this.recording.add({ at: this.now(), kind: 'part_add', name,
      module: typeof module === 'string' ? module : label ?? '(module)', pins: wiring.pins,
      ...(wiring.addr !== undefined ? { addr: wiring.addr } : {}) });
  }

  /** An interaction with a part, or a value set on it: "press", "set:temperature=21.5". */
  async partInput(name: string, input: string): Promise<void> {
    await requireCapability(this.engine, 'parts').input(name, input);
    this.recording.add({ at: this.now(), kind: 'part_input', name, input });
  }

  /** What a part shows now, in its own words. */
  partState(name: string): Promise<Record<string, string> | null> {
    return requireCapability(this.engine, 'parts').state(name);
  }

  /** What a part (a screen) draws now, in the layout it states. */
  partRender(name: string): Promise<Uint8Array | null> {
    return requireCapability(this.engine, 'parts').render(name);
  }

  uartWrite(text: string, port = 0): void {
    this.engine.uartWrite(port, new TextEncoder().encode(text));
    this.recording.add({ at: this.now(), kind: 'uart_in', port, text });
  }

  /** Move emulated time on by `us`. Throws FirmwareFault if the firmware faults. */
  async run(us: Microseconds): Promise<void> {
    const until = this.now() + us;
    while (this.now() < until) {
      this.throwIfFaulted();
      await this.step(Math.min(this.stepUs, until - this.now()));
    }
    this.throwIfFaulted();
  }

  /** A note in the recording from the bench itself, such as a wait that gave up. */
  note(text: string): void {
    this.recording.add({ at: this.now(), kind: 'note', text });
  }

  private throwIfFaulted(): void {
    if (!this.engine.faulted()) return;
    const fault = this.recording.of('fault').at(-1);
    throw new FirmwareFault(fault?.report ?? '(no report)', fault?.at ?? this.now());
  }

  /**
   * Run until a record satisfies `predicate`, and return it. Throws
   * BenchTimeout once `timeoutUs` of emulated time have passed without one.
   */
  async runUntil(predicate: (r: BenchRecord) => boolean, timeoutUs: Microseconds, what = 'condition'):
    Promise<BenchRecord> {
    const deadline = this.now() + timeoutUs;
    let checked = this.recording.records.length;
    for (;;) {
      const records = this.recording.records;
      for (; checked < records.length; checked++) {
        const record = records[checked]!;
        if (predicate(record)) return record;
      }
      this.throwIfFaulted();
      if (this.now() >= deadline) throw new BenchTimeout(what, this.now());
      await this.step(Math.min(this.stepUs, deadline - this.now()));
    }
  }

  /** Run until the firmware prints a line matching `pattern` on UART `port`. */
  async waitForLine(pattern: RegExp, timeoutUs: Microseconds, port = 0): Promise<string> {
    const record = await this.runUntil(
      (r) => r.kind === 'uart' && r.port === port && pattern.test(r.line), timeoutUs, `UART line ${pattern}`);
    return (record as Extract<BenchRecord, { kind: 'uart' }>).line;
  }

  async close(): Promise<void> {
    for (const flow of this.flows.values()) flow.socket.destroy();
    this.flows.clear();
    await this.engine.dispose();
  }

  private async step(us: Microseconds): Promise<void> {
    const t0 = performance.now();
    const events = this.engine.clock!.advance(us);
    this.stats.steps++;
    this.stats.engineMs += performance.now() - t0;
    for (const event of events) this.handle(event);
    for (const service of this.ticking) service.tick!(this.context);
    if (this.flows.size > 0) {
      const t1 = performance.now();
      await this.settle();
      this.stats.settleMs += performance.now() - t1;
      this.lastYield = performance.now();
    } else if (performance.now() - this.lastYield > 20) {
      // Nothing to wait for, but let timers and I/O of the host run now and then.
      await nextTurn();
      this.lastYield = performance.now();
    }
  }

  /** Let services answer what they were given before emulated time moves on. */
  private async settle(): Promise<void> {
    let quiet = 0;
    for (let i = 0; i < 100 && quiet < 2; i++) {
      const before = this.activity;
      await nextTurn();
      this.stats.settleTurns++;
      quiet = this.activity === before ? quiet + 1 : 0;
    }
  }

  private handle(event: EngineEvent): void {
    switch (event.kind) {
      case 'uart': return this.handleUart(event.at, event.port, event.data);
      case 'pin':
        return this.recording.add({ at: event.at, kind: 'pin', pin: event.pin, level: event.level, by: 'firmware' });
      case 'restart': return this.recording.add({ at: event.at, kind: 'restart', reason: event.reason });
      case 'fault': return this.recording.add({ at: event.at, kind: 'fault', report: event.report });
      case 'log':
        return this.recording.add({ at: event.at, kind: 'engine_log', level: event.level, text: event.text });
      default: return this.handleNet(event);
    }
  }

  private handleUart(at: Microseconds, port: number, data: string): void {
    let buffered = (this.uartBuffers.get(port) ?? '') + data;
    let nl;
    while ((nl = buffered.indexOf('\n')) >= 0) {
      this.recording.add({ at, kind: 'uart', port, line: buffered.slice(0, nl).replace(/\r$/, '') });
      buffered = buffered.slice(nl + 1);
    }
    this.uartBuffers.set(port, buffered);
  }

  /** The service that takes a connection to `ip:port` now, if any. */
  private tcpServiceFor(ip: string, port: number): TcpService | undefined {
    const match = this.services.find((s): s is TcpService => !isUdpService(s) && s.matches(ip, port));
    return match && (match.accepting?.() ?? true) ? match : undefined;
  }

  private handleNet(event: NetEvent): void {
    const net = requireCapability(this.engine, 'net');
    switch (event.kind) {
      case 'tcp_open': {
        const service = this.tcpServiceFor(event.ip, event.port);
        net.accept(event.flow, service !== undefined);
        this.recording.add({ at: event.at, kind: 'tcp_open', flow: event.flow, ip: event.ip, port: event.port,
          accepted: service !== undefined });
        if (service) {
          const flow = this.openFlow(event.flow);
          service.connect(flow.socket, this.context);
        }
        return;
      }
      case 'tcp_data': {
        const flow = this.flows.get(event.flow);
        if (flow) {
          this.activity++;
          flow.socket.push(Buffer.from(event.data));
        }
        return;
      }
      case 'tcp_close': {
        const flow = this.flows.get(event.flow);
        if (!flow) return;
        flow.closedByFirmware = true;
        this.recording.add({ at: event.at, kind: 'tcp_close', flow: event.flow, by: 'firmware', reset: event.reset });
        this.activity++;
        if (event.reset) flow.socket.destroy();
        else flow.socket.push(null);
        if (flow.closedByBench || event.reset) this.flows.delete(event.flow);
        return;
      }
      case 'udp': {
        const service = this.services.find((s) => isUdpService(s) && s.matches(event.ip, event.port));
        this.recording.add({ at: event.at, kind: 'udp', ip: event.ip, port: event.port, bytes: event.data.length });
        if (service && isUdpService(service)) {
          service.receive(event.data, (reply) => net.sendUdp(event.srcPort, event.ip, event.port, reply), this.context);
        }
        return;
      }
    }
  }

  private openFlow(id: number): Flow {
    const net = requireCapability(this.engine, 'net');
    const bench = this;
    const flow: Flow = {
      closedByFirmware: false,
      closedByBench: false,
      socket: new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          if (!flow.closedByBench) {
            bench.activity++;
            net.send(id, new Uint8Array(chunk));
          }
          callback();
        },
        final(callback) {
          bench.closeFromBench(id, flow, false);
          callback();
        },
        destroy(_error, callback) {
          bench.closeFromBench(id, flow, true);
          callback(null);
        },
      }),
    };
    this.flows.set(id, flow);
    return flow;
  }

  private closeFromBench(id: number, flow: Flow, reset: boolean): void {
    if (flow.closedByBench) return;
    flow.closedByBench = true;
    this.activity++;
    if (!flow.closedByFirmware) {
      requireCapability(this.engine, 'net').close(id, reset);
      this.recording.add({ at: this.now(), kind: 'tcp_close', flow: id, by: 'bench', reset });
    }
    if (flow.closedByFirmware) this.flows.delete(id);
  }
}
