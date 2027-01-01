# Changelog

Every package (npm and PyPI) shares one version. Changes are listed under
"Unreleased" as they are merged and get a version when it is released.

## 0.12.2 (2027-01-02)

### Fixed

- On the ESP32, `INPUT_PULLDOWN` pulls an RTC-capable pin (GPIO 0, 2, 4,
  12–15, 25–27, 32, 33) low when nothing drives it. esp-emu 1.7.0 takes a
  pin's pull from IO_MUX only, and on these pins the ESP32 keeps it in
  RTC_IO, so such a pin read high for good. The engine now reads those
  pulls and drives the pin low itself. It sees them only between slices of
  emulated time, so a read right after `pinMode()` still gives high, and
  the pin goes low within 1 ms. The other pins were never affected.

## 0.12.1 (2026-12-30)

### Fixed

- On the ESP32-S3 and ESP32-C3, the firmware no longer crashes when it
  starts Wi-Fi after `esp_restart()`. The engine now boots the chip through
  its mask ROM, as the esp-emu CLI and page do; it skipped the ROM before,
  which esp-emu does not handle across a restart on these chips. The gap is
  gone from the list of known gaps, and the ESP32-C3 has none left.
- On the ESP32-S3, `esp_restart()` restarts the chip at once, and the
  firmware reads `ESP_RST_SW`. esp-emu 1.7.0 leaves the CPU resets that
  `esp_restart()` asks for undone, so the RTC watchdog reset the chip 1 s
  later and the firmware read `ESP_RST_WDT`. The engine now does the reset
  when the firmware has asked for it. One difference stays: the ROM's own
  reset cause (`rtc_get_reset_reason()`) reads 3 (`RTC_SW_SYS_RST`), where
  a chip gives 12 (`RTC_SW_CPU_RST`). The ESP32-S3 has no known gaps left.

## 0.12.0 (2026-12-30)

### Fixed

- A connection to an address that no service of the bench takes, or to a
  service that is down, is refused at once: the firmware's `connect()` fails,
  as it does against a closed port on a chip. Before, `connect()` could
  succeed and the connection was reset a moment later, because esp-emu's
  network completes the handshake before the bench answers. The engine now
  asks the bench about each connection as soon as it sees it
  (`FlowNetwork.screen` in the engine API).
- The conformance probe's `tcp` command waited 83 minutes for a reply after
  a reset: `WiFiClient::setTimeout()` takes seconds. It now stops when the
  connection is gone. The "hangs instead of being refused" gap was this, not
  esp-emu, and it is gone from the list of known gaps.
- Docs: the network guide says how to write firmware that does not hang
  when the server is down ("A server that is not there"):
  `WiFiClient::setTimeout()` takes seconds in Arduino-ESP32 2.x, and
  `Stream` reads wait out their timeout after a reset.

### Changed

- The esp-emu engine runs esp-emu 1.7.0 (was 1.6.0). The conformance suite
  gives the same results on ESP32, S3 and C3, and the known gaps are the
  same.

## 0.11.0 (2026-12-29)

### Added

- Durations in minutes as `"16m"` as well as `"16min"`, in hours (`"1h"`),
  and in parts, the largest first: `"1m30s"`, `"15min5s"`. `"5ms"` stays
  5 milliseconds.
- `when.api.recover()` and `when.ntp.recover()`: an HTTPS or time server
  answers again after `fail(...)`, as an MQTT broker already could.

### Changed

