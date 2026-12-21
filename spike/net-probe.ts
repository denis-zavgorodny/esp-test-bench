// Dumps raw network events while the probe joins Wi-Fi and sends UDP and TCP.
import plugin from '@esp-test-bench/engine-esp-emu-wasm';
import { buildFirmware } from '../packages/conformance/src/firmware.ts';

const engine = await plugin.create({ firmware: (await buildFirmware('etb-probe')), wifi: { ssid: 'etb-ssid', password: 'etb-password' } });
const say = (s: string) => { console.log('>>', s); engine.uartWrite(0, new TextEncoder().encode(s + '\n')); };
let uart = '';
let gw = '';
let stage = 0;
const hex = (d: Uint8Array) => Buffer.from(d).toString('hex');
while (engine.now() < 25e6) {
  for (const e of engine.clock!.advance(1000)) {
    if (e.kind === 'uart') { uart += e.data; continue; }
    if (e.kind === 'pin') continue;
    if (e.kind === 'udp') {
      console.log(`${(e.at/1e3).toFixed(0)}ms udp parsed`, { srcPort: e.srcPort, ip: e.ip, port: e.port }, 'data', hex(e.data), JSON.stringify(Buffer.from(e.data).toString('latin1')));
      if (e.port === 9999) engine.net!.sendUdp(e.srcPort, e.ip, e.port, new TextEncoder().encode('pong'));
    } else if (e.kind === 'tcp_open') {
      console.log(`${(e.at/1e3).toFixed(0)}ms`, e); engine.net!.accept(e.flow, true);
    } else if (e.kind === 'tcp_data') {
      console.log(`${(e.at/1e3).toFixed(0)}ms tcp_data`, e.flow, JSON.stringify(Buffer.from(e.data).toString())); engine.net!.send(e.flow, new TextEncoder().encode('world\n'));
    } else console.log(`${(e.at/1e3).toFixed(0)}ms`, e);
  }
  let nl;
  while ((nl = uart.indexOf('\n')) >= 0) {
    const l = uart.slice(0, nl).trimEnd(); uart = uart.slice(nl + 1);
    if (!l.startsWith('ETB') || l.startsWith('ETB tick')) continue;
    console.log(`${(engine.now()/1e3).toFixed(0)}ms`, l);
    const m = l.match(/gw (\S+)/); if (m) gw = m[1]!;
    if (stage === 1 && gw) { stage = 2; say(`udp ${gw} 9999`); }
    else if (stage === 2 && l.startsWith('ETB udp')) { stage = 3; say(`tcp ${gw} 7000`); }
  }
  if (stage === 0 && engine.now() > 1.5e6) { stage = 1; say('wifi etb-ssid etb-password'); }
}
await engine.dispose();
