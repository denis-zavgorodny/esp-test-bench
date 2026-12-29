// Spike (2026-12-22): can the bench take the Wi-Fi away and give it back?
// esp-emu's soft AP (1.6.0, 1.7.0) has no "off", so this renames it (set_wifi_config).
// Result: no. The station never logs "Wi-Fi lost"; every connection is refused
// (after the 10 s timeout) while the name is changed, and still after it is
// back. So drop_wifi waits for an engine that can do it.
// Uses a bench build of a firmware that logs Wi-Fi changes (the power sensor's):
//   SENSOR=/path/to/sensor node spike/wifi-drop.ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Bench, DEFAULT_WIFI, httpService, projectCa } from '@esp-test-bench/core';

const SENSOR = process.env.SENSOR!;
const build = join(SENSOR, '.pio/build/bench');
const firmware = { chip: 'esp32', flash: new Uint8Array(readFileSync(join(build, 'esp-test-bench.bin'))),
  elf: new Uint8Array(readFileSync(join(build, 'firmware.elf'))) };
const tls = await (await projectCa(SENSOR)).issue(['10.0.2.1']);
const S = 1e6;

const bench = await Bench.start({ engine: 'esp-emu-wasm', firmware, wifi: DEFAULT_WIFI,
  services: [httpService({ name: 'api', ip: '10.0.2.1', port: 443, tls: { cert: tls.cert, key: tls.key },
    handler: (_q, r) => r.end('ok') })] });
bench.setPin(27, true);
await bench.waitForLine(/Wi-Fi connected/, 10 * S);
await bench.run(2 * S);
const emu = (bench.engine as any).emu;
const mark = (what: string) => { bench.note(what); console.log(`${(bench.now() / S).toFixed(3)} s  ${what}`); };

mark('AP renamed (gone)');
emu.set_wifi_config('gone-' + DEFAULT_WIFI.ssid, DEFAULT_WIFI.password);
await bench.run(70 * S);
mark('AP back');
emu.set_wifi_config(DEFAULT_WIFI.ssid, DEFAULT_WIFI.password);
await bench.run(80 * S);

for (const r of bench.recording.records) {
  if (r.kind === 'uart' && /Wi-Fi|POST|reconnect/.test(r.line)) console.log(`${(r.at / S).toFixed(3)} s  ${r.line}`);
  if (r.kind === 'http_request') console.log(`${(r.at / S).toFixed(3)} s  http ${r.method} ${r.path}`);
}
await bench.close();
