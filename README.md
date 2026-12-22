# esp-test-bench

End-to-end tests for ESP32 firmware on a virtual bench: the firmware image you
would flash runs in an emulator, wired to virtual inputs, outputs and network
services, and tests drive it in Arrange / Act / Assert.

> **Unofficial.** Not affiliated with or endorsed by Espressif Systems.
> Status: engine spike. APIs will change.

```python
@bench
def device(b):
    b.board("esp32", firmware=platformio(env="bench"))
    b.part("button", parts.Button(pin=4))
    b.service("api", services.Https("10.0.2.1"))


def test_a_press_is_reported_with_its_count(device):
    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.button.click("200ms")
        when.run_for("3s")

    with device.assert_() as then:
        then.api.received("POST", "/presses", json={"count": 1}, within="3s")
```

Arrange configures and boots, Act applies stimuli and moves emulated time,
Assert only checks what was recorded. The phases come in that order, once
each (`@multi_act(reason=...)` allows more Acts), and a phase object offers
only its own actions: anything else raises `PhaseError`.

## Layout

| Path | What |
| --- | --- |
| `packages/engine-api` | The engine contract: neutral types and capabilities. The core and tests depend on this only. |
| `packages/engine-esp-emu-wasm` | Engine plugin: Espressif's esp-emu, WebAssembly build, in-process. Downloads a pinned, checksummed release. |
| `packages/core` | Step loop, recording, in-process services (TCP, UDP, HTTP, HTTPS), and the JSON-RPC host for other languages. |
| `packages/conformance` | Engine conformance suite and its reference firmware (`firmware/etb-probe`). |
| `python` | pytest plugin: `bench` fixture, the Arrange / Act / Assert gate. |
| `examples/button-report` | Example firmware (a button, an LED, HTTPS reports) and its end-to-end tests. |

## Install

Not published yet. Once it is:

```sh
pip install esp-test-bench     # the pytest plugin, with the bench host and the default engine inside
```

The Python package needs Node.js 22.18 or newer on `PATH` (or in
`ESP_TEST_BENCH_NODE`) and PlatformIO to build firmware. The engine itself,
esp-emu, is downloaded on first use and checked against a pinned SHA-256.

From TypeScript, or to write an engine: `npm install @esp-test-bench/core
@esp-test-bench/engine-esp-emu-wasm`. Another engine installed with npm in the
project is found by name, next to the core first, then in the current
directory's `node_modules`.

## Requirements (development)

- Node.js 22.18 or newer (runs the TypeScript sources directly)
- Python 3.10+ and pytest, for the Python layer
- PlatformIO, to build the reference firmware

## Run

```sh
npm install
npm run typecheck
npm test                      # unit tests
npm run conformance           # engine conformance suite, esp-emu-wasm

cd python && python3 -m venv .venv && .venv/bin/pip install -e .
.venv/bin/pytest

cd ../examples/button-report && ../../python/.venv/bin/pytest tests
```

## Build the packages

```sh
node scripts/build-packages.ts    # build/npm/*.tgz and build/python/*.whl
```

Node.js does not run TypeScript from `node_modules`, so the npm packages carry
JavaScript compiled from the sources, with declarations. The wheel carries the
core and the default engine as a small npm project (`esp_test_bench/_node`).
All packages share one version; the script refuses to build otherwise. CI
installs both in a clean place, outside the repository, and runs the example
and the conformance suite from them on Linux and Windows for every push and
pull request, and on macOS too when CI is run by hand (`gh workflow run
ci.yml`); run it so before a release.

## Running tests in parallel

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto
```

Each pytest-xdist worker runs its own bench host, and each test its own
emulator, with no host ports, so the benches run side by side on every OS
and record the same timelines as one at a time. The workers of one run share
a firmware build: the first builds it, the others wait for it and take the
image. The project's test CA is created once, under a lock, so every worker
serves certificates the firmware trusts.

## Testing your firmware

The bench builds a PlatformIO environment itself and merges its flash image:
`platformio(project, env="bench")`. Before it builds, it writes
`.esp-test-bench/include/esp_test_bench.h` into the project: the bench's Wi-Fi
network (`ETB_WIFI_SSID`, `ETB_WIFI_PASSWORD`) and the project's test CA
(`ETB_CA_PEM`), which signs the certificates of `services.Https`. The test
environment puts that directory on its include path, as
`examples/button-report/platformio.ini` does. Keep `.esp-test-bench/` out of
version control: it holds test-only keys.

A ready image works too: `image("merged.bin", elf="app.elf")`.

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.
