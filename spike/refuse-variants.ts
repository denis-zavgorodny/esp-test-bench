import plugin from '@esp-test-bench/engine-esp-emu-wasm';
import { buildFirmware } from '../packages/conformance/src/firmware.ts';
const fw = (await buildFirmware('etb-probe'));
for (const variant of ['refuse', 'accept-then-reset', 'no-answer']) {
  const engine = await plugin.create({ firmware: fw, wifi: { ssid: 'etb-ssid', password: 'etb-password' } });
  const say = (s: string) => engine.uartWrite(0, new TextEncoder().encode(s + '\n'));
  let uart = ''; let stage = 0; let sentAt = 0; let wall = 0; let opens = 0; let result = '';
  while (engine.now() < 20e6 && !result) {
    for (const e of engine.clock!.advance(1000)) {
      if (e.kind === 'uart') uart += e.data;
      if (e.kind === 'tcp_open') {
        opens++;
        if (variant === 'refuse') engine.net!.accept(e.flow, false);
        else if (variant === 'accept-then-reset') { engine.net!.accept(e.flow, true); engine.net!.close(e.flow, true); }
      }
    }
    let nl;
    while ((nl = uart.indexOf('\n')) >= 0) {
      const l = uart.slice(0, nl).trimEnd(); uart = uart.slice(nl + 1);
      if (stage === 0 && l.startsWith('ETB boot')) { stage = 1; say('wifi etb-ssid etb-password'); }
      else if (stage === 1 && l.startsWith('ETB wifi')) { stage = 2; sentAt = engine.now(); wall = performance.now(); say(`tcp ${l.split(' ').at(-1)} 7001`); }
      else if (stage === 2 && l.startsWith('ETB tcp')) result = l;
    }
  }
  console.log(`${variant.padEnd(18)} -> ${result || 'nothing'} after ${((engine.now()-sentAt)/1e6).toFixed(2)} s emulated, ${((performance.now()-wall)/1000).toFixed(2)} s wall, ${opens} tcp_open`);
  await engine.dispose();
}
