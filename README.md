# esp-test-bench

[![CI](https://github.com/denis-zavgorodny/esp-test-bench/actions/workflows/ci.yml/badge.svg)](https://github.com/denis-zavgorodny/esp-test-bench/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/esp-test-bench)](https://pypi.org/project/esp-test-bench/)
[![npm](https://img.shields.io/npm/v/@esp-test-bench/core)](https://www.npmjs.com/package/@esp-test-bench/core)
[![Licence](https://img.shields.io/badge/licence-Apache--2.0-blue)](LICENSE)

**End-to-end tests for ESP32 firmware, without the board.** The image you
would flash runs in an emulator, wired to virtual buttons, LEDs, a serial
port and the HTTPS servers it talks to. Tests in pytest press the buttons,
break the server and move time, then check what the firmware did.

Use it to test what unit tests can't reach and manual tests rarely do:
retry and backoff timing, a watchdog that restarts the board, LED patterns,
a server whose certificate the firmware must refuse. A minute of firmware
time takes seconds, the same way every run, in CI on Linux, macOS and Windows.

<img src="docs/assets/demo.svg" width="800" alt="A terminal: a pytest test of a blinking LED passes; the firmware is changed to blink every 900 ms, and the test fails with the measured periods and a timeline of the LED">

```python
def test_a_failed_reading_is_retried_after_2_4_and_8_seconds(station):
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=500, times=3)
        given.api.respond("POST", "/readings", status=201)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.run_until(when.serial.line("seq=1 delivered"), timeout="25s")

    with station.assert_() as then:
        then.api.gaps("/readings", first=4).approx(["2s", "4s", "8s"], tolerance="500ms")
```

When a test fails, it says what it measured and shows everything that
happened on one timeline. Here the backoff was broken to 2 s, 2 s, 2 s:

```
E   AssertionError: gap 2 between requests to /readings is 2.010 s, expected 4.000 s ± 500ms
    (all gaps: 1.999 s, 2.010 s, 1.999 s)
--------------------------- esp-test-bench timeline ----------------------------
times relative to the start of the act (0.793 s emulated)
    -0.793 s  --------- arrange ---------
    +0.000 s  serial    Wi-Fi connected
    +0.000 s  --------- act ---------
    +0.961 s  api       POST /readings {"seq":1,"uptime":0}
    +0.972 s  serial    seq=1 -> 500
    +2.960 s  api       POST /readings {"seq":1,"uptime":2}
    +2.970 s  serial    seq=1 -> 500
    +4.970 s  api       POST /readings {"seq":1,"uptime":4}
    +4.980 s  serial    seq=1 -> 500
    +6.969 s  api       POST /readings {"seq":1,"uptime":6}
    +6.980 s  serial    seq=1 -> 201
    +6.981 s  serial    seq=1 delivered
    +6.981 s  --------- assert ---------
```

**Documentation: https://esp-test-bench.dev/**

> **Unofficial.** Not affiliated with or endorsed by Espressif Systems.
> **Status: beta.** The API of the tests is settled, and real projects run on
> it; a change is announced in the changelog first
> ([compatibility](https://esp-test-bench.dev/compatibility/)). See
> [Limitations](#limitations).

## Examples

Each one is a complete PlatformIO project with its tests; CI runs them all.

| Example | What its tests show |
| --- | --- |
| [`blink`](examples/blink) | The smallest start: an LED's blink pattern, and a button that changes it. No network. |
| [`serial-cli`](examples/serial-cli) | Commands typed on the serial port, the answers, and what is refused. |
| [`button-report`](examples/button-report) | A button press sent over HTTPS with its count; a retry; a server the firmware must not trust; a reset and a power cut. |
| [`retry-backoff`](examples/retry-backoff) | Readings every 30 s, retried after 2, 4 and 8 s, then dropped; a server that never answers. |
| [`heartbeat-watchdog`](examples/heartbeat-watchdog) | A heartbeat every 10 s, a self-restart after 60 s without one, and the boot reason after a restart or a power cut. |
| [`night-light`](examples/night-light) | A lamp on a schedule in Kyiv time from SNTP: switched at 20:00 in winter and summer, and kept off while the time is unknown. |
| [`weather-station`](examples/weather-station) | A DHT22, an OLED screen and a knob as virtual parts: the screen against snapshots, a change in the air, an alarm the knob sets. |
| [`dial`](examples/dial) | A rotary encoder sets a servo's angle and an LED strip shows it, all virtual parts; the test caught a 3° error from the servo library's timer. |
| [`mqtt-lamp`](examples/mqtt-lamp) | A lamp driven over MQTT with TLS: commands, retained state, a will, a dropped connection, a silent broker and reconnects that back off. |

## Quick start

You need Python 3.10+, [Node.js](https://nodejs.org) 22.18 or newer, and
[PlatformIO](https://platformio.org). The engine, Espressif's
[esp-emu](https://github.com/espressif/esp-emulator), is downloaded on first
use and checked against a pinned SHA-256.

In your PlatformIO project:

```sh
pip install "esp-test-bench[parallel]"
esp-test-bench init --ci
pytest -n auto tests
```

**1. `init` sets the project up.** It adds a test build, `[env:bench]`,
that extends your ESP32 environment; puts `.esp-test-bench/` in
`.gitignore` (it holds test-only keys); writes `tests/conftest.py` with the
bench and a first test, `tests/test_boot.py`: the firmware boots and keeps
running; and with `--ci`, a GitHub Actions workflow. It never overwrites a
file, and `--dry-run` shows what it would change.

**2. Give the firmware the bench's network.** Before it builds `[env:bench]`,
the bench writes `.esp-test-bench/include/esp_test_bench.h` with its Wi-Fi
network and a test CA that signs the certificates of its servers. Take them
from there in the test build:

```cpp
#ifdef BENCH_BUILD
#include <esp_test_bench.h>
#define WIFI_SSID ETB_WIFI_SSID
#define WIFI_PASSWORD ETB_WIFI_PASSWORD
static const char *const ROOT_CA = ETB_CA_PEM;
#else
#include "secrets.h"
#endif
```

and keep its production URL: the bench's DNS sends `api.example.com` to the
bench's server. If the URL lives in `secrets.h`, repeat it in `[env:bench]`:

```ini
build_flags =
    ${env:esp32dev.build_flags}
    -D BENCH_BUILD
    -I .esp-test-bench/include
    -D REPORT_URL=\"https://api.example.com/readings\"
```

**3. Describe the bench** in `tests/conftest.py`: the board, what is wired
to it, and the servers on its network.

```python
from pathlib import Path

from esp_test_bench import bench, parts, platformio, services

PROJECT = Path(__file__).resolve().parents[1]


@bench
def device(b):
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("button", parts.Button(pin=4))
    b.part("led", parts.Led(pin=2))
    b.service("api", services.Https("api.example.com", ca=b.test_ca))
```

**4. Write a test** in `tests/test_*.py`, and run `pytest -n auto tests`.

```python
def test_a_press_is_reported_with_its_count(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.button.click("200ms")
        when.run_for("3s")

    with device.assert_() as then:
        then.api.received("POST", "/presses", json={"count": 1}, within="3s")
        then.led.is_on()
```

**Arrange** sets up the bench and boots the board, **Act** applies stimuli
and moves emulated time, **Assert** only checks what was recorded. The
phases come in that order, once each, and each offers only its own actions:
`then.run_for(...)` or `given.button.click()` is an error. That keeps tests
readable and their failures honest: a check never moves time, so it sees
exactly what the act produced.

## What a test can do

| | Arrange (`given`) | Act (`when`) | Assert (`then`) |
| --- | --- | --- | --- |
| **time** | `boot(until=..., timeout=)` | `run_for("3s")`, `run_until(condition, timeout=)` | |
| **serial** | `serial.line(text)`, `serial.line_matching(re)` (conditions) | `serial.write(text)` | `serial.contains(text)`, `line_matching(re)`, `never(text)` |
| **button** | | `button.click("200ms")`, `press()`, `release()` | `button.presses()` |
| **digital input** | `sensor.set(level)` | `sensor.set(level)` | `sensor.changes()` |
| **LED, any output** | | | `led.is_on()`, `is_off()`, `edges()`, `pattern(over="4s").is_blink(on=, period=, tolerance=)` |
| **sensor, knob** (virtual parts) | `air.set(temperature=, humidity=)`, `knob.set(75)` | the same | `air.was_read(at_least=)`, `reads()`, `knob.millivolts()` |
| **servo, LED strip, encoder** | | `knob.turn(3)`, `press()`, `release()`, `click()` | `servo.is_at(90, tolerance=)`, `angle()`, `is_driven()`, `strip.shows([...])`, `pixels()`, `knob.position()` |
| **screen** (SSD1306) | | | `screen.is_on()`, `matches("snapshots/x.png", tolerance=)`, `lit()`, `picture()` |
| **any esp-emu part** | `part.input("set:temperature=30")` | `part.input("warmer")` | `part.state()` |
| **HTTPS server** | `api.respond(method, path, status=, json=, times=)`, `api.received(...)` (condition) | `api.fail(500 \| "reset" \| "timeout")`, `recover()` | `api.received(method, path, json=, headers=, within=)`, `never(...)`, `requests(...)`, `gaps(path).approx([...])`, `tls_refused()` |
| **time server** | `ntp.time("2026-01-15T19:59:30+02:00")`, `ntp.queried()` (condition) | `ntp.time(...)`, `ntp.fail("timeout")`, `recover()` | `ntp.queried(within=)`, `never()`, `queries()` |
| **MQTT broker** | `broker.retained(topic, payload)`; `broker.connected()`, `subscribed(filter)`, `published(topic)` (conditions) | `broker.publish(topic, payload, qos=, retain=)`, `drop()`, `fail("down" \| "timeout" \| 1-5)`, `recover()` | `broker.published(topic, payload, json=, qos=, retain=, within=)`, `never(...)`, `publishes()`, `subscribed(filter)`, `connected(client_id=, will=)`, `will_published(...)`, `disconnected(reason=)`, `gaps(topic)` |
| **board** | | `board.reset()`, `power_off()`, `power_on()`, `power_cycle(off="5s")` | `board.restarted(reason=, within=)`, `never_restarted()`, `restarts()` |

On the bench: `b.board("esp32" | "esp32s3" | "esp32c3", firmware=platformio(...) | image("merged.bin", elf=...))`,
`b.part(name, parts.Button | parts.Led | parts.DigitalSource)`,
`b.part(name, parts.Dht22(pin) | parts.Sht31(sda=, scl=) | parts.Potentiometer(pin) | parts.Ssd1306(sda=, scl=) | parts.Servo(pin) | parts.Ws2812(pin) | parts.Encoder(clk=, dt=, sw=) | parts.Wasm("tmp123" | "my_part.wasm", pins={...}))`,
`b.service(name, services.Https("api.example.com" | ip, ca=b.test_ca | b.foreign_ca))`,
`b.service(name, services.Ntp("pool.ntp.org"))`,
`b.service(name, services.Mqtt("mqtt.example.com", ca=b.test_ca, username=, password=))`,
`b.wifi(ssid, password)`. A test that needs more than one Act says why:
`@multi_act(reason="...")`.

A failed test leaves its timeline and recording in
`.esp-test-bench/reports/`, and a JUnit property points to them.

## Running in CI

```yaml
- uses: actions/setup-node@v7
  with: { node-version: "22" }
- uses: actions/setup-python@v7
  with: { python-version: "3.12" }
- run: pip install platformio "esp-test-bench[parallel]"
- run: pytest -n auto tests
```

Each pytest-xdist worker runs its own bench, with no host ports, so tests run
side by side on every OS. The workers share one firmware build and one test
CA.

## How it compares

- **Unit tests** (`pio test`, Unity) check functions on your computer;
  esp-test-bench checks the whole image with Wi-Fi, TLS, servers and timers.
  Use both.
- **Wokwi CI** runs its simulator in Wokwi's cloud, with an account and a
  minute quota, and tests written as YAML scenarios. esp-test-bench runs
  locally and in any CI, tests are pytest, and the servers are part of the
  test.
- **Espressif's QEMU** is an emulator for debugging and security features;
  the test side is yours to write.
- **A board on a CI runner** checks the hardware itself. Keep a few tests
  there and move the rest to the bench.

More in [How it compares](https://esp-test-bench.dev/comparison/).

## Limitations

- **Chips: ESP32, ESP32-S3 and ESP32-C3** (`b.board("esp32" | "esp32s3" |
  "esp32c3", ...)`). Each passes the engine conformance suite; the gaps it
  finds are below.
- **Tested with Arduino-ESP32** on PlatformIO. A ready image from ESP-IDF
  should work through `image(...)`, but no example covers it yet.
- **No Wi-Fi drop.** esp-emu 1.7.0 cannot take the access point away and
  bring it back ([`spike/wifi-drop.ts`](spike/wifi-drop.ts)).
- **Virtual parts are esp-emu's.** Sensors, screens and other devices on
  I2C, SPI, an analog pad or one wire are the parts esp-emu ships, or parts
  of your own in its format (`parts.Wasm`); the Python API has wrappers for
  the DHT22, SHT31, SSD1306, potentiometer, servo, WS2812 strip and rotary
  encoder.
- Known engine gaps (esp-emu 1.7.0), reported by the conformance suite:

  | Gap | ESP32 | S3 | C3 |
  | --- | :---: | :---: | :---: |
  | `INPUT_PULLDOWN` on an undriven RTC pin (0, 2, 4, 12–15, 25–27, 32, 33) reads high right after `pinMode()`, and low from the next millisecond | ✗ | | |

## How it works

The test runs in pytest. A small Node.js host, which ships inside the Python
package, runs the emulator in WebAssembly and owns its clock: it advances
emulated time in 1 ms steps and, between steps, answers the firmware's
network traffic with in-process services and records every pin change,
serial line and request on one timeline. Nothing waits on wall-clock time,
so a run is the same however fast the machine is.

The engine is a plugin behind a small interface (`packages/engine-api`). An
engine counts as supported once it passes the conformance suite
(`npm run conformance`); a fidelity case that fails is reported as a known
gap.

| Path | What |
| --- | --- |
| `python` | The pytest plugin: the `bench` fixture and the Arrange / Act / Assert gate. |
| `packages/core` | Step loop, recording, in-process services (TCP, UDP, HTTP, HTTPS, DNS, SNTP, MQTT), and the JSON-RPC host. |
| `packages/engine-api` | The engine contract: neutral types and capabilities. |
| `packages/engine-esp-emu-wasm` | Engine plugin: esp-emu's WebAssembly build. |
| `packages/conformance` | Engine conformance suite and its reference firmware. |
| `examples/*` | Example firmware and its end-to-end tests. |

From TypeScript, or to write an engine: `npm install @esp-test-bench/core
@esp-test-bench/engine-esp-emu-wasm`.

## Development

```sh
npm install
npm run typecheck
npm test                      # unit tests
npm run conformance           # engine conformance suite, esp-emu-wasm

cd python && python3 -m venv .venv && .venv/bin/pip install -e ".[parallel]"
.venv/bin/pytest tests

cd ../examples/blink && ../../python/.venv/bin/pytest -n auto tests
```

`node scripts/build-packages.ts` builds `build/npm/*.tgz` and
`build/python/*.whl`. The npm packages carry JavaScript compiled from the
sources; the wheel carries the core and the default engine as a small npm
project. All packages share one version. CI installs both outside the
repository and runs the examples and the conformance suite from them on
Linux and Windows for every push and pull request, and on macOS too when CI
is run by hand (`gh workflow run ci.yml`); run it so before a release.

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.
