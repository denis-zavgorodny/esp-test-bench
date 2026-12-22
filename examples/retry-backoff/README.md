# retry-backoff

A station that sends a reading over HTTPS once Wi-Fi is up and every 30 s
after. A failed attempt is tried again 2, 4 and 8 s after the attempt before
it started; after the third retry the reading is dropped and the schedule
goes on.

The tests (`tests/test_retries.py`) script the server's answers
(`given.api.respond(..., status=500, times=3)`), make it hang
(`when.api.fail("timeout")`), and measure the gaps between the requests
(`then.api.gaps("/readings").approx([...])`). One of them shows a detail a
review easily misses: a try that times out takes longer than the first
backoff, so the first retry goes at once.

The test build points the firmware at the bench's server (`REPORT_URL` in
`platformio.ini`) and takes Wi-Fi and the test CA from `esp_test_bench.h`.
For the real board, copy `include/secrets.example.h` to `include/secrets.h`.

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```
