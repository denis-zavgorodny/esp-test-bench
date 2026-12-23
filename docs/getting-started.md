---
description: "Set a PlatformIO ESP32 project up for end-to-end tests in minutes: pip install esp-test-bench, esp-test-bench init, and a first pytest test that runs the firmware in an emulator."
---

# Getting started

From a PlatformIO project to a first test that passes, in about ten minutes.

## What you need

- Python 3.10 or newer
- [Node.js](https://nodejs.org) 22.18 or newer: the bench host runs in it (it
  ships inside the Python package)
- [PlatformIO](https://platformio.org), to build the firmware
- A PlatformIO project for an ESP32, ESP32-S3 or ESP32-C3

The engine, Espressif's esp-emu, is downloaded on first use and checked
against a pinned SHA-256.

## 1. Install

```sh
pip install "esp-test-bench[parallel]"
```

`[parallel]` adds [pytest-xdist](https://pytest-xdist.readthedocs.io), so
`pytest -n auto` runs one bench per CPU core. Without it, tests run one at a
time.

## 2. Set the project up

In the project's directory:

```sh
esp-test-bench init --ci
```

```
Done:

  updated  platformio.ini  [env:bench] extends [env:esp32dev]
  created  .gitignore  .esp-test-bench/ (test-only keys)
  created  tests/conftest.py  the bench: the esp32 and what is wired to it
  created  tests/test_boot.py  a first test: it boots and keeps running
  created  .github/workflows/esp-test-bench.yml  GitHub Actions: the tests on every push and pull request
```

`init` never overwrites a file; run it again and it changes nothing. With
`--dry-run` it only shows what it would change. Options: `--env` picks the
environment the test build extends, `--tests` the directory for the tests,
`--project` the project.

It adds a test build of the firmware, `[env:bench]`, which extends your
environment and keeps its build flags:

```ini
[env:bench]
extends = env:esp32dev
build_flags =
    ${env:esp32dev.build_flags}
    -D BENCH_BUILD
    -I .esp-test-bench/include
```

## 3. Run the first test

```sh
pytest -n auto tests
```

The first run builds the firmware and downloads the engine; later runs reuse
both. `tests/test_boot.py` checks that the firmware boots and runs for 10 s
without restarting:

```python
def test_the_firmware_boots_and_keeps_running(device):
    with device.arrange() as given:
        given.boot()

    with device.act() as when:
        when.run_for("10s")

    with device.assert_() as then:
        then.board.never_restarted()
```

It already catches a boot loop (the board restarts) and a crash (the test
fails with `FirmwareFault` and the firmware's backtrace).

## 4. Give the firmware the bench's network

The bench has its own Wi-Fi network and servers. Before it builds
`[env:bench]`, it writes `.esp-test-bench/include/esp_test_bench.h` with:

| Macro | What |
| --- | --- |
| `ETB_WIFI_SSID`, `ETB_WIFI_PASSWORD` | The bench's access point |
| `ETB_CA_PEM` | The project's test CA, which signs the certificates of the bench's HTTPS servers |

Take them from there in the test build, and keep your real ones for the board:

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

The bench's DNS finds its servers by the names the firmware already uses
(see [Host names and DNS](network.md#host-names-and-dns)), so the test build
keeps the production URL. If yours lives in `secrets.h`, give the test build
the same one:

```ini
[env:bench]
build_flags =
    ${env:esp32dev.build_flags}
    -D BENCH_BUILD
    -I .esp-test-bench/include
    -D REPORT_URL=\"https://api.example.com/readings\"
```

`.esp-test-bench/` holds test-only keys: `init` put it in `.gitignore`.

## 5. Describe the bench

`tests/conftest.py` says what the tests see: the board, what is wired to it,
and the servers on its network.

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

Each test that takes `device` gets a fresh board with this wiring.

## 6. Write a test

```python
--8<-- "examples/button-report/tests/test_button_report.py:press"
```

Run it with `pytest -n auto tests`. Next: [Writing tests](writing-tests.md)
explains the three phases, and the [examples](examples.md) show tests for
timing, retries, watchdogs and TLS.
