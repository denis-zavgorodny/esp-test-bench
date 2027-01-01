/**
 * Engine plugin: the WebAssembly build of Espressif's esp-emu, run inside
 * the Node.js process. Offers every capability of the contract: the bench
 * owns the clock, drives pins directly and carries network flows itself.
 *
 * Nothing of esp-emu leaves this package: the rest of esp-test-bench sees
 * only the types of @esp-test-bench/engine-api.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEFAULT_EPOCH_MS } from '@esp-test-bench/engine-api';
import type {
  DirectGpio, Engine, EngineEvent, EngineOptions, EnginePlugin, FlowNetwork, HostClock,
  Microseconds, NetEvent, PartWiring, Pin, PowerControl, VirtualParts,
} from '@esp-test-bench/engine-api';

import { cosimDirs, ESP_EMU_VERSION, espEmuPackageDir } from './fetch.ts';
import { EmuParts, type CosimEmulator } from './parts.ts';

/** The part of esp-emu's wasm-bindgen API this adapter uses. */
interface WasmEmulator extends CosimEmulator {
  load_default_rom(): void;
  set_boot_from_rom(on: boolean): void;
  set_wifi_config(ssid: string, password: string): void;
  load_firmware(data: Uint8Array): void;
  load_app_elf(data: Uint8Array): void;
  net_enable(on: boolean): void;
  run_until(cycles: number): string;
  cycles_per_us(): number;
  emulated_us(): number;
  faulted(): boolean;
  fault_report(): string;
  needs_restart(): boolean;
  read_memory(addr: number, len: number): Uint8Array;
  restart(): void;
  set_en(high: boolean): void;
  gpio_set_input(pin: number, high: boolean): void;
  gpio_state(): Uint32Array;
  uart_input(data: Uint8Array): void;
  net_event_drain(): Uint8Array;
  net_tcp_opened(id: number, ok: boolean): void;
  net_tcp_send(id: number, data: Uint8Array): void;
  net_tcp_close(id: number, abort: boolean): void;
  net_udp_send(guestPort: number, srcIp: Uint8Array, srcPort: number, data: Uint8Array): void;
  free(): void;
}

interface EspEmuModule {
  initSync(options: { module: Uint8Array | WebAssembly.Module }): unknown;
  WasmEmulator: new (chip: string) => WasmEmulator;
}

const CHIPS = ['esp32', 'esp32s3', 'esp32c3'] as const;
type Chip = (typeof CHIPS)[number];

/**
 * esp-emu 1.7.0 on the ESP32-S3 does not act on the CPU resets esp_restart()
 * asks for: it sets RTC_CNTL_SW_PROCPU_RST / SW_APPCPU_RST in
 * RTC_CNTL_OPTIONS0_REG and spins, nothing happens, and the RTC watchdog it
 * armed resets the chip 1 s later as ESP_RST_WDT. The bits read 0 at every
 * other time, so a set bit is the restart the firmware asked for, and the
 * engine does it. Calling the ROM's software_reset() works without this.
 */
const PENDING_CPU_RESET: Partial<Record<Chip, { reg: number; mask: number }>> = {
  esp32s3: { reg: 0x6000_8000, mask: 0x30 },
};
/**
 * esp-emu 1.7.0 takes a pad's pull from IO_MUX only. On the ESP32 the pull of
 * an RTC-capable pad is set in RTC_IO instead, where the IDF's GPIO driver
 * puts it, so INPUT_PULLDOWN on such a pad left undriven reads high, as if
 * nothing pulled it. The engine reads those pulls and drives the level they
 * give onto the pad itself. Each entry: GPIO, RTC_IO register, RUE bit, RDE bit.
 */
