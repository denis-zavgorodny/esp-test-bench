---
description: "Simulate buttons, digital inputs, LEDs, the serial port, reset and power for ESP32 firmware tests: click a button, check an LED blink pattern, type commands on UART."
---

# Parts and the serial port

Parts are wired to the board's GPIOs in the bench description; tests reach
each by its name.

```python
@bench
def device(b):
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("button", parts.Button(pin=4))
    b.part("led", parts.Led(pin=2))
    b.part("door", parts.DigitalSource(pin=5, level=1))
```

A part on a GPIO the chip does not have, or on one that wires its SPI flash,
is refused when the bench is described. Two parts cannot drive the same pin.

## Button

`parts.Button(pin, active_low=True)`: a push button to GND, read with the
internal pull-up (`INPUT_PULLUP`), so a press reads low. Use
`active_low=False` for a button to 3.3 V.

<!-- api: parts.Button -->

```python
with device.act() as when:
    when.button.click("200ms")
    when.run_for("3s")
```

Contact bounce is a sequence of presses and releases with short holds:

```python
--8<-- "examples/button-report/tests/test_button_report.py:bounce"
```

## Digital input

`parts.DigitalSource(pin, level=0)`: drives an input to a logic level, like a
sensor's output or a voltage divider. `level` is the level the board boots
with.

<!-- api: parts.DigitalSource -->

## LED, or any output

`parts.Led(pin)`: reads an output the firmware drives.

<!-- api: parts.Led -->

`pattern(over=...)` looks at the last `over` of the act and measures every
whole pulse and period in it:

<!-- api: parts.Pattern -->

```python
--8<-- "examples/blink/tests/test_blink.py:pattern"
```

A failure says what it measured: `the LED on GPIO2 in the last 2.000 s of the
act turns on every 300 ms, expected 250 ms ± 5% (measured: on for 100 ms,
100 ms; every 300 ms, 300 ms)`.

## Serial port

`serial` is built in: UART0 of the board, in every phase.

<!-- api: parts.Serial -->

```python
--8<-- "examples/serial-cli/tests/test_commands.py:status"
```

## Board: reset and power

`board` is built in. Power off holds the chip in reset while emulated time
goes on; power on boots the firmware with a power-on reset. Flash keeps its
contents, RAM does not.

<!-- api: parts.Board -->

```python
--8<-- "examples/heartbeat-watchdog/tests/test_watchdog.py:power"
```
