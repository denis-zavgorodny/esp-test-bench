---
description: "esp-test-bench next to unit tests, Wokwi CI, Espressif's QEMU and a real board on a CI runner: what each one tests, where it runs, and when to pick it."
---

# How it compares

esp-test-bench tests the whole firmware image against the world around it:
buttons and LEDs, the serial port, and the servers it talks to. Other tools
cover other parts of the job, and most projects use more than one.

## Unit tests (`pio test`, Unity)

Unit tests check a function or a class, usually on your computer, in
milliseconds. They are the right tool for logic such as parsing, a state
machine or a scheduler.

They do not run the firmware as a whole. Wi-Fi, TLS, the server's answers,
timers and the LED all working together are out of their reach. That is the
part esp-test-bench covers. The two fit together: keep the logic in a library
under unit tests, and check the whole image on the bench.
[power-bot-sensor](https://github.com/denis-zavgorodny/power-bot-sensor)
does both in one CI job.

## Wokwi CI

[Wokwi](https://wokwi.com/) is a simulator with a browser editor and a large
catalogue of parts. [Wokwi CI](https://docs.wokwi.com/wokwi-ci/getting-started)
runs the same simulation in Wokwi's cloud: it needs an account and an API
token, and the free plans include a limited number of CI minutes, with paid
plans above. Tests are YAML automation scenarios (wait for a serial line,
write to the serial port, set a control, expect a pin level), which Wokwi
currently marks as alpha.

Pick Wokwi when you already draw the circuit there, or need a part that
esp-emu does not have.

With esp-test-bench:

- everything runs on your machine or CI runner, with no account and no
  minute quota;
- tests are Python, with pytest fixtures, parametrisation and parallel runs;
- the firmware's servers are part of the test: HTTPS under their real host
  names with a test CA, an MQTT broker and a time server, with failures such
  as a refused connection, a reset or a timeout;
- the bench owns the clock: emulated time runs faster than real time where
  the firmware is idle (power-bot-sensor checks its 15-minute watchdog in
  about three minutes), and every run sees the same timings.

## Espressif's QEMU

Espressif maintains a [fork of QEMU](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-guides/tools/qemu.html)
that runs ESP-IDF applications locally through `idf.py qemu`, with a GDB
server, eFuse and secure boot emulation, and a virtual framebuffer.

It is an emulator, not a test framework: the checks around it, over the
serial port or GDB, are yours to write. Pick it for low-level work such as
debugging under GDB or trying secure boot and flash encryption without
burning eFuses.

esp-test-bench runs on a different emulator,
[esp-emu](https://github.com/espressif/esp-emulator), and adds the test
side: the bench, the parts, the servers, the clock and the failure timeline.

## A real board on a CI runner

A board on a runner (hardware in the loop) is the only way to check the
hardware itself: the real radio, power, analog readings and timing. It costs
a board per runner and the upkeep of cables and flashing, and its runs are
slower and less repeatable.

esp-test-bench does not replace the last check on hardware. It moves most
behaviour tests off the board, so the board runs the few that need it.

## Where esp-test-bench stops

- Three chips: ESP32, ESP32-S3 and ESP32-C3.
- The emulator's gaps are the bench's gaps: see [Chips](chips.md).
- Wi-Fi cannot drop and come back yet.
- Parts are esp-emu's, or your own in its format: see
  [Parts and the serial port](parts.md).
