---
description: "Test ESP32 firmware without the board: the real flash image runs in an emulator with virtual buttons, LEDs and HTTPS servers, driven by pytest. ESP32, S3 and C3, PlatformIO, CI."
---

# esp-test-bench

**End-to-end tests for ESP32 firmware, without the board.**

The image you would flash runs in an emulator, wired to virtual buttons, LEDs,
a serial port and the HTTPS servers it talks to. Tests in pytest press the
buttons, break the server and move time, then check what the firmware did.

```sh
pip install "esp-test-bench[parallel]"
esp-test-bench init --ci
pytest -n auto tests
```

[Get started](getting-started.md){ .md-button .md-button--primary }
[See the examples](examples.md){ .md-button }

![A terminal: a pytest test of a blinking LED passes; the firmware is changed to blink every 900 ms, and the test fails with the measured periods and a timeline of the LED](assets/demo.svg)

## What it is for

The bugs unit tests can't reach and manual tests rarely catch:

- **Timing.** A retry 2, 4 and 8 s after a failure; a heartbeat every 10 s; a
  watchdog that restarts the board after a minute; an LED that blinks 100 ms
  every second; a lamp that comes on at 20:00 local time, summer time
  included, without waiting for the evening.
- **Failure paths.** A server that answers 500, resets the connection or never
  answers; a certificate the firmware must refuse.
- **The whole firmware.** The same image you flash, with its real Wi-Fi, TLS
  and RTOS, not a host build with mocks.

A minute of firmware time takes seconds, and every run is the same: the bench
owns the clock, so nothing depends on how fast the machine is. Tests run in CI
on Linux, macOS and Windows, side by side with `pytest -n auto`.

## A test

```python
--8<-- "examples/retry-backoff/tests/test_retries.py:retried"
```

**Arrange** sets up the bench and boots the board, **Act** applies stimuli and
moves emulated time, **Assert** only checks what was recorded.

## When it fails

A failure says what it measured, and shows everything that happened on one
timeline. Here the backoff was broken to 2 s, 2 s, 2 s:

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

## What it runs

The ESP32, ESP32-S3 and ESP32-C3, on [Espressif's
esp-emu](https://github.com/espressif/esp-emulator) in WebAssembly. Firmware
built with PlatformIO (Arduino-ESP32 is what the examples use), or any merged
flash image.

!!! note "Status: beta"
    The API of the tests is settled, and real projects run on it; what is
    kept stable, and how a change is announced, is in
    [Compatibility](compatibility.md). It is unofficial and not affiliated
    with or endorsed by Espressif Systems. See [Chips](chips.md) for what the
    engine cannot do yet.
