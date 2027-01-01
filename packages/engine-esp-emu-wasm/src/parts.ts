/**
 * Virtual parts on the esp-emu WASM engine.
 *
 * A part is a WebAssembly module in esp-emu's part format. esp-emu's own glue
 * runs one: part-worker.js, written for a Web Worker in a browser page. Here
 * it runs in the bench's thread instead, so a part answers within the step
 * that asked it and a run repeats: a worker's answers would wait in a queue
 * while the step loop runs and land late by however long the host took.
 *
 * The glue is used as it is, from the pinned release. Its source is wrapped
 * once in a factory, `createPart(postMessage)`, so each part gets an instance
 * of its own: the module-level state of a worker script becomes the state of
 * one closure, and what a worker sends its page goes to `postMessage`. Its
 * MessagePort to the emulator is an object that hands each frame to the
 * emulator at once (`cosim_push_inbound`), and the engine hands it the
 * emulator's frames after every slice of emulated time (`service`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { PartWiring, Pin, VirtualParts } from '@esp-test-bench/engine-api';

export interface CosimEmulator {
  cosim_attach(quantumUs: number): void;
  cosim_service(): void;
  cosim_take_outbound(): Uint8Array | undefined;
  cosim_push_inbound(peer: string, data: Uint8Array): void;
  cosim_awaiting_device(): boolean;
  cosim_awaited(): string;
  cosim_unplug(peer: string): void;
}

/** A message the glue sends the page it runs under: loaded, ready, error, state, rendered. */
interface PageMessage {
  type: string;
  [key: string]: unknown;
}

/** One part's glue: takes what a page would post to its worker. */
type Deliver = (data: unknown) => Promise<void>;
type CreatePart = (postMessage: (message: PageMessage) => void) => Deliver;

/** The end of a MessageChannel the glue talks to the emulator through. */
interface Port {
  onmessage: ((event: { data: ArrayBuffer }) => void) | null;
  postMessage(data: ArrayBuffer): void;
  close(): void;
}

interface Part {
  deliver: Deliver;
  port: Port;
  /** What the glue said since it was last asked. */
  said: PageMessage[];
  /** The last picture the part drew: `render` hands over only what is new. */
  picture: Uint8Array | null;
  /** The chip's pins it is wired to. */
  pins: Pin[];
}

/** The heartbeat a part is polled at, in emulated µs, as in esp-emu's own pages. */
const QUANTUM_US = 1000;

/** Imports the glue makes, and where they are once it is wrapped. */
const GLUE_IMPORTS: Array<[string, string]> = [
  ['import pb from "./vendor/esp_cosim_pb.js";', 'vendor/esp_cosim_pb.js'],
  ['import { unpackFrame } from "./cosim.js";', 'cosim.js'],
];

const factories = new Map<string, Promise<CreatePart>>();

