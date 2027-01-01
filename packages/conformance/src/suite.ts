/**
 * Engine conformance suite: the same checks for every engine, on the
 * etb-probe reference firmware. An engine counts as supported once every
 * required case passes; `fidelity` cases report how closely it models the
 * chip, and a failure there is a known gap, not a broken engine.
 */
import assert from 'node:assert/strict';

import type { Capability, EnginePlugin, FirmwareImage } from '@esp-test-bench/engine-api';
import { Bench, dnsService, lineService, sntpService, udpService, type BenchRecord, type Service } from '@esp-test-bench/core';

const WIFI = { ssid: 'etb-ssid', password: 'etb-password' };
const MS = 1000;
const S = 1_000_000;

/** esp_reset_reason() values the probe prints. */
const RESET_POWERON = 1;
const RESET_SW = 3;

/** What the bench's time server reads at emulated time 0: 2026-06-01 12:00:00 UTC. */
const NTP_TIME_MS = Date.UTC(2026, 5, 1, 12);

export interface ConformanceCase {
  name: string;
  requires: Capability[];
  level: 'required' | 'fidelity';
  services?: () => Service[];
  run(bench: Bench, chip: string): Promise<void>;
}

/** Pins for the parts cases, per chip: an ADC1 pad, a free GPIO, and I2C pins. */
const PART_PINS: Record<string, { adc: number; dht: number; sda: number; scl: number }> = {
  esp32: { adc: 34, dht: 13, sda: 21, scl: 22 },
  esp32s3: { adc: 5, dht: 13, sda: 8, scl: 9 },
  esp32c3: { adc: 3, dht: 7, sda: 5, scl: 6 },
};

function partPins(chip: string) {
  const pins = PART_PINS[chip];
  if (!pins) throw new Error(`no part pins for ${chip}`);
  return pins;
}

async function joinWifi(bench: Bench): Promise<string> {
  await bench.waitForLine(/^ETB boot /, 3 * S);
  bench.uartWrite(`wifi ${WIFI.ssid} ${WIFI.password}\n`);
  const line = await bench.waitForLine(/^ETB wifi /, 25 * S);
  const match = line.match(/^ETB wifi ip (\S+) gw (\S+)$/);
  assert.ok(match, `Wi-Fi join failed: ${line}`);
  return match[2]!;
}

const uartLines = (records: BenchRecord[]) =>
  records.flatMap((r) => (r.kind === 'uart' && r.line.startsWith('ETB') ? [r] : []));

