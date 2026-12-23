"""Parts: models of the peripherals wired to the board.

Every part offers three surfaces, one per phase: settings in Arrange,
stimuli in Act, and queries over what was recorded in Assert. A member
`p_name` is offered as `name` in phase `p` (see runtime.View).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .conditions import Condition, serial_line, serial_line_matching
from .durations import allowance, micros, show

if TYPE_CHECKING:
    from .runtime import Run


class Part:
    #: Pins the part drives (inputs of the chip) and reads (outputs of the chip).
    drives: tuple[int, ...] = ()
    reads: tuple[int, ...] = ()

    def initial_inputs(self) -> dict[int, bool]:
        """Levels the part puts on its pins from t = 0, so no input floats at boot."""
        return {}


def _pin_records(run: Run, pin: int, by: str) -> list[dict[str, Any]]:
    return [r for r in run.act_records("pin") if r["pin"] == pin and r["by"] == by]


def _level_at_end(run: Run, pin: int) -> bool | None:
    """The firmware's output on `pin` when the act ended."""
    level = None
    for r in run.snapshot[:run.act_to]:
        if r["kind"] == "pin" and r["pin"] == pin and r["by"] == "firmware":
            level = r["level"]
    return level


class DigitalSource(Part):
    """Drives one input to a logic level, like a sensor output or a voltage divider."""

    def __init__(self, pin: int, level: int | bool = 0):
        self.pin = pin
        self.level = bool(level)
        self.drives = (pin,)

    def initial_inputs(self) -> dict[int, bool]:
        return {self.pin: self.level}

    # Arrange: the level the board boots with (or gets now, once booted)
    def arrange_set(self, run: Run, level: int | bool) -> None:
        """The level the board boots with, or gets now if it is booted."""
        self.level = bool(level)
        if run.booted:
            run.set_pin(self.pin, self.level)

    # Act
    def act_set(self, run: Run, level: int | bool) -> None:
        """Drive the pin to `level` (0 or 1)."""
        run.stimulus()
        self.level = bool(level)
        run.set_pin(self.pin, self.level)

    def act_float(self, run: Run) -> None:
        """Stop driving the pin. Not built yet: esp-emu cannot leave a pin undriven."""
        raise NotImplementedError("float() needs an engine that can leave a pin undriven; esp-emu-wasm cannot yet")

    # Assert
    def assert_changes(self, run: Run) -> list[tuple[float, int]]:
        """Levels the source was set to during the act, with their times in seconds."""
        return [(r["at"] / 1e6, int(r["level"])) for r in _pin_records(run, self.pin, "bench")]


class Button(Part):
    """A push button; active low by default (to GND, with a pull-up)."""

    def __init__(self, pin: int, active_low: bool = True):
        self.pin = pin
        self.active_low = active_low
        self.drives = (pin,)

    def _level(self, pressed: bool) -> bool:
        return pressed != self.active_low

    def initial_inputs(self) -> dict[int, bool]:
        return {self.pin: self._level(False)}

    # Act
    def act_press(self, run: Run) -> None:
        """Press and hold the button."""
        run.stimulus()
        run.set_pin(self.pin, self._level(True))

    def act_release(self, run: Run) -> None:
        """Let the button go."""
        run.stimulus()
        run.set_pin(self.pin, self._level(False))

    def act_click(self, run: Run, duration: str | float = "100ms") -> None:
        """Press, hold for `duration` of emulated time, release."""
        self.act_press(run)
        run.run_for(micros(duration))
        self.act_release(run)

    # Assert
    def assert_presses(self, run: Run) -> int:
        """How many times the act pressed the button."""
        return sum(1 for r in _pin_records(run, self.pin, "bench") if r["level"] == self._level(True))


