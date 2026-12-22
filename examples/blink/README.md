# blink

The smallest esp-test-bench example: no network, one LED, one button.

The firmware (`src/main.cpp`) blinks the LED on GPIO2, on for 100 ms once a
second; each press of the button on GPIO4 switches to a fast blink (every
250 ms) and back.

The tests (`tests/test_blink.py`) check the blink with
`then.led.pattern(over=...).is_blink(on=, period=)`, which measures every
pulse and period in the window and says what it measured when they are off.

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```
