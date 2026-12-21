# esp-test-bench

End-to-end tests for ESP32 firmware on a virtual bench: the firmware image you
would flash runs in an emulator, wired to virtual inputs, outputs and network
services, and tests drive it in Arrange / Act / Assert.

> **Unofficial.** Not affiliated with or endorsed by Espressif Systems.
> Status: engine spike. APIs will change.

```python
def test_power_cut_is_reported_after_the_debounce(sensor):
    with sensor.arrange():
        sensor.set_pin(MAINS_PIN, True)
        sensor.run_until(http_request(path="/sensor", body_json={"mains": True}), seconds=30)

    with sensor.act():
        cut_at = sensor.now()
        sensor.set_pin(MAINS_PIN, False)

    with sensor.assert_():
        report = sensor.run_until(http_request(path="/sensor", body_json={"mains": False}), seconds=5)
        assert 2.0 < report["at"] / 1e6 - cut_at < 3.0
```

## Layout

| Path | What |
| --- | --- |
| `packages/engine-api` | The engine contract: neutral types and capabilities. The core and tests depend on this only. |
| `packages/engine-esp-emu-wasm` | Engine plugin: Espressif's esp-emu, WebAssembly build, in-process. Downloads a pinned, checksummed release. |
| `packages/core` | Step loop, recording, in-process services (TCP, UDP, HTTP, HTTPS), and the JSON-RPC host for other languages. |
| `packages/conformance` | Engine conformance suite and its reference firmware (`firmware/etb-probe`). |
| `python` | pytest plugin: `bench` fixture, the Arrange / Act / Assert gate. |

## Requirements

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
```

## Licence

Apache-2.0. See `LICENSE` and `NOTICE`.
