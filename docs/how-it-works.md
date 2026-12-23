---
description: "How esp-test-bench runs ESP32 firmware in Espressif's esp-emu (WebAssembly) under a clock the bench owns, with in-process network services and a conformance suite."
---

# How it works

```
pytest ── esp_test_bench (Python) ── JSON-RPC over stdio ── bench host (Node.js)
                                                              ├── step loop and recording
                                                              ├── services: HTTP(S), TCP, UDP
                                                              └── engine: esp-emu (WebAssembly)
```

**The test runs in pytest.** The plugin checks each test's Arrange / Act /
Assert shape, starts a bench host for the test, and turns its calls into
requests.

**The bench host owns the clock.** It runs the emulator in steps of 1 ms of
emulated time. Between steps it answers the firmware's network traffic with
in-process services, drives the pins the test asked for, and records every pin
change, serial line, request and restart on one timeline. Nothing waits on
wall-clock time, so a run is the same however fast the machine is, and a
minute of firmware time usually takes seconds.

**The engine is a plugin.** The default is Espressif's
[esp-emu](https://github.com/espressif/esp-emulator), WebAssembly build: it
runs the real flash image with its bootloader, Wi-Fi stack and RTOS, and hands
every TCP connection and UDP datagram to the host. The host loads engines
through a small interface (`@esp-test-bench/engine-api`) and asks each for
capabilities: a host clock, direct GPIO, flow network, power control.

**Conformance.** An engine counts as supported for a chip when it passes the
conformance suite on a reference firmware: boot, UART, GPIO, timing, Wi-Fi
with TCP and UDP, timers, restart, power, reset and faults. Fidelity cases
measure how closely it models the chip; one that fails is a known gap, listed
in [Chips](chips.md).

**The firmware build.** For `platformio(project, env="bench")`, the bench
writes `esp_test_bench.h` (its Wi-Fi network, the project's test CA), runs
`pio run`, and merges the bootloader, partition table and app into one flash
image at the offsets PlatformIO reports. The image is built once per test run
and shared by all workers.

## Packages

| Package | What |
| --- | --- |
| [`esp-test-bench`](https://pypi.org/project/esp-test-bench/) (PyPI) | The pytest plugin and `esp-test-bench init`; carries the bench host and the default engine |
| [`@esp-test-bench/core`](https://www.npmjs.com/package/@esp-test-bench/core) | Step loop, recording, services, the JSON-RPC host |
| [`@esp-test-bench/engine-api`](https://www.npmjs.com/package/@esp-test-bench/engine-api) | The engine contract |
| [`@esp-test-bench/engine-esp-emu-wasm`](https://www.npmjs.com/package/@esp-test-bench/engine-esp-emu-wasm) | The esp-emu engine |
| [`@esp-test-bench/conformance`](https://www.npmjs.com/package/@esp-test-bench/conformance) | The conformance suite and its reference firmware |

All share one version.
