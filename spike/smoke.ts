// Smoke run: the probe firmware on the esp-emu WASM engine for a few emulated seconds.
import plugin from '@esp-test-bench/engine-esp-emu-wasm';
import { buildFirmware } from '../packages/conformance/src/firmware.ts';

const seconds = Number(process.argv[2] ?? 3);
const firmware = (await buildFirmware('etb-probe'));
const t0 = performance.now();
const engine = await plugin.create({ firmware, wifi: { ssid: 'etb-ssid', password: 'etb-password' } });
console.log(`engine ready in ${(performance.now() - t0).toFixed(0)} ms`);
const start = performance.now();
let uart = '';
while (engine.now() < seconds * 1e6) {
  for (const e of engine.clock!.advance(1000)) {
    if (e.kind === 'uart') uart += e.data;
    else console.log(`${(e.at / 1e3).toFixed(1)} ms`, e.kind, JSON.stringify(e, (k, v) => k === 'at' || k === 'kind' ? undefined : v));
  }
}
for (const l of uart.split('\n')) if (l.startsWith('ETB')) console.log(l.trimEnd());
console.log(`${seconds} s emulated in ${((performance.now() - start) / 1000).toFixed(2)} s`);
await engine.dispose();
