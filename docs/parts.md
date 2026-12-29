---
description: "Simulate buttons, digital inputs, LEDs, sensors, screens, the serial port, reset and power for ESP32 firmware tests: click a button, check an LED blink pattern, set a DHT22's temperature, compare an OLED screen with a snapshot, type commands on UART."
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

## Sensors, screens and other devices

Devices on a bus or with a protocol of their own (an analog pad, I2C, SPI,
one wire, a serial line, PWM) are **virtual parts**: models of the device
that the engine runs next to the chip, so the firmware talks to them with
its usual driver and library. esp-emu ships a set of them, and you can write
your own.

```python
--8<-- "examples/weather-station/tests/conftest.py:bench"
```

A part answers inside its protocol's timing (a DHT22 replies 30 µs after the
start pulse, an I2C device within the transaction), so the bench serves the
parts every 20 µs of emulated time while any is on the board. Parts on one
bus share its pins.

Arrange gives a part what it measures before the board boots, Act changes it,
and Assert reads what the part shows when the act ended:

```python
--8<-- "examples/weather-station/tests/test_station.py:change"
```

### A screen and its snapshot

`then.screen.matches("snapshots/frost.png")` compares the screen pixel by
pixel with a PNG next to the test (a path from the test's folder). When the
file is missing, the check writes it from the screen and fails once: look at
the picture, then commit it with the test. When the screen differs, the check
fails, says how many pixels differ, and writes what the screen showed as
`frost.actual.png` beside it. `pytest --etb-update-snapshots` writes every
snapshot anew after a change you meant.

```python
--8<-- "examples/weather-station/tests/test_station.py:screen"
```

`then.screen.picture()` gives the picture for checks of your own:
`.lit(x, y)`, `.count()`, and `.text()`, the picture as `#` and `.`.

### The analog pad

`parts.Potentiometer(pin)` holds 0 to 3.3 V on an ADC pad as the test turns
it (`set(0)` to `set(100)`). The chip reads it as it would a real pad: the
ESP32's ADC reads at most about 3.1 V, so a knob turned fully right reads
3.1 V, as on a board.

```python
--8<-- "examples/weather-station/tests/test_station.py:alarm"
```

### Sensors on I2C

`parts.Sht31(sda, scl, addr=0x44)`: an SHT31 temperature and humidity sensor,
22.5 °C and 45 %RH until a test sets it. Arrange and Act set it the same way
as the DHT22: `given.air.set(temperature=-12.5, humidity=33)`. Two of them
share one bus at 0x44 and 0x45.

### A servo, an LED strip and a rotary encoder

`parts.Servo(pin)` is an SG90 read as PWM, from LEDC or MCPWM: 1 ms pulses
are 0°, 2 ms 180°. `then.servo.is_at(90, tolerance=2)` checks the angle the
pulses put the horn at, `angle()` gives it, and `is_driven()` checks that
the pulses come at a period a servo holds on.

`parts.Ws2812(pin)` is a WS2812 (NeoPixel) strip: `then.strip.shows([...])`
checks every LED's colour as `"#rrggbb"`, first LED first; `pixels()` gives
them and `frames()` counts the frames the firmware latched.

`parts.Encoder(clk, dt, sw=None)` is a KY-040 rotary encoder with a push
switch: `when.knob.turn(3)` turns it three detents clockwise and
`turn(-3)` back, one detent a millisecond; `press()`, `release()` and
`click(duration)` work its switch. `then.knob.position()` is where the knob
is, not what the firmware counted.

```python
--8<-- "examples/dial/tests/conftest.py:bench"
```

```python
--8<-- "examples/dial/tests/test_dial.py:turn"
```

The emulator times the PWM as the chip does, so a test sees what the servo
would. In the `dial` example, ESP32Servo's default 10-bit timer made 90° a
1484 µs pulse, and the test caught the servo at 87.2°.

### Any part esp-emu ships, and parts of your own

`parts.Wasm(module, pins, addr=None)` puts any part on the board: `module` is
the name of one the engine ships or the path of a `.wasm` file, `pins` maps
the part's own pin names to GPIOs, and `addr` is the I2C address the board
straps it to. A part is driven in its own words with `input(...)`, and
`state()` gives what it shows:

```python
b.part("air", parts.Wasm("sht31", pins={"SDA": 21, "SCL": 22}, addr=0x44))

given.air.input("set:temperature=30.5")
when.air.input("warmer")
then.air.state()  # {"temperature": "31.5", "humidity": "45"}
```

esp-emu 1.7.0 ships `potentiometer` (pin `W`), `dht22` (`DATA`), `sht31` and
`ssd1306` (`SDA`, `SCL`), `pushbutton` (`A`), `sg90`
(servo), `ws2812`, `ky040` (rotary encoder), `tmp123`, `mhz19b`, `vs1838b`,
`inmp441`, `max98357a`, `ov2640` and `ov5647`. Their pins and the
interactions each understands are in esp-emu's
[parts guide](https://github.com/espressif/esp-emulator/blob/main/docs/guides/PARTS.md).

A part of your own is a WebAssembly module in esp-emu's part format, so the
same file also runs in esp-emu's command line and its browser pages. In
Rust, Espressif's `esp-part` crate does the WebAssembly side: you describe
the device, its pins, what it claims (a GPIO, an analog pad, an I2C address,
an SPI chip select, a serial line), what people can do to it and what it
shows, and build it with `cargo build --release --target
wasm32-unknown-unknown`. The guide's "Make your own part" walks through it,
and its example parts are complete models to start from.

<!-- api: parts.Wasm -->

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
