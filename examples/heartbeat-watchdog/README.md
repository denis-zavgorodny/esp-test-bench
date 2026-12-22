# heartbeat-watchdog

A board that sends a heartbeat over HTTPS every 10 s and restarts itself
when none has been delivered for 60 s. Each heartbeat says why the board
last started: `power_on`, `software` or `other`.

The tests (`tests/test_watchdog.py`) let a minute of emulated time pass in
seconds: the server starts failing (`when.api.fail(500)`), and the test
checks that the board restarted (`then.board.restarted(reason="software",
within="61s")`) and that its next heartbeat reports the software restart.
Another cuts the power (`when.board.power_cycle(off="3s")`).

For the real board, copy `include/secrets.example.h` to `include/secrets.h`.

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```
