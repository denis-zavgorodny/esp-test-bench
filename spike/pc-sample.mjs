// Samples the PC of both cores while the probe is stuck in "tcp" to a silent port.
import fs from 'node:fs';
const dir = `${process.env.HOME}/.cache/esp-test-bench/engines/esp-emu-wasm/1.6.0`;
const mod = await import(`file://${dir}/esp_emu.js`);
const quiet = console.log; console.log = () => {}; console.warn = () => {};
mod.initSync({ module: fs.readFileSync(`${dir}/esp_emu_bg.wasm`) });
const B = 'packages/conformance/firmware/etb-probe/.pio/build/esp32';
const emu = new mod.WasmEmulator('esp32');
emu.load_default_rom(); emu.set_wifi_config('etb-ssid', 'etb-password');
emu.load_firmware(new Uint8Array(fs.readFileSync(`${B}/merged.bin`)));
emu.load_app_elf(new Uint8Array(fs.readFileSync(`${B}/firmware.elf`)));
emu.net_enable(true);
const say = (s) => emu.uart_input(new TextEncoder().encode(s + '\n'));
let uart = '', all = '', stage = 0;
const counts = new Map();
const step = () => { const out = emu.run_until(Math.round(emu.cycles_per_us() * 1000)); uart += out; all += out; emu.net_event_drain(); };
while (emu.emulated_us() < 12e6) {
  step();
  let nl;
  while ((nl = uart.indexOf('\n')) >= 0) {
    const l = uart.slice(0, nl).trimEnd(); uart = uart.slice(nl + 1);
    if (stage === 0 && l.startsWith('ETB boot')) { stage = 1; say('wifi etb-ssid etb-password'); }
    else if (stage === 1 && l.startsWith('ETB wifi')) { stage = 2; all = ''; say(`tcp ${l.split(' ').at(-1)} 7001`); }
  }
  if (stage === 2 && emu.emulated_us() > 4e6) {
    for (const h of [0, 1]) { const pc = emu.hart_pc(h) >>> 0; const k = `${h}:${pc.toString(16)}`; counts.set(k, (counts.get(k) ?? 0) + 1); }
  }
}
console.log = quiet;
console.log('UART after the tcp command:', JSON.stringify(all.slice(0, 600)));
const top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 400);
console.log(top.map(([k, n]) => `${k} ${n}`).join('\n'));
