// Where does the firmware's DNS query go, and does an answer from the bench reach it?
import plugin from '@esp-test-bench/engine-esp-emu-wasm';
import { buildFirmware } from '../packages/conformance/src/firmware.ts';

const answer = process.argv[2] === 'answer';
const engine = await plugin.create({ firmware: (await buildFirmware('etb-probe')), wifi: { ssid: 'etb-ssid', password: 'etb-password' } });
const say = (s: string) => { console.log('>>', s); engine.uartWrite(0, new TextEncoder().encode(s + '\n')); };
const hex = (d: Uint8Array) => Buffer.from(d).toString('hex');
let uart = '', stage = 0;
function dnsReply(q: Uint8Array, ip: number[]): Uint8Array {
  const b = Buffer.from(q);
  let i = 12; while (b[i] !== 0) i += b[i]! + 1; const qEnd = i + 5;
  const head = Buffer.from(b.subarray(0, qEnd));
  head.writeUInt16BE(0x8180, 2); head.writeUInt16BE(1, 6); head.writeUInt16BE(0, 8); head.writeUInt16BE(0, 10);
  const ans = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...ip]);
  return Buffer.concat([head, ans]);
}
while (engine.now() < 40e6 && stage < 4) {
  for (const e of engine.clock!.advance(1000)) {
    if (e.kind === 'uart') { uart += e.data; continue; }
    if (e.kind === 'pin') continue;
    if (e.kind === 'udp') {
      console.log(`${(e.at/1e3).toFixed(0)}ms udp`, { srcPort: e.srcPort, ip: e.ip, port: e.port }, hex(e.data));
      if (answer && e.port === 53) engine.net!.sendUdp(e.srcPort, e.ip, e.port, dnsReply(e.data, [10, 0, 2, 77]));
    } else console.log(`${(e.at/1e3).toFixed(0)}ms`, e.kind);
  }
  let nl;
  while ((nl = uart.indexOf('\n')) >= 0) {
    const l = uart.slice(0, nl).trimEnd(); uart = uart.slice(nl + 1);
    if (!l.startsWith('ETB') || l.startsWith('ETB tick')) continue;
    console.log(`${(engine.now()/1e3).toFixed(0)}ms`, l);
    if (l.startsWith('ETB wifi ip')) { stage = 2; say('dns api.example.com'); }
    else if (l.startsWith('ETB dns')) stage = 4;
  }
  if (stage === 0 && engine.now() > 1.5e6) { stage = 1; say('wifi etb-ssid etb-password'); }
}
await engine.dispose();