- Status: beta. The API of the tests is settled; the new
  [Compatibility](https://esp-test-bench.dev/compatibility/) page says what
  is kept stable and how a change is announced.

## 0.10.0 (2026-12-29)

### Added

- Engine: virtual parts (`virtual_parts` capability, `engine.parts`). The
  esp-emu engine plugs in the parts esp-emu 1.6.0 ships (potentiometer,
  DHT22, SHT31, SSD1306, pushbutton, servo, WS2812, rotary encoder and
  others) or a part of your own, a `.wasm` module in esp-emu's part format.
  Parts run in the bench's thread and are served every 20 µs of emulated time
  while any is on the board, so they answer within their protocol's timing
  and a run repeats. The conformance suite checks an analog pad, a DHT22 and
  an I2C sensor on every chip.
- Virtual parts in tests: `parts.Dht22(pin)`, `parts.Potentiometer(pin)`,
  `parts.Ssd1306(sda=, scl=)` and `parts.Wasm(module, pins=, addr=)` for any
  part esp-emu ships or a `.wasm` part of your own. Arrange and Act set what
  a part measures (`air.set(temperature=-7)`, `knob.set(75)`, or
  `input("...")` in the part's own words); Assert reads what it shows when
  the act ended (`air.was_read()`, `knob.millivolts()`, `state()`). A screen
  is checked against a PNG snapshot next to the test
  (`screen.matches("snapshots/x.png")`), written from the screen when it is
  missing or with `--etb-update-snapshots`; `screen.picture()`, `lit()` and
  `is_on()` give the rest. Parts plugged in and what the test did to them are
  in the failure timeline.
- Example `weather-station`: a DHT22, an OLED screen and a knob with the
  Adafruit libraries, tested against snapshots.
- More virtual parts in the Python API: `parts.Sht31(sda=, scl=, addr=)`,
  `parts.Servo(pin)` (`is_at(90, tolerance=)`, `angle()`, `is_driven()`),
  `parts.Ws2812(pin)` (`shows([...])`, `pixels()`, `frames()`) and
  `parts.Encoder(clk=, dt=, sw=)` (`turn(n)`, `press()`, `release()`,
  `click()`, `position()`).
- Example `dial`: a rotary encoder, a servo and an LED strip with ESP32Encoder,
  ESP32Servo and Adafruit NeoPixel.

## 0.9.0 (2026-12-28)

### Added

- An MQTT broker: `b.service("broker", services.Mqtt("mqtt.example.com"))`
  speaks MQTT 3.1.1 (and 3.1) with QoS 0, 1 and 2, retained messages,
  wildcard filters, wills, keep-alive in emulated time, client take-over, an
  optional login, and TLS with `ca=b.test_ca` (port 8883).
  `given.broker.retained(...)` leaves a message for the firmware;
  `when.broker.publish(...)` sends it one, `drop()` breaks its connection
  (wills go out), `fail("down" | "timeout" | 1-5)` and `recover()` take the
  broker away and back. `then.broker.published(...)`, `never()`,
  `publishes()`, `subscribed()`, `connected(client_id=, keepalive=, will=)`,
  `will_published()`, `disconnected(reason=)`, `connections()` and
  `gaps(topic)` check what happened; `connected`, `subscribed` and
  `published` are also conditions for `boot(until=)` and `run_until`. Every
  session is clean: nothing is kept for a client that is away.
- Example `mqtt-lamp`: a lamp driven over MQTT with TLS and a login, with
  tests for commands, retained and unknown ones, the button, a dropped
  connection, a silent broker and reconnects that back off.
- Core: `mqttBroker({ name, port, tls?, username?, password? })`, recorded as
  `mqtt_*` records; a TCP service can now refuse connections
  (`accepting()`) and keep its own timeouts in emulated time (`tick()`).

## 0.8.0 (2026-12-24)

### Added

- Bench DNS: a service can be given the host name the firmware already
  uses, `services.Https("api.example.com")`, so the test build keeps the
  production URL. The bench answers DNS on port 53 of any address; a
  service's name resolves to an address of its own (from `198.51.100.0/24`,
  reserved for documentation), and its certificate is issued for the name.
  Lookups are recorded and shown in the failure timeline.
- A time server: `b.service("ntp", services.Ntp("pool.ntp.org"))` answers
  SNTP, so `configTime()` sets the firmware's clock to a time the test
  chooses. Its clock reads 2026-01-01T00:00:00Z at boot and runs with
  emulated time; `given.ntp.time(...)` / `when.ntp.time(...)` set it (a
  `datetime` or an ISO 8601 string with its zone), `when.ntp.fail("timeout")`
  stops it answering, and `then.ntp.queried(within=)`, `never()` and
  `queries()` check the requests. Requests are recorded with the time they
  were given and shown in the failure timeline.
- Example `night-light`: a lamp on a schedule in Kyiv time from SNTP, with
  tests for the evening, the morning, summer time and no time at all.
- Core: `dnsService({ hosts })` and `sntpService({ clock })`; the host's
  `start` assigns addresses to named services and returns them as `hosts`,
  and `service_set` sets a time server's clock or makes it time out.
- Conformance: required cases for a name resolved by the bench DNS and a
  service off the firmware's subnet, and for SNTP through the bench DNS
  setting the firmware's clock; the `etb-probe` firmware has `dns` and
  `time` commands.

### Changed

- A name no bench service has now gets "no such name" at once, where the
  firmware used to wait about 7 s for its DNS queries to time out.
- `services.Https` rejects a URL or a host with a port in place of a host
  name, and two services on the same host and port.
- The examples use `api.example.com` instead of `10.0.2.1`.

## 0.7.1 (2026-12-23)

### Added

- A documentation site, https://esp-test-bench.dev/
  (MkDocs Material on GitHub Pages): getting started, guides to writing
  tests, parts, servers, chips and CI, the examples with their sources, and
  how it works. The reference tables are generated from the code, and the
  code shown comes from the examples' files, so neither can drift from what
  CI runs. CI builds the site strictly; every push to main publishes it.
- Docstrings for every method a test calls.
- The site describes each page for search engines and link previews, and
  has a robots.txt that points to its sitemap.

## 0.7.0 (2026-12-23)

### Added

- ESP32-S3 and ESP32-C3: `b.board("esp32s3", ...)`, `b.board("esp32c3", ...)`.
  The esp-emu engine runs them, `esp-test-bench init` sets their projects up,
  and a part on a GPIO the chip does not have, or on one that wires its SPI
  flash, is refused. CI runs the conformance suite on all three chips; every
  example passes on S3 and C3 too, but for the test that restarts with
  `esp_restart()` and needs Wi-Fi again (a known gap, below).
- Conformance: new fidelity cases. `esp_restart()` resets at once and the
  firmware reads `ESP_RST_SW` (a gap on the S3: it resets 1 s later, as a
  watchdog reset). Wi-Fi joins again after `esp_restart()` (a gap on the S3
  and C3: the firmware crashes in `esp_wifi_init`).

### Fixed

- The conformance GPIO case no longer depends on what an undriven pin
  reads: it starts from the level the probe printed at boot.

## 0.6.0 (2026-12-23)

### Added

- `esp-test-bench init`: sets a PlatformIO project up for end-to-end tests.
  It adds `[env:bench]`, which extends the project's ESP32 environment and
  keeps its build flags; puts `.esp-test-bench/` in `.gitignore`; writes
  `tests/conftest.py` with a bench and a first test (the firmware boots and
  keeps running); and with `--ci`, a GitHub Actions workflow at the
  repository's root. It never overwrites, refuses boards other than the
  classic ESP32 with a pointer to `--env`, and `--dry-run` shows what it
  would change. Options: `--project`, `--env`, `--tests`. CI runs it from
  the wheel on a fresh project and then runs the test it wrote.

## 0.5.0 (2026-12-22)

### Added

- The board's power and reset button, built in as `board` in every phase:
  `when.board.reset()`, `power_off()`, `power_on()`, `power_cycle(off="5s")`;
  `then.board.restarted(reason="power_on" | "software", within=...)`,
  `never_restarted()`, `restarts()`. Power off holds the chip in reset while
  emulated time goes on; power on boots it with a power-on reset. The timeline
  shows them. Engines offer it as the `power_control` capability (esp-emu: its
  EN pin); the conformance suite has two new required cases.
- The example tests that a reset starts the count again and that the board
  works after a power cut.
- Four more examples, each a PlatformIO project with its tests: `blink`
  (LED pattern, button, no network), `serial-cli` (commands on the serial
  port), `retry-backoff` (HTTPS readings, retries with backoff, drops,
  a server that hangs) and `heartbeat-watchdog` (self-restart after 60 s
  without a heartbeat, boot reason). CI runs every example, from the sources
  and from the packages.
- The README starts from what the framework is for: an example test, a real
  failure report, a quick start, a table of what a test can do, and its
  limitations. Every example has a README; the PyPI page follows.

### Fixed

- The clock across a restart. esp-emu counts emulated time from 0 again after
  a restart, and the adapter took that as time still to run: after an
  `esp_restart()` the firmware ran seconds ahead within one step, its first
  lines came at once, and the restart was recorded at 0 s. The adapter now
  adds the time before the restart. The conformance suite's restart case
  checks the first tick comes 1 s after the boot.
- The levels the bench drives on input pins are put back after a restart, as
  a wire would stay on its pin.
- Anything an engine or a plugin prints with `console.log` goes to the host's
  stderr, not into its protocol on stdout (esp-emu logs EN changes there).

## 0.4.0 (2026-12-22)

### Fixed

- Parallel workers downloading the engine into an empty cache at the same
  time: on Windows one renamed `esp_emu_bg.wasm` over the file another had
  open, and the test failed with `EPERM`. Each worker now writes a directory
  of its own and renames the whole directory into place; the first wins, the
  others drop theirs.

### Added

- Parallel runs: `pip install "esp-test-bench[parallel]"`, then `pytest -n auto`
  (pytest-xdist). The workers of one run share one firmware build: the first
  builds it under a lock in `.esp-test-bench/`, the others wait and take the
  image. Creating the project's test CA takes a lock too, so two workers can
  no longer make two different CAs. The sensor's ten tests: 100 s one at a
  time, 29 s with `-n auto` on a 10-core machine.
- CI runs the example's tests, and the ones from the packages, with `-n auto`
  on every system.

## 0.3.0 (2026-12-22)

### Added

- `b.foreign_ca`: `services.Https("10.0.2.1", ca=b.foreign_ca)` serves a
  certificate from a CA no firmware trusts. It is made in memory once per
  session and never written to a build. For tests that the firmware refuses
  a server it should not trust.
- `then.<service>.tls_refused()`: the firmware broke off a TLS handshake with
  the service during the act. The host records such handshakes
  (`tls_handshake_failed`, with the reason), and the failure timeline shows
  them.
- The example has a test that a server with an untrusted certificate gets
  nothing.

## 0.2.0 (2026-12-22)

### Added

- `then.<led>.pattern(over="4s").is_blink(on="100ms", period="2s", tolerance="5%")`:
  the LED blinks with that on-time and period all through the last `over` of
  the act. Tolerance is a percentage of each value or a duration. A failure
  lists the on-times and periods it measured.
- `headers=` on `received()`, `never()` and `requests()` of `services.Https`:
  `received("POST", "/sensor", headers={"API-KEY": "..."})`. Names match in
  any case, values exactly; other headers may be there too. A failure shows
  the asked headers of every request.

### Changed

- CI runs on macOS only when it is run by hand (`gh workflow run ci.yml`):
  macOS runners were often not given at all, which failed pushes that were
  fine. Pushes and pull requests run on Linux and Windows.
- GitHub Actions moved to their Node 24 majors (checkout 7, setup-node 7,
  setup-python 7, cache 6, upload-artifact 7, download-artifact 8).
- The spike's sensor test, which needed a local build, is gone from
  `python/tests`; the sensor's own repository tests it now.


### Fixed

- The act no longer holds what ended Arrange. The record `boot(until=...)`
  waited for has the act's start time, so it was counted in the act: one more
  request in `requests()`, an extra gap in `gaps()`, a `never()` that could
  fail on it. The act's records are now the ones between its phase marks in
  the recording. Tests that counted that record need one gap or request fewer.

## 0.1.0 (2026-12-22)

First release: the engine contract and the esp-emu WebAssembly engine, the
core (step loop, recording, HTTP / HTTPS / TCP / UDP services, test CA,
PlatformIO builds), the engine conformance suite, and the pytest plugin with
strict Arrange / Act / Assert, parts (`DigitalSource`, `Button`, `Led`,
serial), `services.Https`, the failure timeline and its artifacts.