class Led(Part):
    """An LED on an output; on when the pin is high by default."""

    def __init__(self, pin: int, active_high: bool = True):
        self.pin = pin
        self.active_high = active_high
        self.reads = (pin,)

    def _on(self, level: bool | None) -> bool:
        return level is not None and level == self.active_high

    # Assert
    def assert_is_on(self, run: Run) -> None:
        """The LED is on at the end of the act."""
        run.check()
        if not self._on(_level_at_end(run, self.pin)):
            raise AssertionError(f"the LED on GPIO{self.pin} is off at the end of the act")

    def assert_is_off(self, run: Run) -> None:
        """The LED is off at the end of the act."""
        run.check()
        if self._on(_level_at_end(run, self.pin)):
            raise AssertionError(f"the LED on GPIO{self.pin} is on at the end of the act")

    def assert_edges(self, run: Run) -> list[tuple[float, bool]]:
        """(time in seconds, on) for every change during the act."""
        return [(r["at"] / 1e6, self._on(r["level"])) for r in _pin_records(run, self.pin, "firmware")]

    def assert_pattern(self, run: Run, over: str | float) -> Pattern:
        """What the LED did in the last `over` of the act: `pattern(over="4s").is_blink(...)`."""
        return Pattern(run, f"the LED on GPIO{self.pin}", self.pin, self._on, micros(over))


class Pattern:
    """An output's on / off states over the last part of the act."""

    def __init__(self, run: Run, what: str, pin: int, on: Any, over_us: int):
        act_us = run.act_end_us - run.act_start_us
        if over_us > act_us:
            raise ValueError(f"pattern(over={show(over_us)}) is longer than the act ({show(act_us)})")
        self._run, self._what, self._over_us = run, what, over_us
        self.start_us = run.act_end_us - over_us
        self.end_us = run.act_end_us
        level = None
        #: (time, on): the state carried into the window, then every change inside it.
        self.states: list[tuple[int, bool]] = []
        for r in run.snapshot[:run.act_to]:
            if r["kind"] != "pin" or r["pin"] != pin or r["by"] != "firmware":
                continue
            if r["at"] < self.start_us:
                level = r["level"]
            elif on(r["level"]) != (self.states[-1][1] if self.states else on(level)):
                if not self.states:
                    self.states.append((self.start_us, on(level)))
                self.states.append((r["at"], on(r["level"])))
        if not self.states:
            self.states.append((self.start_us, on(level)))

    def is_blink(self, on: str | float, period: str | float, tolerance: str | float = "5%") -> None:
        """On for `on`, again every `period`, all through the window; each within `tolerance`
        ("5%" of the value, or a duration)."""
        try:
            self._is_blink(micros(on), micros(period), tolerance)
        except AssertionError as error:
            raise self._run.explain(error) from None

    def _is_blink(self, on_us: int, period_us: int, tolerance: str | float) -> None:
        self._run.check()
        where = f"{self._what} in the last {show(self._over_us)} of the act"
        rises = [t for t, state in self.states[1:] if state]
        # Whole pulses only: one carried into the window or still on at its end is cut.
        changes = self.states[1:]
        pulses = [(t, b - t) for (t, state), (b, _) in zip(changes, changes[1:]) if state]
        if len(rises) < 2:
            steady = "on" if self.states[-1][1] else "off"
            raise AssertionError(f"{where} does not blink: it turns on {len(rises)} time(s) and ends {steady}"
                                 f" (expected on for {show(on_us)} every {show(period_us)})")
        periods = [b - a for a, b in zip(rises, rises[1:])]
        got = (f"on for {', '.join(show(d) for _, d in pulses)}; "
               f"every {', '.join(show(p) for p in periods)}")
        for _, duration in pulses:
            if abs(duration - on_us) > allowance(on_us, tolerance):
                raise AssertionError(f"{where} is on for {show(duration)}, expected {show(on_us)} ± {tolerance} "
                                     f"(measured: {got})")
        for gap in periods:
            if abs(gap - period_us) > allowance(period_us, tolerance):
                raise AssertionError(f"{where} turns on every {show(gap)}, expected {show(period_us)} ± {tolerance} "
                                     f"(measured: {got})")
        # The whole window, not a burst: no gap longer than a period before the first or after the last rise.
        if rises[0] - self.start_us > period_us + allowance(period_us, tolerance) or \
                self.end_us - rises[-1] > period_us + allowance(period_us, tolerance):
            raise AssertionError(f"{where} blinks only part of the time (measured: {got})")