const RTC_PULLS: Partial<Record<Chip, { base: number; length: number; pads: ReadonlyArray<readonly [Pin, number, number, number]> }>> = {
  esp32: {
    base: 0x3ff4_8484, // RTC_IO_PAD_DAC1_REG
    length: 0x30, // up to RTC_IO_TOUCH_PAD7_REG
    pads: [
      [25, 0x3ff4_8484, 27, 28], // PAD_DAC1
      [26, 0x3ff4_8488, 27, 28], // PAD_DAC2
      [33, 0x3ff4_848c, 27, 28], // XTAL_32K_PAD, X32N
      [32, 0x3ff4_848c, 22, 23], // XTAL_32K_PAD, X32P
      [4, 0x3ff4_8494, 27, 28], // TOUCH_PAD0
      [0, 0x3ff4_8498, 27, 28], // TOUCH_PAD1
      [2, 0x3ff4_849c, 27, 28], // TOUCH_PAD2
      [15, 0x3ff4_84a0, 27, 28], // TOUCH_PAD3
      [13, 0x3ff4_84a4, 27, 28], // TOUCH_PAD4
      [12, 0x3ff4_84a8, 27, 28], // TOUCH_PAD5
      [14, 0x3ff4_84ac, 27, 28], // TOUCH_PAD6
      [27, 0x3ff4_84b0, 27, 28], // TOUCH_PAD7
    ],
  },
};
/** Each chip's GPIOs, and those that wire its SPI flash: they are not the firmware's pins. */
const CHIP_PINS: Record<Chip, { count: number; flash: ReadonlySet<number> }> = {
  esp32: { count: 40, flash: new Set([6, 7, 8, 9, 10, 11]) },
  esp32s3: { count: 49, flash: new Set([26, 27, 28, 29, 30, 31, 32]) },
  esp32c3: { count: 22, flash: new Set([12, 13, 14, 15, 16, 17]) },
};
const NET_TCP_OPEN = 1;
const NET_TCP_DATA = 2;
const NET_TCP_CLOSE = 3;
const NET_UDP = 4;

/**
 * While parts are on the board, emulated time moves in slices this short and
 * the parts are served after each, so a part's answer to a pin edge reaches
 * the chip at most this late. A part that answers in a window the firmware
 * opens, such as a DHT22 30 µs after the start pulse, needs it short:
 * Adafruit's DHT library reads nothing at 100 µs and reads every time at 20.
 */
const PART_SLICE_US = 20;
/**
 * Longest stretch the chip runs before the engine looks for new connections.
 * esp-emu's NAT completes the firmware's TCP handshake without waiting for
 * the host, a few hundred microseconds after the SYN (sooner on the S3, where
 * 100 µs was too long), so a refusal must come within that time to make
 * connect() fail, as it does on a chip.
 */
const NET_SLICE_US = 50;
/** How often, in emulated time, the engine looks at the RTC pulls (RTC_PULLS). */
const RTC_PULL_CHECK_US = 1000;

let compiled: Promise<{ dir: string; module: WebAssembly.Module }> | undefined;
let instances = 0;

/**
 * A fresh esp-emu instance for every engine. The glue keeps the WASM
 * instance in module scope, and instances that shared one were seen to run
 * differently from a fresh one, so each engine imports its own copy of the
 * glue. The WASM is compiled only once.
 */
async function loadModule(): Promise<{ mod: EspEmuModule; dir: string }> {
  compiled ??= (async () => {
    const dir = await espEmuPackageDir();
    return { dir, module: await WebAssembly.compile(readFileSync(join(dir, 'esp_emu_bg.wasm'))) };
  })();
  const { dir, module } = await compiled;
  const url = `${pathToFileURL(join(dir, 'esp_emu.js')).href}?instance=${++instances}`;
  const mod = (await import(url)) as EspEmuModule;
  mod.initSync({ module });
  return { mod, dir };
}

type LogLevel = 'info' | 'warn' | 'error';

/**
 * Run `fn` inside esp-emu's view of the host:
 * - console.log/warn/error are captured: esp-emu's glue prints its
 *   diagnostics there, and they belong in the recording, not on the terminal;
 * - Date.now(), the only host clock the glue reads, returns `now()`, so the
 *   host's real time never leaks into a run.
 */
function inEngineHost<T>(now: () => number, fn: () => T): { value: T; logs: Array<[LogLevel, string]> } {
  const logs: Array<[LogLevel, string]> = [];
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const savedNow = Date.now;
  Date.now = now;
  const grab = (level: LogLevel) => (...args: unknown[]) => {
    logs.push([level, args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ')]);
  };
  console.log = grab('info');
  console.warn = grab('warn');
  console.error = grab('error');
  try {
    return { value: fn(), logs };
  } finally {
    Object.assign(console, saved);
    Date.now = savedNow;
  }
}

function ipString(bytes: Uint8Array): string {
  return Array.from(bytes).join('.');
}

function ipBytes(ip: string): Uint8Array {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
    throw new Error(`not an IPv4 address: ${ip}`);
  }
  return Uint8Array.from(parts);
}

/** Parse esp-emu's `[u32 len LE][u8 type][body]...` network event stream. */
export function parseNetEvents(buf: Uint8Array, at: Microseconds): NetEvent[] {
  const events: NetEvent[] = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let off = 0; off + 5 <= buf.length;) {
    const len = dv.getUint32(off, true);
    const type = buf[off + 4];
    const body = buf.subarray(off + 5, off + 4 + len);
    const bdv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    off += 4 + len;
    if (type === NET_TCP_OPEN) {
      events.push({ kind: 'tcp_open', at, flow: bdv.getUint32(0, true),
        ip: ipString(body.subarray(4, 8)), port: bdv.getUint16(8, true) });
    } else if (type === NET_TCP_DATA) {
      events.push({ kind: 'tcp_data', at, flow: bdv.getUint32(0, true), data: body.slice(4) });
    } else if (type === NET_TCP_CLOSE) {
      events.push({ kind: 'tcp_close', at, flow: bdv.getUint32(0, true), reset: body[4] === 1 });
    } else if (type === NET_UDP) {
      events.push(parseUdp(body, at));
    }
  }
  return events;
}

