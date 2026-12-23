// What SNTP traffic does configTime() send, and does an answer from the bench set the clock?
// node spike/sntp.ts [answer]
import plugin from '@esp-test-bench/engine-esp-emu-wasm';
import { dnsService } from '../packages/core/src/services.ts';
import { buildFirmware } from '../packages/conformance/src/firmware.ts';

const answer = process.argv[2] === 'answer';
const engine = await plugin.create({ firmware: (await buildFirmware('etb-probe')), wifi: { ssid: 'etb-ssid', password: 'etb-password' } });
const say = (s: string) => { console.log('>>', s); engine.uartWrite(0, new TextEncoder().encode(s + '\n')); };
const hex = (d: Uint8Array) => Buffer.from(d).toString('hex');
const dns = dnsService({ hosts: { 'pool.ntp.org': '198.51.100.9' } });
const NTP_UNIX = 2208988800;
const serverTime = Date.UTC(2026, 5, 1, 12, 0, 0);
let uart = '', stage = 0;
function ntpReply(q: Uint8Array, ms: number): Uint8Array {
  const r = Buffer.alloc(48);
  r[0] = (0 << 6) | (((q[0]! >> 3) & 7) << 3) | 4; r[1] = 1; r[2] = q[2]!; r[3] = 0xec;
  r.write('ETB', 12, 'latin1');
  const ts = (off: number) => { const s = Math.floor(ms / 1000) + NTP_UNIX; r.writeUInt32BE(s, off); r.writeUInt32BE(Math.floor(((ms % 1000) / 1000) * 2 ** 32), off + 4); };
  ts(16); Buffer.from(q).copy(r, 24, 40, 48); ts(32); ts(40);
  return r;
}
while (engine.now() < 60e6 && stage < 4) {
  for (const e of engine.clock!.advance(1000)) {
    if (e.kind === 'uart') { uart += e.data; continue; }
    if (e.kind !== 'udp') continue;
    console.log(`${(e.at/1e3).toFixed(0)}ms udp`, { srcPort: e.srcPort, ip: e.ip, port: e.port }, hex(e.data).slice(0, 100));
    if (e.port === 53) dns.receive(e.data, (r) => engine.net!.sendUdp(e.srcPort, e.ip, e.port, r), { now: () => e.at, record: (r) => console.log('   ', JSON.stringify(r)) });
    if (answer && e.port === 123) engine.net!.sendUdp(e.srcPort, e.ip, e.port, ntpReply(e.data, serverTime + e.at / 1000));
  }
  let nl;
  while ((nl = uart.indexOf('\n')) >= 0) {
    const l = uart.slice(0, nl).trimEnd(); uart = uart.slice(nl + 1);
    if (!l.startsWith('ETB') || l.startsWith('ETB tick')) continue;
    console.log(`${(engine.now()/1e3).toFixed(0)}ms`, l);
    if (l.startsWith('ETB wifi ip')) { stage = 2; say('time pool.ntp.org'); }
    else if (l.startsWith('ETB time')) stage = 4;
  }
  if (stage === 0 && engine.now() > 1.5e6) { stage = 1; say('wifi etb-ssid etb-password'); }
}
console.log('serverTime(s) =', serverTime / 1000);
await engine.dispose();
