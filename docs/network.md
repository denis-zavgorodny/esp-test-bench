---
description: "Test ESP32 Wi-Fi and HTTPS code without hardware: a mock HTTPS server with a test CA, scripted answers, failures and timeouts, retry and backoff timing, certificate checks."
---

# Servers and the network

The bench has a Wi-Fi access point and a network with only the servers you
put on it. The firmware's test build joins the access point with
`ETB_WIFI_SSID` and `ETB_WIFI_PASSWORD` from `esp_test_bench.h` (see
[Getting started](getting-started.md#4-give-the-firmware-the-benchs-network)).

## An HTTPS server

```python
@bench
def device(b):
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.service("api", services.Https("10.0.2.1", ca=b.test_ca))
```

`services.Https(hostname, port=443, ca=b.test_ca, certificate=None)`:

- `hostname` is an IPv4 address: there is no bench DNS yet, so the test build
  points the firmware at it (`-D REPORT_URL=\"https://10.0.2.1/...\"`).
- `ca=b.test_ca`: the server's certificate comes from the project's test CA,
  which the test build trusts as `ETB_CA_PEM`. The CA is made once per
  project and kept in `.esp-test-bench/`.
- `ca=b.foreign_ca`: from a CA the firmware does not trust, to check that it
  refuses the server.
- `certificate=("cert.pem", "key.pem")`: your own certificate, for firmware
  that trusts something else.

<!-- api: services.Https -->

## Answers

Answers are matched in order. `times` limits how many requests an answer
serves; after that, the next one that matches takes over:

```python
--8<-- "examples/retry-backoff/tests/test_retries.py:retried"
```

`when.api.fail(...)` changes every answer from that moment: a status code,
`"reset"` (the connection is reset) or `"timeout"` (the request is never
answered):

```python
--8<-- "examples/retry-backoff/tests/test_retries.py:timeout"
```

## Checks on requests

`json=` matches a subset of a JSON body. `headers=` matches the named headers
(names in any case, values exactly); others may be there too:

```python
--8<-- "examples/retry-backoff/tests/test_retries.py:headers"
```

`gaps(path)` measures the intervals between requests, for schedules, retries
and backoff:

<!-- api: services.Gaps -->

```python
--8<-- "examples/retry-backoff/tests/test_retries.py:schedule"
```

A tolerance is a percentage of each value (`"10%"`, the default) or a
duration (`"500ms"`). TLS handshakes take about a second of emulated time on
the ESP32, so measure gaps between requests that each start a connection,
and leave room for that in the tolerance or in the expected values.

## A certificate the firmware must refuse

```python
--8<-- "examples/button-report/tests/conftest.py:untrusted"
```

```python
--8<-- "examples/button-report/tests/test_button_report.py:tls"
```

`tls_refused()` passes when the firmware broke off the TLS handshake with
this server, as it should for a certificate it does not trust. A firmware
built with `setInsecure()` would send the request instead, and the test
fails.
