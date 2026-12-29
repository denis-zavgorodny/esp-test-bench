/**
 * The contract between esp-test-bench and an engine that runs ESP32 firmware.
 *
 * The core and every test depend on this package only. An engine adapter
 * (esp-emu WASM, native esp-emu, esp32sim, a real board on a rig) implements
 * it, and no type of the engine itself appears outside the adapter.
 *
 * An engine offers a base (load, run, UART, faults) and optional
 * capabilities, each an optional member of `Engine`. A capability is present
 * exactly when its member is; `capabilitiesOf` lists them.
 */

/** Emulated time in microseconds since the chip was powered on. */
export type Microseconds = number;

/** GPIO number as the chip's datasheet counts it. */
export type Pin = number;

export type Capability =
  /** The bench decides when emulated time moves (`Engine.clock`). */
  | 'host_clock'
  /** Pin inputs are driven and outputs read directly (`Engine.gpio`). */
  | 'direct_gpio'
  /** The firmware's TCP and UDP traffic arrives as host-side flows (`Engine.net`). */
  | 'flow_network'
  /** The chip's power, as its EN (CHIP_PU) pin, is driven from the host (`Engine.power`). */
  | 'power_control'
  /** Virtual parts, device models on the chip's pins and buses, are plugged in from the host (`Engine.parts`). */
  | 'virtual_parts';

export const ALL_CAPABILITIES: readonly Capability[] = ['host_clock', 'direct_gpio', 'flow_network', 'power_control',
  'virtual_parts'];

export interface FirmwareImage {
  chip: string;
  /** Merged flash image: bootloader, partition table and app at their offsets. */
  flash: Uint8Array;
  /** The app's ELF, for symbols in fault reports and debugging. Optional. */
  elf?: Uint8Array;
}

export interface WifiNetwork {
  ssid: string;
  password: string;
}

export interface EngineOptions {
  firmware: FirmwareImage;
  /** The access point the firmware can join. Without it, no Wi-Fi network is offered. */
  wifi?: WifiNetwork;
  /**
   * Wall-clock time, in Unix milliseconds, at emulated time 0. The engine's
   * world clock is this plus emulated time, never the host's clock, so runs
   * repeat. Default: DEFAULT_EPOCH_MS.
   */
  epochMs?: number;
}

/** 2026-01-01T00:00:00Z. */
export const DEFAULT_EPOCH_MS = Date.UTC(2026, 0, 1);

export interface EngineInfo {
  /** Plugin name, as configuration refers to it: "esp-emu-wasm". */
  name: string;
  /** Version of the engine itself, not of the adapter. */
  version: string;
  chips: readonly string[];
}

/** Something the engine observed while it ran. Times are emulated. */
export type EngineEvent =
  | { kind: 'uart'; at: Microseconds; port: number; data: string }
  | { kind: 'pin'; at: Microseconds; pin: Pin; level: boolean }
  | { kind: 'restart'; at: Microseconds; reason: 'software' | 'power_on' }
  | { kind: 'fault'; at: Microseconds; report: string }
  /** A diagnostic from the engine itself, not from the firmware. */
  | { kind: 'log'; at: Microseconds; level: 'info' | 'warn' | 'error'; text: string }
  | NetEvent;

export type NetEvent =
  | { kind: 'tcp_open'; at: Microseconds; flow: number; ip: string; port: number }
  | { kind: 'tcp_data'; at: Microseconds; flow: number; data: Uint8Array }
  | { kind: 'tcp_close'; at: Microseconds; flow: number; reset: boolean }
  | { kind: 'udp'; at: Microseconds; srcPort: number; ip: string; port: number; data: Uint8Array };

/** Base operations every engine supports. */
export interface Engine {
  readonly info: EngineInfo;
  readonly clock?: HostClock;
  readonly gpio?: DirectGpio;
  readonly net?: FlowNetwork;
  readonly power?: PowerControl;
  readonly parts?: VirtualParts;

  /** Emulated time now. */
  now(): Microseconds;
  /** Whether the chip stopped on a fault it cannot run past. */
  faulted(): boolean;
  /** Bytes for the firmware's UART receive buffer. */
  uartWrite(port: number, data: Uint8Array): void;
  /** Free everything the engine holds. The engine is unusable afterwards. */
  dispose(): Promise<void>;
}

/**
 * `host_clock`: emulated time moves only inside `advance`, so a run is the
 * same however fast the host is.
 */
export interface HostClock {
  /**
   * Run until emulated time has moved by `us`, or less if the chip faults,
   * and return what happened, in order. Pin events carry the time of the
   * step's end: their resolution is the step size.
   */
  advance(us: Microseconds): EngineEvent[];
}

