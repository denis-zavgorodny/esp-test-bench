---
description: "How to write ESP32 firmware tests with esp-test-bench: Arrange, Act and Assert phases, emulated time, waiting for serial lines and requests, and reading failure timelines."
---

# Writing tests

## The three phases

Every test has the same shape:

```python
def test_a_press_is_reported_with_its_count(device):
    with device.arrange() as given:      # set up the bench, boot the board
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:           # stimuli and time
        when.button.click("200ms")
        when.run_for("3s")

    with device.assert_() as then:       # checks on what was recorded
        then.api.received("POST", "/presses", json={"count": 1}, within="3s")
```

| Phase | What it does | What it offers |
| --- | --- | --- |
| **Arrange** (`given`) | Configures parts and servers, boots the board, may wait until it is ready | `boot(until=...)`, `respond(...)`, the level an input boots with |
| **Act** (`when`) | Applies stimuli and moves emulated time | `click()`, `write()`, `fail()`, `reset()`, `run_for()`, `run_until()` |
| **Assert** (`then`) | Checks what the act recorded; time does not move | `received()`, `is_on()`, `pattern()`, `gaps()`, `restarted()` |

The rules, checked when the test is collected and again while it runs:

- the phases come in order, each once;
- a phase object offers only its own actions: `then.run_for(...)` or
  `given.button.click()` is an error that names the phase it belongs to;
- the bench is used only inside the three blocks, not passed to helpers;
- a test without an Assert, or with one that checks nothing, fails.

A broken rule fails the test before the engine starts, with the line that
broke it. A failure in Arrange (the board never printed "Wi-Fi connected")
reports the test as an **error**, not a failure: the test did not get to
check anything.

Why so strict? Because a check that moves time, or a stimulus hidden among
checks, makes a failure hard to read. Here every check sees exactly what the
act produced, and the [timeline](#when-a-test-fails) shows it.

## Time

Emulated time moves only in Act, and only when the test says so:

- `when.run_for("3s")` lets 3 s pass;
- `when.run_until(condition, timeout="10s")` runs until something happens,
  for at most the timeout.

Durations are written `"200ms"`, `"3s"`, `"1.5 s"`, `"2min"` (or `"2m"`),
`"1h"`, `"500us"`, in parts such as `"1m30s"`, or as a number of seconds.

The firmware's clock is the bench's: `millis()` advances exactly as emulated
time does, and nothing depends on how fast the machine is. A minute of
firmware time usually takes seconds.

### Waiting for something

Conditions come from parts and servers:

```python
when.run_until(when.serial.line("seq=1 delivered"), timeout="25s")
when.run_until(when.api.received("POST", "/heartbeat", json={"boot": "software"}), timeout="10s")
given.boot(until=given.api.received("POST", "/heartbeat"))
```

`run_until` in Act does not judge: if the condition does not happen, time
stops at the timeout and the test goes on to Assert, which decides. A failed
check then adds a note that the wait gave up. `boot(until=...)` in Arrange is
different: if the board does not get ready, Arrange fails.

### `within`

Checks that take `within=` measure from the act's first stimulus (the first
click, write, failure or reset), or from the start of the act if it has none:

```python
then.api.received("POST", "/presses", json={"count": 1}, within="3s")
then.board.restarted(reason="software", within="61s")
```

## More than one act

Some tests need two rounds of stimuli and checks. Mark them, and say why:

```python
from esp_test_bench import multi_act


@multi_act(reason="the second press must continue the count of the first")
def test_counts_go_on(device):
    with device.arrange() as given:
        ...
    with device.act() as when:
        ...
    with device.assert_() as then:
        ...
    with device.act() as when:
        ...
    with device.assert_() as then:
        ...
```

Prefer two tests where you can: each fails on its own, with its own timeline.

## When a test fails

A failed check says what it measured. Below it, pytest shows the timeline of
the whole test: serial lines, pin changes, requests, restarts and the phase
marks, with times relative to the start of the act.

```
E   AssertionError: the board did not restart with reason software within 61s of the first stimulus
--------------------------- esp-test-bench timeline ----------------------------
times relative to the start of the act (1.279 s emulated)
    -1.279 s  --------- arrange ---------
    -1.279 s  serial    started, boot=power_on
    ...
```

The test's recording is also kept in `.esp-test-bench/reports/<test>/`:

| File | What |
| --- | --- |
| `timeline.txt` | The timeline above |
| `serial.log` | Everything the firmware printed |
| `recording.jsonl` | Every record, one JSON object per line |

JUnit reports (`pytest --junitxml=...`) link the directory as the property
`esp_test_bench_artifacts`.

If the firmware crashes, the test fails with `FirmwareFault`: the message has
the fault and its backtrace, decoded with the firmware's ELF.
