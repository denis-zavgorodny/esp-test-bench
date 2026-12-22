# Changelog

Every package (npm and PyPI) shares one version. Changes are listed under
"Unreleased" as they are merged and get a version when it is released.

## Unreleased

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
