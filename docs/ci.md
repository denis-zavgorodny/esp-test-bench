---
description: "Run ESP32 firmware tests in CI: GitHub Actions without hardware, parallel runs with pytest-xdist on Linux, macOS and Windows, and failure reports as artifacts."
---

# CI and parallel runs

## Parallel runs

```sh
pip install "esp-test-bench[parallel]"
pytest -n auto tests
```

Each pytest-xdist worker runs its own bench host, and each test its own
emulator, with no host ports, so tests run side by side on Linux, macOS and
Windows and record the same timelines as one at a time. The workers of one
run share a firmware build (the first builds it, the others wait) and the
project's test CA.

## GitHub Actions

`esp-test-bench init --ci` writes `.github/workflows/esp-test-bench.yml`:

```yaml
name: esp-test-bench

on:
  push:
  pull_request:

jobs:
  e2e:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: "22"
      - uses: actions/setup-python@v7
        with:
          python-version: "3.12"
      - uses: actions/cache@v6
        with:
          path: ~/.platformio
          key: pio-${{ runner.os }}-${{ hashFiles('platformio.ini') }}
          restore-keys: pio-${{ runner.os }}-
      - run: pip install platformio "esp-test-bench[parallel]==0.7.0"
      - run: pytest -n auto tests
      - uses: actions/upload-artifact@v7
        if: failure()
        with:
          name: esp-test-bench-reports
          path: .esp-test-bench/reports/
          if-no-files-found: ignore
```

It pins the version you installed. When the project is in a subdirectory of
the repository, the workflow goes to the repository's root and runs there.

A failed test's timeline, serial log and recording are uploaded as the
`esp-test-bench-reports` artifact.

## Other CI systems

What a job needs: Python 3.10+, Node.js 22.18+, and network access the first
time: PlatformIO downloads its toolchains to `~/.platformio`, and the engine
goes to `~/.cache/esp-test-bench` (on Windows,
`%LOCALAPPDATA%\esp-test-bench\cache`); cache both. Then:

```sh
pip install platformio "esp-test-bench[parallel]"
pytest -n auto tests --junitxml=junit.xml
```
