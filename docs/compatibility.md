---
description: "What esp-test-bench keeps stable between releases, what may change, and how a change is announced."
---

# Compatibility

esp-test-bench is in **beta**: the API of the tests is settled, and real
projects run on it. Until 1.0 the version is `0.MINOR.PATCH`:

- A **patch** release (`0.11.1`) fixes bugs and changes nothing a test relies
  on.
- A **minor** release (`0.12.0`) adds to the API. It may also change or
  remove something, but only as the changelog's "Changed" and "Removed"
  sections say, and where it can, after one release in which the old way
  still works and warns with a `DeprecationWarning`.

Pin the version your tests were written for, and read the changelog before
you move to a new minor release:

```text
esp-test-bench~=0.11.0
```

## What is kept stable

- How a test is written: `@bench`, `b.board(...)`, `b.part(...)`,
  `b.service(...)`, the Arrange / Act / Assert blocks and their rules, and
  what `given`, `when` and `then` offer.
- The parts and services in `esp_test_bench.parts` and
  `esp_test_bench.services`, their arguments and their calls in each phase.
- Durations and tolerances as tests write them.
- The pytest options (`--etb-update-snapshots`).
- What an assertion checks. Its message may get clearer.

## What may change in any release

- The text of messages, of the failure timeline and of the reports in
  `.esp-test-bench/reports/`.
- The bench host's JSON-RPC protocol and the recording's format, which are
  between the Python package and the host it ships with.
- The `ESP_TEST_BENCH_*` environment variables, which are for working on the
  bench itself.
- The npm packages' TypeScript API (`@esp-test-bench/core`,
  `@esp-test-bench/engine-api`), which engine plugins build on. A change
  there is in the changelog too.

## The emulator

The bench pins one release of esp-emu and checks its SHA-256. A release of
esp-test-bench that moves to a newer esp-emu says so in the changelog, with
what the [conformance suite](chips.md) finds: an emulator can come closer to
the chip, so a test that passed on a gap may fail on the new one, as it would
on a board.
