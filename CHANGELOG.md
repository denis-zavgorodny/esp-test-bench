# Changelog

Every package (npm and PyPI) shares one version. Changes are listed under
"Unreleased" as they are merged and get a version when it is released.

## Unreleased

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
