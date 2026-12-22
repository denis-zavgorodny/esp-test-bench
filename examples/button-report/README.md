# button-report

Every press of the button on GPIO4 is counted and sent over HTTPS:
`POST /presses` with `{"count": n}`. A failed report is tried once more a
second later. The LED on GPIO2 is on while Wi-Fi is connected.

The tests (`tests/test_button_report.py`) cover the report and its count,
debouncing, the retry, a server whose certificate comes from a CA the
firmware does not trust (`b.foreign_ca`, `then.api.tls_refused()`), a reset
and a power cut.

For the real board, copy `include/secrets.example.h` to `include/secrets.h`.

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```