/** `direct_gpio`: the bench is the wire on each pin. */
export interface DirectGpio {
  /** Drive a pin's input level, as a wire on the pin would. */
  setInput(pin: Pin, level: boolean): void;
  /** Output level of a pin the firmware drives, or undefined if it does not. */
  output(pin: Pin): boolean | undefined;
}

/**
 * `flow_network`: the firmware's connections end at the host, one flow per
 * TCP connection. The firmware reaches a gateway; the bench decides what
 * answers there.
 */
export interface FlowNetwork {
  /** Answer a `tcp_open`: accept the connection or refuse it. */
  accept(flow: number, ok: boolean): void;
  /**
   * Optional: `decide` is asked about each connection as soon as the engine
   * sees it, before the firmware's `connect()` can complete, and a `false`
   * refuses it at once, as a closed port does. An engine whose own network
   * answers a connection before the host does needs it for a refusal to reach
   * `connect()`. The `tcp_open` event still follows; `accept` for a flow
   * refused this way is ignored.
   */
  screen?(decide: (ip: string, port: number) => boolean): void;
  send(flow: number, data: Uint8Array): void;
  close(flow: number, reset: boolean): void;
  /** A datagram to the firmware's `port`, from `ip:srcPort`. */
  sendUdp(port: number, ip: string, srcPort: number, data: Uint8Array): void;
}

/**
 * `power_control`: the bench holds the chip's EN pin, as a board's power and
 * reset button do. Emulated time goes on while the chip is off; turning it on
 * boots the firmware with a power-on reset (a `restart` event with reason
 * `power_on`). Flash keeps its contents, RAM does not.
 */
export interface PowerControl {
  /** Power the chip on (EN released) or off (EN held low). */
  power(on: boolean): void;
}

/** How a part is wired: its own pin names to the chip's GPIO numbers, and an I2C address it takes. */
export interface PartWiring {
  pins: Record<string, Pin>;
  addr?: number;
}

/**
 * `virtual_parts`: device models on the chip's pins and buses, such as a
 * potentiometer on an ADC pad, a DHT22 on one wire or a display on I2C. A
 * part is a WebAssembly module in esp-emu's part format (its PART_ABI): one
 * the engine ships, by name, or the bytes of one of the test's own. Parts
 * answer within the step that asks them, so a run with parts repeats.
 */
export interface VirtualParts {
  /** Names of the parts the engine ships, such as "dht22". */
  shipped(): readonly string[];
  /**
   * Plug a part in, before the firmware runs or while it does. Resolves once
   * the engine accepted it; rejects with the reason it was refused (a pad
   * taken, a pad the chip lacks, a module that is not a part).
   */
  add(name: string, module: string | Uint8Array, wiring: PartWiring): Promise<void>;
  /** Take a part off: what it drove is let go, an address it answered has nobody on it. */
  remove(name: string): void;
  /** An interaction, in the part's own words: "press", "more", or a value, "set:temperature=21.5". */
  input(name: string, kind: string): Promise<void>;
  /** What the part shows, as `{ name: value }` in its own words; null for a part that shows nothing. */
  state(name: string): Promise<Record<string, string> | null>;
  /** What the part draws (a screen), in the layout it states; null when it draws nothing. */
  render(name: string): Promise<Uint8Array | null>;
}

/** What a plugin package exports by default. */
export interface EnginePlugin {
  name: string;
  /** Capabilities the engine offers on every chip. */
  capabilities: readonly Capability[];
  create(options: EngineOptions): Promise<Engine>;
}

export function capabilitiesOf(engine: Engine): Set<Capability> {
  const caps = new Set<Capability>();
  if (engine.clock) caps.add('host_clock');
  if (engine.gpio) caps.add('direct_gpio');
  if (engine.net) caps.add('flow_network');
  if (engine.power) caps.add('power_control');
  if (engine.parts) caps.add('virtual_parts');
  return caps;
}

/** Thrown when a test or the core needs a capability the engine lacks. */
export class MissingCapability extends Error {
  readonly capability: Capability;
  readonly engine: string;

  constructor(capability: Capability, engine: string) {
    super(`engine ${engine} does not offer ${capability}`);
    this.name = 'MissingCapability';
    this.capability = capability;
    this.engine = engine;
  }
}

export function requireCapability<K extends 'clock' | 'gpio' | 'net' | 'power' | 'parts'>(
  engine: Engine, member: K,
): NonNullable<Engine[K]> {
  const value = engine[member];
  if (!value) {
    const capability = ({ clock: 'host_clock', gpio: 'direct_gpio', net: 'flow_network',
      power: 'power_control', parts: 'virtual_parts' } as const)[member];
    throw new MissingCapability(capability, engine.info.name);
  }
  return value as NonNullable<Engine[K]>;
}
