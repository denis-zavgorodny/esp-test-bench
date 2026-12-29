---
description: "Test ESP32 Wi-Fi, HTTPS, SNTP and MQTT code without hardware: mock servers under their real host names, a test CA, scripted answers, failures and timeouts, retry timing, certificate checks, a time server and an MQTT broker the test controls."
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
    b.service("api", services.Https("api.example.com", ca=b.test_ca))
```

`services.Https(hostname, port=443, ca=b.test_ca, certificate=None)`:

- `hostname` is the name the firmware connects to, the same as in its
  production URL: `https://api.example.com/...` needs no change for the
  test build. The bench's DNS answers that name with the service's address
  (see [Host names and DNS](#host-names-and-dns)). An IPv4 address works
  too, for firmware that connects to one.
- `ca=b.test_ca`: the server's certificate comes from the project's test CA,
  which the test build trusts as `ETB_CA_PEM`. The CA is made once per
  project and kept in `.esp-test-bench/`.
- `ca=b.foreign_ca`: from a CA the firmware does not trust, to check that it
  refuses the server.
- `certificate=("cert.pem", "key.pem")`: your own certificate, for firmware
  that trusts something else.

<!-- api: services.Https -->

## Host names and DNS

The bench network runs its own DNS server. It answers on port 53 of any
address, so it does not matter which server the firmware was told to ask:

- a name a service was given resolves to that service. Names get addresses
  from `198.51.100.0/24`, a block reserved for documentation; two services on
  one name (on different ports) share an address;
- any other name gets "no such name" at once, so the firmware fails fast
  instead of waiting seconds for an answer that never comes.

Every lookup is in the recording, and the failure timeline shows it:

```text
+0.051 s  dns       api.example.com -> 198.51.100.1
+1.016 s  api       POST /presses {"count":1}
+4.200 s  dns       pool.ntp.org: no such name on the bench (no service has it)
```

What stays different in the test build is the root CA: the firmware must
trust the bench's test CA (`ETB_CA_PEM`) instead of the production one,
because no test can present a certificate signed by a real CA. Wi-Fi can
keep the production network's name with `b.wifi(ssid, password)`.

## Answers

Answers are matched in order. `times` limits how many requests an answer
serves; after that, the next one that matches takes over:

```python
--8<-- "examples/retry-backoff/tests/test_retries.py:retried"
```

`when.api.fail(...)` changes every answer from that moment: a status code,
`"reset"` (the connection is reset) or `"timeout"` (the request is never
answered). `when.api.recover()` brings back the answers Arrange gave it, for
an outage that ends:

```python
--8<-- "examples/retry-backoff/tests/test_retries.py:timeout"
```

## A server that is not there

A test can take the server away: `when.api.fail("reset")` resets each
connection, `when.api.fail("timeout")` never answers, and an address no
service of the bench has refuses the connection.

A connection the bench refuses fails in `connect()`, as against a closed port
on a chip. With `fail("reset")`, `connect()` succeeds and the connection is
reset after it. With `fail("timeout")` it opens and nothing answers.
`HTTPClient` and PubSubClient handle all three: they report a failed request
or a lost connection.

If the firmware seems to hang in a test when the server is down, the cause is
most often in its own reads. Check these three things:

1. **`WiFiClient::setTimeout()` takes seconds in Arduino-ESP32 2.x**, not
   milliseconds. `client.setTimeout(5000)` waits 83 minutes. Write
   `client.setTimeout(5)`. `connect(host, port, timeout)` does take
   milliseconds.
2. **`readStringUntil()`, `readBytes()` and the other `Stream` reads do not
   stop when the connection is reset.** They wait until their timeout. A loop
   of your own can stop as soon as the connection is gone:

    ```cpp
    String line;
    const uint32_t start = millis();
    while (client.connected() && millis() - start < 5000) {
        if (!client.available()) { delay(10); continue; }
        const char c = client.read();
        if (c == '\n') break;
        line += c;
    }
    ```

3. **A `connect()` that succeeded does not mean the server is there.** Check
   what `print()` or `write()` returned (0 after a reset), and treat an empty
   reply as a failure.

A test for this path stops the server and checks what the firmware does
next, for example that it tries again on its schedule:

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

## A time server (SNTP)

`services.Ntp(hostname="pool.ntp.org", port=123)` answers SNTP, so
`configTime()` / `configTzTime()` set the firmware's clock to a time the
test chooses. The name is the one the firmware already asks for; the
bench's DNS sends it to this server.

```python
--8<-- "examples/night-light/tests/conftest.py"
```

The server's clock reads `2026-01-01T00:00:00Z` as the board boots, unless
the test sets it, and runs with emulated time: a test can start a minute
before a scheduled moment and see it pass, without waiting for it.

```python
--8<-- "examples/night-light/tests/test_schedule.py:evening"
```

Times are a `datetime` or an ISO 8601 string, always with their zone
(`Z`, `+02:00`), so a test says which moment it means. Local time is the
firmware's business: the same moment in summer checks its daylight saving
rule.

```python
--8<-- "examples/night-light/tests/test_schedule.py:summer"
```

`when.ntp.fail("timeout")` leaves every request unanswered, for the case of
no time at all, until `when.ntp.recover()`; `when.ntp.time(...)` moves the server's clock, which the
firmware sees at its next sync (lwIP's SNTP asks once an hour by default).

```python
--8<-- "examples/night-light/tests/test_schedule.py:no-time"
```

Each request is in the recording, with the time it was given, and the
failure timeline shows it:

```text
+3.571 s  ntp       asked for the time: answered 2026-01-15T17:59:33Z
```

<!-- api: services.Ntp -->

## An MQTT broker

`services.Mqtt(hostname, port=1883, ca=None, username=None, password=None)`
is an MQTT 3.1.1 broker (3.1 clients connect too). With `ca=b.test_ca` it
speaks TLS, on port 8883 unless told otherwise; with a `username` it
refuses any other login, as a real broker would.

```python
--8<-- "examples/mqtt-lamp/tests/conftest.py"
```

The broker records what the firmware does on its connection: CONNECT with
the client id, login, keep-alive and will, each SUBSCRIBE, each message it
publishes, its pings, and how the connection ended. Assert checks them:

```python
--8<-- "examples/mqtt-lamp/tests/test_lamp.py:connect"
```

The test stands in for every other client: `when.broker.publish(topic,
payload)` reaches each matching subscription (`+` and `#` included) at the
lower of the two QoS, and `given.broker.retained(...)` leaves a message the
firmware gets as soon as it subscribes.

```python
--8<-- "examples/mqtt-lamp/tests/test_lamp.py:command"
```

Connections can break. `when.broker.drop()` closes them as a broken link
would, and the broker sends each client's will, as it must when a client
goes without a DISCONNECT:

```python
--8<-- "examples/mqtt-lamp/tests/test_lamp.py:drop"
```

`when.broker.fail(...)` keeps failing until `when.broker.recover()`:
`"down"` closes the connections and refuses new ones, a number from 1 to 5
refuses each CONNECT with that return code (3 is "server unavailable"), and
`"timeout"` takes connections but answers nothing, pings included. Keep-alive
counts emulated time on both sides, so a test sees the firmware give up on a
silent broker after its own timeout, without waiting for it:

```python
--8<-- "examples/mqtt-lamp/tests/test_lamp.py:silent"
```

The broker keeps no session for a client that is away: every session is
clean, nothing is queued for a client while it is offline, and nothing
unacknowledged is sent again. The failure timeline shows each step:

```text
-0.002 s  broker    CONNECT 'mqtt-lamp', keep-alive 15 s, will home/lamp/status 'offline': accepted
+0.000 s  broker    <- home/lamp/status 'online' (QoS 0, retained)
+0.000 s  broker    'mqtt-lamp' subscribes to home/lamp/set (QoS 1)
+0.000 s  --------- act ---------
+0.000 s  broker    bench publishes home/lamp/set 'on' (QoS 1)
+0.000 s  broker    -> 'mqtt-lamp': home/lamp/set 'on' (QoS 1)
+0.004 s  serial    [    1619] lamp on (command)
+0.004 s  lamp      firmware sets GPIO2 high
+0.004 s  broker    <- home/lamp/state 'on' (QoS 0, retained)
```

<!-- api: services.Mqtt -->
