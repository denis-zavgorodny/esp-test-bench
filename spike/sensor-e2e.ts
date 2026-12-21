// Spike: the power sensor firmware end to end, in Arrange / Act / Assert,
// against an HTTPS service inside the bench. Runs it twice and compares the
// recordings for determinism.
//
// SENSOR_POC points at a test build of the sensor (test CA, URL
// https://10.0.2.1:8443/sensor, Wi-Fi poc-ssid); it is not part of this repo.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Bench, httpService, type BenchRecord, type Recording } from '@esp-test-bench/core';

const POC = process.env.SENSOR_POC ?? '/private/tmp/claude-501/s/229031235168/scratchpad/espemu/poc';
const firmware = {
  chip: 'esp32',
  flash: new Uint8Array(readFileSync(join(POC, 'merged.bin'))),
  elf: new Uint8Array(readFileSync(join(POC, 'fw/.pio/build/esp32dev/firmware.elf'))),
};
const tls = { cert: readFileSync(join(POC, 'certs/server.pem')), key: readFileSync(join(POC, 'certs/server.key')) };
const MAINS_PIN = 27;
const S = 1e6;

type Http = Extract<BenchRecord, { kind: 'http_request' }>;
const isPost = (mains: boolean) => (r: BenchRecord): r is Http =>
  r.kind === 'http_request' && r.method === 'POST' && r.path === '/sensor' && JSON.parse(r.body).mains === mains;

async function scenario() {
  const wall = performance.now();
  // Arrange: mains on, the server accepts reports, the sensor has reported "on".
  const bench = await Bench.start({
    engine: 'esp-emu-wasm', firmware, wifi: { ssid: 'poc-ssid', password: 'poc-password' },
    services: [httpService({ name: 'power-server', ip: '10.0.2.1', port: 8443, tls,
      handler: (_req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"ok":true}'); } })],
  });
  bench.phase('arrange');
  bench.setPin(MAINS_PIN, true);
  await bench.runUntil(isPost(true), 30 * S, 'first report with mains on');

  // Act: mains goes off.
  bench.phase('act');
  const cutAt = bench.now();
  bench.setPin(MAINS_PIN, false);

  // Assert: the server hears "off" within 5 s of emulated time.
  bench.phase('assert');
  const off = await bench.runUntil(isPost(false), 5 * S, 'report with mains off') as Http;
  const reaction = (off.at - cutAt) / 1e3;
  assert.ok(reaction > 2000, `debounce is 2 s; reported after ${reaction.toFixed(0)} ms`);
  assert.equal(off.headers['content-type'], 'application/json');

  const st = bench.stats;
  console.log(`  steps ${st.steps}, engine ${(st.engineMs / 1000).toFixed(2)} s, settle ${(st.settleMs / 1000).toFixed(2)} s (${st.settleTurns} turns)`);
  const result = { reactionMs: reaction, emulatedS: bench.now() / S, wallS: (performance.now() - wall) / 1000,
    recording: bench.recording as Recording, records: bench.recording.behaviour().length };
  await bench.close();
  return result;
}

const TOLERANCE_US = 10_000;
const runs = [await scenario(), await scenario()];
runs.forEach((r, i) => console.log(`run ${i + 1}: "off" reported ${r.reactionMs.toFixed(0)} ms after the cut; ` +
  `${r.emulatedS.toFixed(1)} s emulated in ${r.wallS.toFixed(1)} s wall, ${r.records} records`));
const cmp = runs[0]!.recording.compare(runs[1]!.recording, TOLERANCE_US);
if (cmp.same) {
  console.log(`same behaviour within ${TOLERANCE_US / 1000} ms; largest drift ${(cmp.maxDriftUs / 1000).toFixed(3)} ms`);
} else {
  console.log(`DIFFERENT at record ${cmp.index}: ${cmp.reason}\n  1: ${JSON.stringify(cmp.left)?.slice(0, 200)}\n  2: ${JSON.stringify(cmp.right)?.slice(0, 200)}`);
}
