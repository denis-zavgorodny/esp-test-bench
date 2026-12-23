# night-light

A lamp on GPIO2 that is on from 20:00 to 06:00, Kyiv time. The board gets
the time from `pool.ntp.org` over SNTP and keeps the schedule in local time,
summer time included. Until it knows the time, the lamp stays off.

The firmware connects to `pool.ntp.org` as it would in production; on the
bench that name leads to the bench's time server, whose clock the test sets.
The tests (`tests/test_schedule.py`) need no waiting for evening:

- `given.ntp.time("2026-01-15T19:59:30+02:00")`: the lamp comes on at 20:00
  local time, 30 s into the test;
- the same in July, when Kyiv is at UTC+3: a board without summer time would
  be an hour late;
- `when.ntp.fail("timeout")`: with no answer from the time server, the lamp
  stays off at 23:00, where a board that took its 1970 clock for the truth
  would light it.

For the real board, copy `include/secrets.example.h` to `include/secrets.h`.

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```