class Serial:
    """UART0 of the board; built in, available as `serial` in every phase."""

    def __init__(self, port: int = 0):
        self.port = port

    # Arrange and Act: conditions to wait for
    def arrange_line(self, run: Run, text: str) -> Condition:
        """A condition for boot(until=...) and run_until(...): a serial line containing `text`."""
        return serial_line(text, self.port)

    def arrange_line_matching(self, run: Run, regex: str) -> Condition:
        """A condition: a serial line that matches `regex`."""
        return serial_line_matching(regex, self.port)

    act_line = arrange_line
    act_line_matching = arrange_line_matching

    def act_write(self, run: Run, text: str) -> None:
        """Type `text` into the firmware's serial port; end a line with "\\n"."""
        run.stimulus()
        run.uart_write(text, self.port)

    # Assert
    def _lines(self, run: Run) -> list[dict[str, Any]]:
        return [r for r in run.act_records("uart") if r["port"] == self.port]

    def assert_contains(self, run: Run, text: str) -> dict[str, Any]:
        """The first line of the act that contains `text`."""
        run.check()
        for line in self._lines(run):
            if text in line["line"]:
                return line
        raise AssertionError(f"no serial line during the act contains {text!r}" + self._seen(run))

    def assert_line_matching(self, run: Run, regex: str) -> dict[str, Any]:
        """The first line of the act that matches `regex`."""
        import re

        run.check()
        pattern = re.compile(regex)
        for line in self._lines(run):
            if pattern.search(line["line"]):
                return line
        raise AssertionError(f"no serial line during the act matches {regex!r}" + self._seen(run))

    def assert_never(self, run: Run, text: str) -> None:
        """No line of the act contains `text`."""
        run.check()
        hits = [line for line in self._lines(run) if text in line["line"]]
        if hits:
            first = hits[0]
            raise AssertionError(f"serial printed {first['line']!r} {run.since_reference(first)} into the act")

    def _seen(self, run: Run) -> str:
        lines = self._lines(run)[-8:]
        if not lines:
            return "; it printed nothing"
        return "; the last lines were:\n" + "\n".join(f"  +{run.since_reference(l)}  {l['line']}" for l in lines)


__all__ = ["Button", "DigitalSource", "Led", "Part", "Serial", "show"]


class Board:
    """The board itself, its power and reset button; built in, available as `board` in every phase.

    Turning the power off holds the chip in reset while emulated time goes on;
    turning it on boots the firmware with a power-on reset. Flash keeps its
    contents, RAM does not. Needs an engine with `power_control`.
    """

    REASONS = ("software", "power_on")

    # Act
    def act_reset(self, run: Run) -> None:
        """Press the reset (EN) button: the firmware boots again."""
        run.stimulus()
        run.host.call("reset")

    def act_power_off(self, run: Run) -> None:
        """Cut the power: the chip is held in reset while emulated time goes on."""
        run.stimulus()
        run.host.call("power", on=False)

    def act_power_on(self, run: Run) -> None:
        """Power back on: the firmware boots with a power-on reset."""
        run.stimulus()
        run.host.call("power", on=True)

    def act_power_cycle(self, run: Run, off: str | float = "1s") -> None:
        """Power off, wait `off` of emulated time, power on."""
        self.act_power_off(run)
        run.run_for(micros(off))
        self.act_power_on(run)

    # Assert
    def assert_restarts(self, run: Run) -> list[dict[str, Any]]:
        """The act's restarts, each with its `reason`: "software" (esp_restart, a watchdog
        the firmware asks for) or "power_on" (power or the reset button)."""
        return run.act_records("restart")

    def assert_restarted(self, run: Run, reason: str | None = None,
                         within: str | float | None = None) -> dict[str, Any]:
        """The firmware restarted during the act; with `within`, that long after the first stimulus."""
        run.check()
        if reason is not None and reason not in self.REASONS:
            raise ValueError(f"restarted(reason={reason!r}): one of {', '.join(self.REASONS)}")
        restarts = [r for r in run.act_records("restart") if reason is None or r["reason"] == reason]
        if within is not None:
            limit = run.reference_us() + micros(within)
            restarts = [r for r in restarts if r["at"] <= limit]
        if restarts:
            return restarts[0]
        what = "restart" + (f" with reason {reason}" if reason else "")
        when = f" within {within} of the first stimulus" if within is not None else " during the act"
        seen = ", ".join(f"{r['reason']} at +{run.since_reference(r)}" for r in run.act_records("restart"))
        raise AssertionError(f"the board did not {what}{when}" + (f"; restarts: {seen}" if seen else ""))

    def assert_never_restarted(self, run: Run) -> None:
        """The board did not restart during the act."""
        run.check()
        restarts = run.act_records("restart")
        if restarts:
            first = restarts[0]
            raise AssertionError(f"the board restarted ({first['reason']}) {run.since_reference(first)} "
                                 "after the first stimulus")
