import { Bench } from '@esp-test-bench/core';
import { buildFirmware } from '../packages/conformance/src/firmware.ts';
const fw = (await buildFirmware('etb-probe'));
for (const wifi of [false, true]) for (const stepUs of [1000, 10000]) {
  const bench = await Bench.start({ engine: 'esp-emu-wasm', firmware: fw, wifi: { ssid: 'etb-ssid', password: 'etb-password' }, stepUs });
  await bench.waitForLine(/^ETB boot/, 3e6);
  if (wifi) { bench.uartWrite('wifi etb-ssid etb-password\n'); await bench.waitForLine(/^ETB wifi/, 25e6); }
  const w = performance.now(); let raw = 0;
  const t = performance.now();
  await bench.run(5e6);
  const wall = (performance.now() - w) / 1000;
  console.log(`wifi=${wifi} step=${stepUs/1000}ms: 5 s emulated idle in ${wall.toFixed(2)} s wall (${(5/wall).toFixed(1)}x real time)`);
  await bench.close();
}
