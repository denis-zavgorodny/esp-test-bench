#!/usr/bin/env node
// Usage: npm run conformance -- [engine name] [chip]   (default: esp-emu-wasm esp32)
import { loadEngine } from '@esp-test-bench/core';

import { buildFirmware } from './firmware.ts';
import { runSuite } from './suite.ts';

const name = process.argv[2] ?? 'esp-emu-wasm';
const plugin = await loadEngine(name);
const chip = process.argv[3] ?? 'esp32';
const firmware = await buildFirmware('etb-probe', chip);
console.log(`conformance: engine ${name}, chip ${firmware.chip}, capabilities ${plugin.capabilities.join(', ')}\n`);

const results = await runSuite(plugin, firmware, (r) => {
  const mark = { pass: 'PASS', fail: r.level === 'fidelity' ? 'GAP ' : 'FAIL', skip: 'SKIP' }[r.outcome];
  const timing = r.wallS === undefined ? '' : `  (${r.emulatedS!.toFixed(1)} s emulated in ${r.wallS.toFixed(2)} s)`;
  console.log(`${mark}  ${r.name}${timing}`);
  if (r.detail) console.log(`      ${r.detail}`);
});

const failed = results.filter((r) => r.outcome === 'fail' && r.level === 'required');
const gaps = results.filter((r) => r.outcome === 'fail' && r.level === 'fidelity');
console.log(`\n${failed.length ? 'NOT SUPPORTED' : 'SUPPORTED'}: ${results.filter((r) => r.outcome === 'pass').length} passed, ` +
  `${failed.length} failed, ${gaps.length} known gap(s), ${results.filter((r) => r.outcome === 'skip').length} skipped`);
process.exitCode = failed.length ? 1 : 0;
