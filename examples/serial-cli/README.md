# serial-cli

A command line on the serial port: `led on`, `led off`, `led blink <ms>`,
`status`. Each command answers `ok` or `error: <why>`.

The tests (`tests/test_commands.py`) type commands with
`when.serial.write(...)` and check both sides: the answer on the serial port
and what the LED on GPIO2 did. Half of them are about what the firmware must
refuse: a period out of range, an unknown command, a line too long.

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```