/** UDP_DATA body: [u16 guest src port][4 dst ip][u16 dst port][payload], LE. */
function parseUdp(body: Uint8Array, at: Microseconds): NetEvent {
  const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
  return { kind: 'udp', at, srcPort: dv.getUint16(0, true), ip: ipString(body.subarray(2, 6)),
    port: dv.getUint16(6, true), data: body.slice(8) };
}

class EspEmuWasmEngine implements Engine, HostClock, DirectGpio, FlowNetwork {
  readonly info = { name: 'esp-emu-wasm', version: ESP_EMU_VERSION, chips: CHIPS };
  readonly clock: HostClock = this;
  readonly gpio: DirectGpio = this;
  readonly net: FlowNetwork = this;
  readonly power: PowerControl = { power: (on) => this.setPower(on) };
  readonly parts: VirtualParts;
  private readonly partsHost: EmuParts;

  private readonly emu: WasmEmulator;
  /** Asked about each new connection as soon as it is seen (FlowNetwork.screen). */
  private screenOpen: ((ip: string, port: number) => boolean) | undefined;
  /** Flows refused by `screenOpen`, whose `accept` is still to come. */
  private readonly refused = new Set<number>();
  /** Diagnostics printed while the engine was created, reported with the first step. */
  private pendingLogs: Array<[LogLevel, string]>;
  private faultReported = false;
  private disposed = false;
  /** Output level of every pin the firmware drives, as last reported. */
  private outputs = new Map<Pin, boolean>();
  /** Levels the bench drives, put back after a restart: a wire stays on its pin. */
  private inputs = new Map<Pin, boolean>();
  /**
   * esp-emu's emulated_us() starts again from 0 after a restart; engine time is
   * this offset plus it, so it keeps going on one axis with the bench's.
   */
  private base: Microseconds = 0;
  /** EN was held low since the last restart: the next one is a power-on reset. */
  private powerCycled = false;

  private readonly epochMs: number;

  private readonly pins: (typeof CHIP_PINS)[Chip];
  private readonly pendingCpuReset: { reg: number; mask: number } | undefined;
  private readonly rtcPulls: (typeof RTC_PULLS)[Chip];
  /** Levels the engine drives onto pads for their RTC_IO pull (RTC_PULLS). */
  private pulled = new Map<Pin, boolean>();
  /** When the engine next looks at the RTC pulls. */
  private nextPullCheck: Microseconds = 0;

  constructor(emu: WasmEmulator, chip: Chip, startupLogs: Array<[LogLevel, string]>, epochMs: number,
    packageDir: string) {
    this.emu = emu;
    this.pins = CHIP_PINS[chip];
    this.pendingCpuReset = PENDING_CPU_RESET[chip];
    this.rtcPulls = RTC_PULLS[chip];
    this.pendingLogs = startupLogs;
    this.epochMs = epochMs;
    this.partsHost = new EmuParts(emu, cosimDirs(packageDir));
    // What the glue and the emulator print while a part is handled goes with the next step's events.
    const host = this.partsHost;
    this.parts = {
      shipped: () => host.shipped(),
      add: (name: string, module: string | Uint8Array, wiring: PartWiring) => this.quietly(() => host.add(name, module, wiring)),
      remove: (name: string) => this.quietly(() => host.remove(name)),
      input: (name: string, kind: string) => this.quietly(() => host.input(name, kind)),
      state: (name: string) => this.quietly(() => host.state(name)),
      render: (name: string) => this.quietly(() => host.render(name)),
    };
  }

