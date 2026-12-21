"""Parts: models of the peripherals wired to the board.

Every part offers three surfaces, one per phase: settings in Arrange,
stimuli in Act, and queries over what was recorded in Assert. A member
`p_name` is offered as `name` in phase `p` (see runtime.View).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .conditions import Condition, serial_line, serial_line_matching
from .durations import micros, show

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
    for r in run.snapshot:
        if r["kind"] == "pin" and r["pin"] == pin and r["by"] == "firmware" and r["at"] <= run.act_end_us:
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
        self.level = bool(level)
        if run.booted:
            run.set_pin(self.pin, self.level)

    # Act
    def act_set(self, run: Run, level: int | bool) -> None:
        run.stimulus()
        self.level = bool(level)
        run.set_pin(self.pin, self.level)

    def act_float(self, run: Run) -> None:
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
        run.stimulus()
        run.set_pin(self.pin, self._level(True))

    def act_release(self, run: Run) -> None:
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
        run.check()
        if not self._on(_level_at_end(run, self.pin)):
            raise AssertionError(f"the LED on GPIO{self.pin} is off at the end of the act")

    def assert_is_off(self, run: Run) -> None:
        run.check()
        if self._on(_level_at_end(run, self.pin)):
            raise AssertionError(f"the LED on GPIO{self.pin} is on at the end of the act")

    def assert_edges(self, run: Run) -> list[tuple[float, bool]]:
        """(time in seconds, on) for every change during the act."""
        return [(r["at"] / 1e6, self._on(r["level"])) for r in _pin_records(run, self.pin, "firmware")]


class Serial:
    """UART0 of the board; built in, available as `serial` in every phase."""

    def __init__(self, port: int = 0):
        self.port = port

    # Arrange and Act: conditions to wait for
    def arrange_line(self, run: Run, text: str) -> Condition:
        return serial_line(text, self.port)

    def arrange_line_matching(self, run: Run, regex: str) -> Condition:
        return serial_line_matching(regex, self.port)

    act_line = arrange_line
    act_line_matching = arrange_line_matching

    def act_write(self, run: Run, text: str) -> None:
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
        import re

        run.check()
        pattern = re.compile(regex)
        for line in self._lines(run):
            if pattern.search(line["line"]):
                return line
        raise AssertionError(f"no serial line during the act matches {regex!r}" + self._seen(run))

    def assert_never(self, run: Run, text: str) -> None:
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
