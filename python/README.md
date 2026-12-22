# esp-test-bench

**End-to-end tests for ESP32 firmware, without the board.** The image you
would flash runs in an emulator (Espressif's esp-emu), wired to virtual
buttons, LEDs, a serial port and the HTTPS servers it talks to. Tests in
pytest, in a strict Arrange / Act / Assert form, press the buttons, break
the server and move time, then check what the firmware did on one
emulated-time timeline.

Use it for what unit tests can't reach: retry and backoff timing, a
watchdog that restarts the board, LED patterns, a certificate the firmware
must refuse. A minute of firmware time takes seconds, the same every run.

Unofficial, not affiliated with Espressif. Alpha. Apache-2.0.

```python
from esp_test_bench import bench, platformio, services


@bench
def station(b):
    b.board("esp32", firmware=platformio(env="bench"))
    b.service("api", services.Https("10.0.2.1"))


def test_a_failed_reading_is_retried_after_2_4_and_8_seconds(station):
    with station.arrange() as given:
        given.api.respond("POST", "/readings", status=500, times=3)
        given.api.respond("POST", "/readings", status=201)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with station.act() as when:
        when.run_until(when.serial.line("seq=1 delivered"), timeout="25s")

    with station.assert_() as then:
        then.api.gaps("/readings", first=4).approx(["2s", "4s", "8s"], tolerance="500ms")
```

In a PlatformIO project:

```sh
pip install "esp-test-bench[parallel]"   # with pytest-xdist: pytest -n auto
esp-test-bench init --ci                 # a test build, a bench, a first test, a CI workflow
pytest -n auto tests
```

Needs Node.js 22.18+ (the bench host runs in it; it comes inside this
package) and PlatformIO to build the firmware.

Quick start, five example projects, what a test can do, and the limitations:
https://github.com/denis-zavgorodny/esp-test-bench