  /**
   * Run `fn` with the engine's console and clock, keeping what it printed for
   * the next step's events; for a promise, until it settles. Nothing else runs
   * on the bench meanwhile: its requests are handled one at a time.
   */
  private quietly<T>(fn: () => T): T {
    const logs: Array<[LogLevel, string]> = [];
    const saved = { log: console.log, warn: console.warn, error: console.error, now: Date.now };
    const grab = (level: LogLevel) => (...args: unknown[]) => {
      logs.push([level, args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ')]);
    };
    Object.assign(console, { log: grab('info'), warn: grab('warn'), error: grab('error') });
    Date.now = () => this.epochMs + Math.floor(this.now() / 1000);
    const restore = () => {
      Object.assign(console, { log: saved.log, warn: saved.warn, error: saved.error });
      Date.now = saved.now;
      this.pendingLogs.push(...logs);
    };
    let value: T;
    try {
      value = fn();
    } catch (error) {
      restore();
      throw error;
    }
    if (value instanceof Promise) return value.finally(restore) as T;
    restore();
    return value;
  }

  now(): Microseconds {
    return this.base + this.emu.emulated_us();
  }

  private setPower(on: boolean): void {
    if (!on) this.powerCycled = true;
    // esp-emu logs EN changes to the console, which is the host's protocol channel:
    // keep them for the next step's events, as every other engine call does.
    const { logs } = inEngineHost(() => this.epochMs + Math.floor(this.now() / 1000), () => this.emu.set_en(on));
    this.pendingLogs.push(...logs);
  }

  faulted(): boolean {
    return this.emu.faulted();
  }

  advance(us: Microseconds): EngineEvent[] {
    const { value: events, logs } = inEngineHost(
      () => this.epochMs + Math.floor(this.now() / 1000), () => this.step(us));
    const at = this.now();
    const all = [...this.pendingLogs, ...logs];
    this.pendingLogs = [];
    return all.length
      ? [...all.map(([level, text]): EngineEvent => ({ kind: 'log', at, level, text: text.trimEnd() })), ...events]
      : events;
  }

  private step(us: Microseconds): EngineEvent[] {
    const events: EngineEvent[] = [];
    if (this.emu.faulted()) return events;

    const target = this.now() + us;
    const slice = Math.min(us, this.partsHost.active ? PART_SLICE_US : us, this.screenOpen ? NET_SLICE_US : us);
    // run_until counts cycles; the firmware may change the CPU clock part-way,
    // so run again for whatever emulated time is still missing.
    const limit = 16 + 2 * Math.ceil(us / slice);
    for (let i = 0; i < limit && this.now() < target && !this.emu.faulted(); i++) {
      const remaining = Math.min(slice, target - this.now());
      const cycles = Math.max(1, Math.round(this.emu.cycles_per_us() * remaining));
      const uart = this.emu.run_until(cycles);
      if (uart) events.push({ kind: 'uart', at: this.now(), port: 0, data: uart });
      if (this.emu.needs_restart() || this.cpuResetPending()) this.restart(events);
      if (this.rtcPulls && this.now() >= this.nextPullCheck) {
        this.applyRtcPulls(this.rtcPulls);
        this.nextPullCheck = this.now() + RTC_PULL_CHECK_US;
      }
      if (this.partsHost.active) this.partsHost.service();
      if (this.screenOpen) this.drainNet(events);
    }

    const at = this.now();
    this.collectPinChanges(at, events);
    this.drainNet(events);

    if (this.emu.faulted() && !this.faultReported) {
      this.faultReported = true;
      events.push({ kind: 'fault', at, report: this.emu.fault_report() });
    }
    return events;
  }

  /** The firmware asked for a CPU reset that esp-emu left undone (PENDING_CPU_RESET). */
  private cpuResetPending(): boolean {
    const pending = this.pendingCpuReset;
    if (!pending) return false;
    const bytes = this.emu.read_memory(pending.reg, 4);
    const value = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
    return (value & pending.mask) !== 0;
  }

  /**
   * Drive each RTC pad nobody else drives to the level its RTC_IO pull gives
   * (RTC_PULLS): low for a pull-down alone, high otherwise, which is also how
   * esp-emu reads a pad with no pull. A pad the bench or a part drives, or
   * one the firmware drives as an output, is left alone.
   */
  private applyRtcPulls(pulls: NonNullable<(typeof RTC_PULLS)[Chip]>): void {
    const bytes = this.emu.read_memory(pulls.base, pulls.length);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let state: Uint32Array | undefined;
    for (const [pin, reg, rue, rde] of pulls.pads) {
      if (this.inputs.has(pin) || this.partsHost.wired(pin)) continue;
      const value = view.getUint32(reg - pulls.base, true);
      const level = !(((value >>> rde) & 1) === 1 && ((value >>> rue) & 1) === 0);
      if ((this.pulled.get(pin) ?? true) === level) continue;
      state ??= this.emu.gpio_state(); // [out_lo, out_hi, enable_lo, enable_hi]
      if ((((state[pin < 32 ? 2 : 3] ?? 0) >>> (pin % 32)) & 1) === 1) continue;
      this.emu.gpio_set_input(pin, level);
      this.pulled.set(pin, level);
    }
  }

  private restart(events: EngineEvent[]): void {
    const at = this.now();
    this.emu.restart();
    this.base = at - this.emu.emulated_us(); // the clock goes on from the restart
    // A reset clears RTC_IO: let go of the pads held for their pull, back to how esp-emu reads a pad with none.
    for (const [pin, level] of this.pulled) if (!level) this.emu.gpio_set_input(pin, true);
    this.pulled.clear();
    this.nextPullCheck = 0;
    for (const [pin, level] of this.inputs) this.emu.gpio_set_input(pin, level);
    events.push({ kind: 'restart', at, reason: this.powerCycled ? 'power_on' : 'software' });
    this.powerCycled = false;
  }

  /** Network events so far; a connection `screen` says no to is refused before the firmware sees it open. */
  private drainNet(events: EngineEvent[]): void {
    for (const event of parseNetEvents(this.emu.net_event_drain(), this.now())) {
      if (event.kind === 'tcp_open' && this.screenOpen && !this.screenOpen(event.ip, event.port)) {
        this.emu.net_tcp_opened(event.flow, false);
        this.refused.add(event.flow);
      }
      events.push(event);
    }
  }

  private collectPinChanges(at: Microseconds, events: EngineEvent[]): void {
    const [outLo = 0, outHi = 0, enLo = 0, enHi = 0] = this.emu.gpio_state();
    const next = new Map<Pin, boolean>();
    for (let pin = 0; pin < this.pins.count; pin++) {
      const word = pin < 32 ? 0 : 1;
      const bit = pin % 32;
      const enabled = (((word ? enHi : enLo) >>> bit) & 1) === 1;
      if (!enabled || this.pins.flash.has(pin)) continue;
      const level = (((word ? outHi : outLo) >>> bit) & 1) === 1;
      next.set(pin, level);
      if (this.outputs.get(pin) !== level) events.push({ kind: 'pin', at, pin, level });
    }
    this.outputs = next;
  }

  setInput(pin: Pin, level: boolean): void {
    this.inputs.set(pin, level);
    this.emu.gpio_set_input(pin, level);
  }

  output(pin: Pin): boolean | undefined {
    return this.outputs.get(pin);
  }

  uartWrite(port: number, data: Uint8Array): void {
    if (port !== 0) throw new Error(`esp-emu-wasm: UART${port} input is not supported`);
    this.emu.uart_input(data);
  }

  accept(flow: number, ok: boolean): void {
    if (this.refused.delete(flow)) return;
    this.emu.net_tcp_opened(flow, ok);
  }

  screen(decide: (ip: string, port: number) => boolean): void {
    this.screenOpen = decide;
  }

  send(flow: number, data: Uint8Array): void {
    this.emu.net_tcp_send(flow, data);
  }

  close(flow: number, reset: boolean): void {
    this.emu.net_tcp_close(flow, reset);
  }

  sendUdp(port: number, ip: string, srcPort: number, data: Uint8Array): void {
    this.emu.net_udp_send(port, ipBytes(ip), srcPort, data);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.emu.free();
  }
}

const plugin: EnginePlugin = {
  name: 'esp-emu-wasm',
  capabilities: ['host_clock', 'direct_gpio', 'flow_network', 'power_control', 'virtual_parts'],

  async create(options: EngineOptions): Promise<Engine> {
    const { firmware, wifi } = options;
    const epochMs = options.epochMs ?? DEFAULT_EPOCH_MS;
    if (!(CHIPS as readonly string[]).includes(firmware.chip)) {
      throw new Error(`esp-emu-wasm adapter supports ${CHIPS.join(', ')}, not ${firmware.chip}`);
    }
    const { mod, dir } = await loadModule();
    const { value: emu, logs } = inEngineHost(() => epochMs, () => {
      const emu = new mod.WasmEmulator(firmware.chip);
      emu.load_default_rom();
      if (wifi) emu.set_wifi_config(wifi.ssid, wifi.password);
      // Boot through the mask ROM, as the esp-emu CLI and page do. With the ROM
      // skipped (the default here), on the S3 and C3 the firmware crashes when
      // it starts Wi-Fi after esp_restart().
      emu.set_boot_from_rom(true);
      emu.load_firmware(firmware.flash);
      if (firmware.elf) emu.load_app_elf(firmware.elf);
      emu.net_enable(true);
      return emu;
    });
    return new EspEmuWasmEngine(emu, firmware.chip as Chip, logs, epochMs, dir);
  },
};

export default plugin;