export const CASES: ConformanceCase[] = [
  {
    name: 'boot: the firmware starts after a power-on reset',
    requires: [],
    level: 'required',
    async run(bench) {
      const line = await bench.waitForLine(/^ETB boot reason/, 3 * S);
      assert.equal(line, `ETB boot reason ${RESET_POWERON}`);
    },
  },
  {
    name: 'uart: a line written to UART0 reaches the firmware',
    requires: [],
    level: 'required',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      bench.uartWrite('echo hello bench\n');
      assert.equal(await bench.waitForLine(/^ETB echo/, 100 * MS), 'ETB echo hello bench');
    },
  },
  {
    name: 'gpio: an input level reaches the firmware and its output follows',
    requires: ['direct_gpio'],
    level: 'required',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      // The probe prints the level it reads at boot; an undriven pin reads 0 or 1
      // depending on the chip (see the INPUT_PULLDOWN case). Start from the other one.
      await bench.run(10 * MS);
      const first = uartLines(bench.recording.records).filter((r) => r.line.startsWith('ETB in ')).at(-1);
      const start = first?.line === 'ETB in 0';
      for (const level of [start, !start, start]) {
        bench.setPin(4, level);
        await bench.waitForLine(new RegExp(`^ETB in ${level ? 1 : 0}$`), 50 * MS);
        await bench.run(2 * MS);
        assert.equal(bench.pinLevel(2), level, `GPIO2 should follow GPIO4 (${level})`);
      }
      const edges = bench.recording.of('pin').filter((r) => r.pin === 2 && r.by === 'firmware');
      assert.ok(edges.length >= 2, 'GPIO2 edges are recorded');
    },
  },
  {
    name: 'time: 1000 ms of firmware time is 1000 ms of emulated time',
    requires: ['host_clock'],
    level: 'required',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      await bench.run(6 * S);
      const ticks = uartLines(bench.recording.records).filter((r) => r.line.startsWith('ETB tick'));
      assert.ok(ticks.length >= 5, `expected 5+ ticks, got ${ticks.length}`);
      for (let i = 1; i < ticks.length; i++) {
        const gapMs = (ticks[i]!.at - ticks[i - 1]!.at) / MS;
        assert.ok(Math.abs(gapMs - 1000) <= 2 * bench.stepUs / MS,
          `tick ${i} came ${gapMs.toFixed(1)} ms after the previous one`);
      }
    },
  },
  {
    name: 'network: Wi-Fi join and a TCP exchange with a bench service',
    requires: ['flow_network'],
    level: 'required',
    services: () => [lineService({ name: 'echo', port: 7000, reply: (l) => (l === 'hello' ? 'world' : '?') })],
    async run(bench) {
      const gw = await joinWifi(bench);
      bench.uartWrite(`tcp ${gw} 7000\n`);
      assert.equal(await bench.waitForLine(/^ETB tcp /, 5 * S), 'ETB tcp reply world');
      const opens = bench.recording.of('tcp_open');
      assert.deepEqual(opens.map((o) => [o.port, o.accepted]), [[7000, true]]);
    },
  },
  {
    name: 'timers: select() with a timeout returns on time',
    requires: ['flow_network'],
    level: 'required',
    async run(bench) {
      await joinWifi(bench);
      bench.uartWrite('select 1500\n');
      const line = await bench.waitForLine(/^ETB select /, 3 * S);
      const match = line.match(/^ETB select returned 0 after (\d+) ms$/);
      assert.ok(match, line);
      assert.ok(Math.abs(Number(match[1]) - 1500) <= 20, line);
    },
  },
  {
    name: 'network: a UDP datagram and its reply',
    requires: ['flow_network'],
    level: 'required',
    services: () => [udpService({ name: 'pong', port: 9999, reply: () => new TextEncoder().encode('pong') })],
    async run(bench) {
      const gw = await joinWifi(bench);
      bench.uartWrite(`udp ${gw} 9999\n`);
      assert.equal(await bench.waitForLine(/^ETB udp /, 4 * S), `ETB udp reply pong from ${gw}:9999`);
    },
  },
  {
    name: 'network: a name resolved by the bench DNS leads to a service off the firmware\'s subnet',
    requires: ['flow_network'],
    level: 'required',
    services: () => [
      lineService({ name: 'echo', ip: '198.51.100.7', port: 7000, reply: (l) => (l === 'hello' ? 'world' : '?') }),
      dnsService({ hosts: { 'api.example.com': '198.51.100.7' } }),
    ],
    async run(bench) {
      await joinWifi(bench);
      bench.uartWrite('dns api.example.com\n');
      assert.match(await bench.waitForLine(/^ETB dns /, 5 * S), /^ETB dns api\.example\.com 198\.51\.100\.7 server /);
      bench.uartWrite('dns nowhere.example.com\n');
      assert.match(await bench.waitForLine(/^ETB dns nowhere/, 1 * S), /^ETB dns nowhere\.example\.com error /,
        '"no such name" ends the lookup at once');
      bench.uartWrite('tcp 198.51.100.7 7000\n');
      assert.equal(await bench.waitForLine(/^ETB tcp /, 5 * S), 'ETB tcp reply world');
    },
  },
  {
    name: 'network: SNTP through the bench DNS sets the firmware\'s clock',
    requires: ['flow_network'],
    level: 'required',
    services: () => [
      sntpService({ name: 'ntp', ip: '198.51.100.9', port: 123, clock: (now) => NTP_TIME_MS + Math.floor(now / 1000) }),
      dnsService({ hosts: { 'pool.ntp.org': '198.51.100.9' } }),
    ],
    async run(bench) {
      await joinWifi(bench);
      bench.uartWrite('time pool.ntp.org\n');
      const line = await bench.waitForLine(/^ETB time /, 22 * S);
      const match = line.match(/^ETB time (\d+) after \d+ ms$/);
      assert.ok(match, line);
      const expected = (NTP_TIME_MS + bench.now() / 1000) / 1000;
      assert.ok(Math.abs(Number(match[1]) - expected) <= 1, `${line}: expected about ${Math.floor(expected)}`);
    },
  },
  {
    name: 'restart: esp_restart() boots the firmware again',
    requires: [],
    level: 'required',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      bench.uartWrite('restart\n');
      await bench.waitForLine(/^ETB boot /, 3 * S);
      const restart = bench.recording.of('restart');
      assert.equal(restart[0]?.reason, 'software');
      assert.equal(restart.length, 1);
      // The clock goes on across the restart: the first tick comes 1 s after the boot, not at once.
      const boot = bench.recording.of('uart').find((r) => r.at >= restart[0]!.at && r.line.startsWith('ETB boot'))!;
      // A software restart goes through the ROM and the bootloader (about 0.7 s on esp-emu 1.7.0).
      assert.ok(boot.at - restart[0]!.at < 1.5 * S,
        `booted ${((boot.at - restart[0]!.at) / 1000).toFixed(0)} ms after the restart`);
      const tick = await bench.runUntil((r) => r.kind === 'uart' && r.line.startsWith('ETB tick'), 2 * S, 'tick');
      assert.ok(Math.abs(tick.at - boot.at - 1 * S) < 0.05 * S,
        `the first tick ${((tick.at - boot.at) / 1000).toFixed(0)} ms after boot`);
    },
  },
  {
    name: 'power: off holds the chip in reset, on boots it with a power-on reset',
    requires: ['power_control'],
    level: 'required',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      await bench.run(1.5 * S);
      bench.power(false);
      const offAt = bench.now();
      await bench.run(2 * S);
      assert.equal(uartLines(bench.recording.since(offAt)).length, 0, 'no output while off');
      bench.power(true);
      const onAt = bench.now();
      const boot = await bench.runUntil((r) => r.kind === 'uart' && r.line.startsWith('ETB boot'), 1 * S, 'boot');
      assert.equal(boot.kind === 'uart' && boot.line, `ETB boot reason ${RESET_POWERON}`);
      const restart = bench.recording.of('restart').at(-1)!;
      assert.equal(restart.reason, 'power_on');
      // The clock goes on across the restart: the boot comes as soon after it as after power-up.
      assert.ok(boot.at - onAt < 0.5 * S, `booted ${((boot.at - onAt) / 1000).toFixed(0)} ms after power on`);
      const tick = await bench.runUntil((r) => r.kind === 'uart' && r.line.startsWith('ETB tick'), 2 * S, 'tick');
      assert.ok(Math.abs(tick.at - boot.at - 1 * S) < 0.05 * S, 'the first tick 1 s after boot');
    },
  },
  {
    name: 'reset: the EN button boots the firmware again',
    requires: ['power_control'],
    level: 'required',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      await bench.run(1 * S);
      bench.reset();
      assert.equal(await bench.waitForLine(/^ETB boot /, 1 * S), `ETB boot reason ${RESET_POWERON}`);
    },
  },
  {
    name: 'fidelity: esp_restart() resets at once, and the firmware reads ESP_RST_SW',
    requires: [],
    level: 'fidelity',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      const sent = bench.now();
      bench.uartWrite('restart\n');
      const restart = await bench.runUntil((r) => r.kind === 'restart', 5 * S, 'restart');
      assert.ok(restart.at - sent < 50 * MS, `the reset came ${((restart.at - sent) / MS).toFixed(0)} ms after esp_restart()`);
      assert.equal(await bench.waitForLine(/^ETB boot /, 3 * S), `ETB boot reason ${RESET_SW}`);
    },
  },
  {
    name: 'fidelity: Wi-Fi joins again after esp_restart()',
    requires: ['flow_network'],
    level: 'fidelity',
    async run(bench) {
      await joinWifi(bench);
      bench.uartWrite('restart\n');
      await bench.runUntil((r) => r.kind === 'restart', 5 * S, 'restart');
      await joinWifi(bench);
    },
  },
  {
    name: 'parts: a potentiometer holds its voltage on an ADC pad',
    requires: ['virtual_parts'],
    level: 'required',
    async run(bench, chip) {
      const parts = bench.engine.parts!;
      const { adc } = partPins(chip);
      await parts.add('knob', 'potentiometer', { pins: { W: adc } });
      await parts.input('knob', 'set:position=25');
      await bench.waitForLine(/^ETB boot /, 3 * S);
      bench.uartWrite(`adc ${adc}\n`);
      const low = Number((await bench.waitForLine(/^ETB adc /, 1 * S)).split(' ')[2]);
      await parts.input('knob', 'set:position=75');
      bench.uartWrite(`adc ${adc}\n`);
      const high = Number((await bench.waitForLine(/^ETB adc /, 1 * S)).split(' ')[2]);
      const state = await parts.state('knob');
      assert.equal(state?.position, '75');
      const want = Number(state?.millivolts);
      assert.ok(Math.abs(high - want) < 150, `75 %: read ${high} mV, the part holds ${want} mV`);
      assert.ok(Math.abs(low - want / 3) < 150, `25 %: read ${low} mV, expected about ${Math.round(want / 3)} mV`);
    },
  },
  {
    name: 'parts: a DHT22 answers on one wire within its timing',
    requires: ['virtual_parts'],
    level: 'required',
    async run(bench, chip) {
      const parts = bench.engine.parts!;
      const { dht } = partPins(chip);
      await parts.add('dht', 'dht22', { pins: { DATA: dht } });
      await parts.input('dht', 'set:temperature=-4.5');
      await parts.input('dht', 'set:humidity=61.2');
      await bench.waitForLine(/^ETB boot /, 3 * S);
      bench.uartWrite(`dht ${dht}\n`);
      assert.equal(await bench.waitForLine(/^ETB dht /, 1 * S), 'ETB dht -4.5 61.2');
      assert.equal((await parts.state('dht'))?.reads, '1');
    },
  },
  {
    name: 'parts: an I2C sensor answers at its address',
    requires: ['virtual_parts'],
    level: 'required',
    async run(bench, chip) {
      const parts = bench.engine.parts!;
      const { sda, scl } = partPins(chip);
      await parts.add('air', 'sht31', { pins: { SDA: sda, SCL: scl } });
      await parts.input('air', 'set:temperature=31.5');
      await parts.input('air', 'set:humidity=62');
      await bench.waitForLine(/^ETB boot /, 3 * S);
      bench.uartWrite(`sht31 ${sda} ${scl}\n`);
      assert.equal(await bench.waitForLine(/^ETB sht31 /, 1 * S), 'ETB sht31 31.5 62.0');
    },
  },
  {
    name: 'fault: abort() is reported as a fault',
    requires: [],
    level: 'required',
    async run(bench) {
      await bench.waitForLine(/^ETB boot /, 3 * S);
      bench.uartWrite('panic\n');
      await bench.runUntil((r) => r.kind === 'fault', 1 * S, 'fault');
      assert.ok(bench.engine.faulted());
    },
  },
  {
    // As against a closed port on a chip, connect() itself fails. esp-emu's NAT
    // completes the handshake without waiting for the host, so this holds only
    // if the engine refuses at once (FlowNetwork.screen); a later refusal
    // reaches the firmware as a reset after connect() succeeded.
    name: 'fidelity: a connection with no service behind it is refused',
    requires: ['flow_network'],
    level: 'fidelity',
    async run(bench) {
      const gw = await joinWifi(bench);
      for (const target of [`${gw} 7001`, '10.9.9.9 7001']) {
        bench.uartWrite(`tcp ${target}\n`);
        assert.equal(await bench.waitForLine(/^ETB tcp /, 6 * S), 'ETB tcp error connect', `tcp ${target}`);
      }
    },
  },
  {
    name: 'fidelity: INPUT_PULLDOWN reads low on an undriven pin',
    requires: [],
    level: 'fidelity',
    async run(bench) {
      const line = await bench.waitForLine(/^ETB in /, 3 * S);
      assert.equal(line, 'ETB in 0');
    },
  },
  {
    name: 'fidelity: an undriven INPUT_PULLDOWN pin settles low',
    requires: [],
    level: 'fidelity',
    async run(bench) {
      await bench.waitForLine(/^ETB in 0$/, 3 * S);
    },
  },
];

export interface CaseResult {
  name: string;
  level: ConformanceCase['level'];
  outcome: 'pass' | 'fail' | 'skip';
  detail?: string;
  emulatedS?: number;
  wallS?: number;
}

export async function runSuite(plugin: EnginePlugin, firmware: FirmwareImage,
  onResult: (r: CaseResult) => void = () => {}): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const c of CASES) {
    const missing = c.requires.filter((cap) => !plugin.capabilities.includes(cap));
    let result: CaseResult;
    if (missing.length) {
      result = { name: c.name, level: c.level, outcome: 'skip', detail: `needs ${missing.join(', ')}` };
    } else {
      const bench = await Bench.start({ engine: plugin, firmware, wifi: WIFI, services: c.services?.() });
      const wall = performance.now();
      try {
        await c.run(bench, firmware.chip);
        result = { name: c.name, level: c.level, outcome: 'pass' };
      } catch (error) {
        result = { name: c.name, level: c.level, outcome: 'fail',
          detail: error instanceof Error ? error.message : String(error) };
      }
      result.emulatedS = bench.now() / S;
      result.wallS = (performance.now() - wall) / 1000;
      await bench.close();
    }
    results.push(result);
    onResult(result);
  }
  return results;
}
