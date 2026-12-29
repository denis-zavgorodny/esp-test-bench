---
description: "API reference for esp-test-bench: the bench description, the given / when / then calls of every part and service, errors and durations."
---

# Reference

These tables are generated from the code when the site is built. A method of a
part or service is offered in one phase: `act_click` in the code is
`when.button.click(...)` in a test.

## The bench

In `conftest.py`, inside a `@bench` fixture (`def device(b): ...`):

<!-- api: bench -->

## The phases

<!-- api: phases -->

## Parts

### Button

`parts.Button(pin, active_low=True)`

<!-- api: parts.Button -->

### DigitalSource

`parts.DigitalSource(pin, level=0)`

<!-- api: parts.DigitalSource -->

### Led

`parts.Led(pin)`

<!-- api: parts.Led -->

<!-- api: parts.Pattern -->

### Potentiometer

`parts.Potentiometer(pin)`

<!-- api: parts.Potentiometer -->

### Dht22

`parts.Dht22(pin)`

<!-- api: parts.Dht22 -->

### Ssd1306

`parts.Ssd1306(sda, scl, addr=0x3C)`

<!-- api: parts.Ssd1306 -->

<!-- api: pictures.Picture -->

### Sht31

`parts.Sht31(sda, scl, addr=0x44)`

<!-- api: parts.Sht31 -->

### Servo

`parts.Servo(pin)`

<!-- api: parts.Servo -->

### Ws2812

`parts.Ws2812(pin)`

<!-- api: parts.Ws2812 -->

### Encoder

`parts.Encoder(clk, dt, sw=None)`

<!-- api: parts.Encoder -->

### Wasm

`parts.Wasm(module, pins, addr=None)`

<!-- api: parts.Wasm -->

### serial (built in)

<!-- api: parts.Serial -->

### board (built in)

<!-- api: parts.Board -->

## Services

### Https

`services.Https(hostname, port=443, ca=b.test_ca, certificate=None)`

<!-- api: services.Https -->

<!-- api: services.Gaps -->

### Mqtt

`services.Mqtt(hostname, port=1883, ca=None, certificate=None, username=None, password=None)`;
port 8883 with `ca` or `certificate`.

<!-- api: services.Mqtt -->

## Errors

| Error | When |
| --- | --- |
| `PhaseError` | A test breaks the Arrange / Act / Assert rules; raised before the engine starts when it can be seen in the source |
| `ArrangeError` | Arrange cannot get the board ready (`boot(until=...)` timed out, wrong chip); the test is reported as an error |
| `FirmwareFault` | The firmware crashed; the message has the fault and its backtrace |
| `AssertionError` | A check failed; the message says what it measured, the timeline follows |

## Durations

`"500us"`, `"200ms"`, `"3s"`, `"1.5 s"`, `"2min"` or `"2m"`, `"1h"`, parts
together, the largest first (`"1m30s"`, `"15min5s"`), or a number of
seconds.
Tolerances are a percentage (`"5%"`) or a duration (`"15ms"`).