/** The glue in `cosimDir`, wrapped in a factory (see the module comment). */
function partFactory(cosimDir: string): Promise<CreatePart> {
  let factory = factories.get(cosimDir);
  if (!factory) {
    factory = (async () => {
      let body = readFileSync(join(cosimDir, 'part-worker.js'), 'utf8');
      const imports: string[] = [];
      for (const [line, file] of GLUE_IMPORTS) {
        if (!body.includes(line)) throw new Error(`esp-emu's part-worker.js no longer has ${line}`);
        body = body.replace(line, '');
        imports.push(line.replace(/"[^"]*"/, JSON.stringify(pathToFileURL(join(cosimDir, file)).href)));
      }
      const source = `${imports.join('\n')}
export function createPart(postMessage) {
  let onmessage;
${body}
  return (data) => onmessage({ data });
}
`;
      const module = await import(`data:text/javascript,${encodeURIComponent(source)}`);
      return module.createPart as CreatePart;
    })();
    factories.set(cosimDir, factory);
  }
  return factory;
}

const decoder = new TextDecoder();

export class EmuParts implements VirtualParts {
  private readonly parts = new Map<string, Part>();
  private attached = false;
  private readonly emu: CosimEmulator;
  private readonly dirs: { cosim: string; parts: string };
  private shippedNames: string[] | undefined;

  constructor(emu: CosimEmulator, dirs: { cosim: string; parts: string }) {
    this.emu = emu;
    this.dirs = dirs;
  }

  /** Whether any part is on the board: the engine then runs in short slices. */
  get active(): boolean {
    return this.parts.size > 0;
  }

  /** Whether a part is wired to `pin`: what it drives there is its own. */
  wired(pin: Pin): boolean {
    for (const part of this.parts.values()) if (part.pins.includes(pin)) return true;
    return false;
  }

  shipped(): readonly string[] {
    if (!this.shippedNames) {
      const index = join(this.dirs.parts, 'index.json');
      this.shippedNames = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) as string[] : [];
    }
    return this.shippedNames;
  }

  async add(name: string, module: string | Uint8Array, wiring: PartWiring): Promise<void> {
    if (this.parts.has(name)) throw new Error(`a part named ${name} is already on the board`);
    let bytes: Uint8Array;
    if (typeof module === 'string') {
      if (!this.shipped().includes(module)) {
        throw new Error(`esp-emu ships no part ${module}; it has ${this.shipped().join(', ') || 'none here'}`);
      }
      bytes = readFileSync(join(this.dirs.parts, `${module}.wasm`));
    } else {
      bytes = module;
    }
    if (!this.attached) {
      this.emu.cosim_attach(QUANTUM_US);
      this.attached = true;
    }

    const part: Part = { said: [], picture: null, pins: Object.values(wiring.pins), deliver: async () => {}, port: {
      onmessage: null,
      postMessage: (data) => this.emu.cosim_push_inbound(name, new Uint8Array(data)),
      close() {},
    } };
    part.deliver = (await partFactory(this.dirs.cosim))((message) => part.said.push(message));
    this.parts.set(name, part);

    const config: Record<string, unknown> = { pins: wiring.pins };
    if (wiring.addr !== undefined) config.addr = wiring.addr;
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    await part.deliver({ type: 'start', port: part.port, module: copy, config });
    this.service(); // its registration, and the emulator's answer
    const answer = part.said.find((m) => m.type === 'ready' || m.type === 'error');
    part.said = [];
    if (answer?.type !== 'ready') {
      this.forget(name);
      throw new Error(`part ${name}: ${answer ? String(answer.text) : 'it did not register with the emulator'}`);
    }
  }

  remove(name: string): void {
    if (!this.parts.has(name)) throw new Error(`no part named ${name}`);
    this.emu.cosim_unplug(name);
    this.forget(name);
  }

  async input(name: string, kind: string): Promise<void> {
    await this.ask(name, { type: 'input', kind });
    this.service();
  }

  async state(name: string): Promise<Record<string, string> | null> {
    const answer = (await this.ask(name, { type: 'state' })).find((m) => m.type === 'state');
    if (answer?.error) throw new Error(`part ${name}: ${String(answer.error)}`);
    const values = answer?.values as Record<string, unknown> | null | undefined;
    return values ? Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v)])) : null;
  }

  async render(name: string): Promise<Uint8Array | null> {
    const answer = (await this.ask(name, { type: 'render' })).find((m) => m.type === 'rendered');
    if (answer?.error) throw new Error(`part ${name}: ${String(answer.error)}`);
    const part = this.parts.get(name)!;
    if (answer?.bytes) part.picture = new Uint8Array(answer.bytes as Uint8Array);
    return part.picture ? part.picture.slice() : null;
  }

  /**
   * Hand every frame the emulator has for the parts to them, and their
   * answers back, until neither side has more. Called after every slice of
   * emulated time while parts are on the board. A bus transaction the chip
   * waits on is answered here; one still waiting after that is a part that
   * will not answer, and running on would hang the chip.
   */
  service(): void {
    if (!this.attached) return;

    for (let round = 0; ; round++) {
      this.emu.cosim_service();

      let frames = 0;

      for (let frame = this.emu.cosim_take_outbound(); frame && frame.length; frame = this.emu.cosim_take_outbound()) {
        frames++;
        const topicLength = frame[0]! | (frame[1]! << 8);
        const addressed = topicLength > 0 && frame[2] === 0x40; // '@name': a reply to one part
        const targets = addressed
          ? [this.parts.get(decoder.decode(frame.subarray(3, 2 + topicLength)))].filter((p) => p !== undefined)
          : [...this.parts.values()];
        for (const part of targets) part.port.onmessage?.({ data: frame.slice().buffer });
        this.emu.cosim_service();
      }

      if (!this.emu.cosim_awaiting_device()) return;

      if (frames === 0 && round > 2) {
        throw new Error(`a part did not answer the chip: ${this.emu.cosim_awaited()}`);
      }
    }
  }

  private async ask(name: string, message: PageMessage): Promise<PageMessage[]> {
    const part = this.parts.get(name);
    if (!part) throw new Error(`no part named ${name}`);

    part.said = [];
    await part.deliver(message);
    const said = part.said;
    part.said = [];

    return said;
  }

  private forget(name: string): void {
    const part = this.parts.get(name);

    if (part) part.port.onmessage = null;

    this.parts.delete(name);
  }
}
