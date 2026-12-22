# esp-test-bench

End-to-end tests for ESP32 firmware on a virtual bench, written with pytest
in a strict Arrange / Act / Assert form. The firmware runs in an emulator
(Espressif's esp-emu by default); the test drives its pins and serial port,
plays the network services it talks to (HTTP, HTTPS with a test CA, TCP,
UDP), and checks what it did on one emulated-time timeline.

Unofficial, not affiliated with Espressif. Apache-2.0.

```python
from esp_test_bench import bench, parts, platformio, services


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

Needs Node.js 22.18+ (the bench host runs in it; it comes inside this
package) and PlatformIO to build the firmware. Documentation, the example
firmware and the source: https://github.com/denis-zavgorodny/esp-test-bench
