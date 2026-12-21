import { Bench } from '@esp-test-bench/core';
import { buildFirmware } from '../packages/conformance/src/firmware.ts';
const fw = (await buildFirmware('etb-probe'));
for (const wifi of [false, true]) {
  const bench = await Bench.start({ engine: 'esp-emu-wasm', firmware: fw, wifi: { ssid: 'etb-ssid', password: 'etb-password' } });
  await bench.waitForLine(/^ETB boot/, 3e6);
  if (wifi) { bench.uartWrite('wifi etb-ssid etb-password\n'); await bench.waitForLine(/^ETB wifi/, 25e6); }
  const w = performance.now(); const e = bench.now();
  bench.uartWrite('select 1500\n');
  let r; try { r = await bench.waitForLine(/^ETB select/, 6e6); } catch (x) { r = String(x); }
  console.log(`wifi=${wifi}: ${r}  (${((bench.now()-e)/1e6).toFixed(2)} s emulated, ${((performance.now()-w)/1000).toFixed(2)} s wall)`);
  await bench.close();
}
