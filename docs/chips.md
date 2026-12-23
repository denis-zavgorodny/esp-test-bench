---
description: "Which chips esp-test-bench emulates (ESP32, ESP32-S3, ESP32-C3), their GPIOs, and the known gaps of the esp-emu engine on each."
---

# Chips

| Chip | `b.board(...)` | GPIOs | Flash pins (refused) |
| --- | --- | --- | --- |
| ESP32 | `"esp32"` | 0–39 | 6–11 |
| ESP32-S3 | `"esp32s3"` | 0–21, 26–48 | 26–32 |
| ESP32-C3 | `"esp32c3"` | 0–21 | 12–17 |

The chip in `b.board()` must match the firmware: the bench reads the
firmware's chip from PlatformIO's board, and a mismatch fails Arrange.
`esp-test-bench init` writes the right one.

## How well the engine models each chip

Every chip passes the engine's conformance suite: boot, UART, GPIO, timing,
Wi-Fi with TCP and UDP, `select()` timeouts, restart, power and reset, and
fault reports. The fidelity cases find these gaps in esp-emu 1.6.0:

| Gap | ESP32 | S3 | C3 |
| --- | :---: | :---: | :---: |
| A connection to an address with no service hangs instead of being refused | ✗ | ✗ | ✗ |
| `INPUT_PULLDOWN` reads high on an undriven pin | ✗ | | |
| `esp_restart()` resets only after 1 s, as a watchdog reset (`ESP_RST_WDT`) | | ✗ | |
| After `esp_restart()`, the firmware crashes when it starts Wi-Fi again | | ✗ | ✗ |

A reset (`when.board.reset()`) or a power cycle brings Wi-Fi up again on every
chip.

Run the suite yourself:

```sh
npm install @esp-test-bench/conformance @esp-test-bench/engine-esp-emu-wasm
npx esp-test-bench-conformance esp-emu-wasm esp32s3
```

## Other limits

- **No Wi-Fi drop.** esp-emu cannot take the access point away and bring it
  back yet, so a reconnection test has to wait.
- **No SNTP yet.** The bench's DNS answers only the names of its own servers.
- **No I2C, SPI, 1-Wire or analog parts yet.** esp-emu has a co-simulation
  bus that they will use.
- **One board per bench.**
