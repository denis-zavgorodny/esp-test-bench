// Spike (2026-12-22): esp-emu's EN pin from the host. Does set_en(false) hold
// the chip in reset while emulated time goes on, does set_en(true) give a
// power-on boot, and does a pulse with no time between work as a reset?
// Result: yes to all three (boot reason 1, POWERON). It also found that
// emulated_us() starts again from 0 after any restart, which the adapter took
// as time still to run; the adapter now keeps an offset (engine time = offset
// + emulated_us()). This script calls set_en directly, so its restarts show
// reason "software"; Bench.power() / reset() give "power_on".
import { Bench } from '@esp-test-bench/core';
import { buildFirmware } from '@esp-test-bench/conformance';

const S = 1e6;
const bench = await Bench.start({ engine: 'esp-emu-wasm', firmware: await buildFirmware('etb-probe') });
const emu = (bench.engine as any).emu;
const show = (what: string) => console.log(`${(bench.now() / S).toFixed(3)} s  ${what}`);

await bench.waitForLine(/^ETB boot /, 3 * S);
await bench.run(1.5 * S);
show('EN low (power off)');
emu.set_en(false);
const before = bench.recording.records.length;
await bench.run(2 * S);
show(`while off: ${bench.recording.records.slice(before).filter((r) => r.kind === 'uart').length} UART lines, en_held=${emu.en_held()}`);
show('EN high (power on)');
emu.set_en(true);
await bench.run(1.5 * S);
show('EN pulse with no time between (reset button)');
emu.set_en(false);
emu.set_en(true);
await bench.run(1.5 * S);

for (const r of bench.recording.records) {
  if (r.kind === 'uart' && /ETB (boot|tick)/.test(r.line)) console.log(`${(r.at / S).toFixed(3)} s  ${r.line}`);
  if (r.kind === 'restart') console.log(`${(r.at / S).toFixed(3)} s  restart (${r.reason})`);
}
await bench.close();
