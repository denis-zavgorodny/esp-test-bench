---
description: "Example ESP32 firmware with end-to-end tests: LED blink, serial command line, HTTPS reports, retries with exponential backoff, a heartbeat watchdog, a schedule in local time from SNTP."
---

# Examples

Each example is a complete PlatformIO project with its tests, in
[`examples/`](https://github.com/denis-zavgorodny/esp-test-bench/tree/main/examples).
CI runs them all. To run one:

```sh
git clone https://github.com/denis-zavgorodny/esp-test-bench
cd esp-test-bench/examples/blink
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```

## blink

The smallest start: an LED that blinks 100 ms every second, and a button that
switches to a fast blink. No network.

=== "tests/test_blink.py"

    ```python
    --8<-- "examples/blink/tests/test_blink.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/blink/src/main.cpp"
    ```

## serial-cli

A command line on the serial port: `led on`, `led off`, `led blink <ms>`,
`status`. Half of the tests are about what the firmware must refuse.

=== "tests/test_commands.py"

    ```python
    --8<-- "examples/serial-cli/tests/test_commands.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/serial-cli/src/main.cpp"
    ```

## button-report

A press of the button is sent over HTTPS with its count; a failed report is
tried once more. Tests cover debouncing, the retry, a server the firmware must
not trust, a reset and a power cut.

=== "tests/test_button_report.py"

    ```python
    --8<-- "examples/button-report/tests/test_button_report.py"
    ```

=== "tests/conftest.py"

    ```python
    --8<-- "examples/button-report/tests/conftest.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/button-report/src/main.cpp"
    ```

## retry-backoff

Readings every 30 s over HTTPS, retried 2, 4 and 8 s after a failure, then
dropped. One test shows a detail that is easy to miss in review: a try that
times out lasts longer than the first backoff, so the first retry goes at
once.

=== "tests/test_retries.py"

    ```python
    --8<-- "examples/retry-backoff/tests/test_retries.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/retry-backoff/src/main.cpp"
    ```

## heartbeat-watchdog

A heartbeat every 10 s, and a restart when none has been delivered for 60 s.
A minute of firmware time passes in seconds.

=== "tests/test_watchdog.py"

    ```python
    --8<-- "examples/heartbeat-watchdog/tests/test_watchdog.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/heartbeat-watchdog/src/main.cpp"
    ```

## night-light

A lamp on from 20:00 to 06:00, Kyiv time, from the time it gets over SNTP.
The test sets the bench's time server to a minute before eight, in winter and
in summer, and checks what the lamp does when no time comes at all.

=== "tests/test_schedule.py"

    ```python
    --8<-- "examples/night-light/tests/test_schedule.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/night-light/src/main.cpp"
    ```

## weather-station

A DHT22, an SSD1306 OLED screen and a knob, all virtual parts, with the
Adafruit libraries people use for them. The tests set the air, turn the knob,
compare the screen with snapshots and check the alarm LED.

=== "tests/test_station.py"

    ```python
    --8<-- "examples/weather-station/tests/test_station.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/weather-station/src/main.cpp"
    ```

## dial

A KY-040 rotary encoder counted by the PCNT sets an SG90 servo's angle, and a
WS2812 strip shows it as a bar; pushing the knob sends the servo back to 0°.
With ESP32Encoder, ESP32Servo and Adafruit NeoPixel.

=== "tests/test_dial.py"

    ```python
    --8<-- "examples/dial/tests/test_dial.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/dial/src/main.cpp"
    ```

## mqtt-lamp

A lamp driven over MQTT: it follows commands on `home/lamp/set`, publishes
its state, announces itself with a retained `online` and leaves a will of
`offline`. The tests send it commands, retained and unknown ones, press its
button, drop its connection, silence the broker and refuse it, and check
how it comes back.

=== "tests/test_lamp.py"

    ```python
    --8<-- "examples/mqtt-lamp/tests/test_lamp.py"
    ```

=== "src/main.cpp"

    ```cpp
    --8<-- "examples/mqtt-lamp/src/main.cpp"
    ```
