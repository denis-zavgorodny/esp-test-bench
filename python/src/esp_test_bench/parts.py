"""Parts: models of the peripherals wired to the board.

Every part offers three surfaces, one per phase: settings in Arrange,
stimuli in Act, and queries over what was recorded in Assert. A member
`p_name` is offered as `name` in phase `p` (see runtime.View).
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

from .conditions import Condition, serial_line, serial_line_matching
from .durations import allowance, micros, show
from .pictures import Picture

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


class Wasm(Part):
    """A virtual part: a device model the engine runs on the chip's pins and buses, such as a sensor on
    I2C or a potentiometer on an ADC pad. `module` names one the engine ships ("dht22", "sht31",
    "ssd1306", "potentiometer", ...) or is the path of a .wasm part of your own, in esp-emu's part
    format; `pins` maps the part's own pin names to GPIO numbers, and `addr` is the I2C address a
    board straps it to. Parts on one bus may share its pins."""

    def __init__(self, module: str | Path, pins: dict[str, int], addr: int | None = None):
        text = str(module)
        if isinstance(module, Path) or "/" in text or "\\" in text or text.endswith(".wasm"):
            self.module: dict[str, str] = {"path": str(Path(module).resolve())}
        elif text.isidentifier():
            self.module = {"shipped": text}
        else:
            raise ValueError(f"{module!r}: the name of a part the engine ships, such as 'dht22', or a .wasm path")
        if not pins:
            raise ValueError("a part needs its pins: pins={'SDA': 21, 'SCL': 22}")
        self.pins = dict(pins)
        self.addr = addr
        self.reads = tuple(pins.values())  # checked against the chip; not driven, so a bus can be shared
        self.inputs: list[str] = []
        self.name = ""  # set by b.part(name, ...)

    def spec(self) -> dict[str, Any]:
        spec: dict[str, Any] = {"name": self.name, "module": self.module, "pins": self.pins, "inputs": self.inputs}
        if self.addr is not None:
            spec["addr"] = self.addr
        return spec

    def _give(self, run: Run, kind: str) -> None:
        if run.booted:
            run.part_input(self.name, kind)
        else:
            self.inputs.append(kind)

    # Arrange
    def arrange_input(self, run: Run, kind: str) -> None:
        """Give the part an interaction or a value before the act, in its own words: "press", "set:temperature=21.5"."""
        self._give(run, kind)

    # Act
    def act_input(self, run: Run, kind: str) -> None:
        """An interaction with the part, or a value set on it, in its own words: "press", "set:temperature=21.5"."""
        run.stimulus()
        run.part_input(self.name, kind)

    # Assert
    def assert_state(self, run: Run) -> dict[str, str]:
        """What the part shows when the act ended, in its own words: {"temperature": "21.5", ...}."""
        return run.part_state(self.name) or {}


def _number(value: float, low: float, high: float, what: str) -> str:
    if not low <= value <= high:
        raise ValueError(f"{what} {value} is outside what the part reports, {low} to {high}")
    return f"{value:g}"


class Potentiometer(Wasm):
    """A potentiometer whose wiper holds a voltage on an ADC pad (`pin`), 0 to 3.3 V as it turns."""

    def __init__(self, pin: int):
        super().__init__("potentiometer", {"W": pin})

    def arrange_set(self, run: Run, position: float) -> None:
        """Turn the knob before the act: 0 to 100 (%), 0 V to 3.3 V on the pad."""
        self._give(run, f"set:position={_number(position, 0, 100, 'position')}")

    def act_set(self, run: Run, position: float) -> None:
        """Turn the knob to `position`, 0 to 100 (%)."""
        run.stimulus()
        run.part_input(self.name, f"set:position={_number(position, 0, 100, 'position')}")

    def assert_millivolts(self, run: Run) -> int:
        """The voltage it held on the pad when the act ended, in mV."""
        return int(run.part_state(self.name)["millivolts"])


class Dht22(Wasm):
    """A DHT22 (AM2302) temperature and humidity sensor on one wire (`pin`)."""

    def __init__(self, pin: int):
        super().__init__("dht22", {"DATA": pin})
        self._reads_before_act = 0

    def _values(self, temperature: float | None, humidity: float | None) -> list[str]:
        if temperature is None and humidity is None:
            raise ValueError("set temperature=..., humidity=... or both")
        values = []
        if temperature is not None:
            values.append(f"set:temperature={_number(temperature, -40, 80, 'temperature')}")
        if humidity is not None:
            values.append(f"set:humidity={_number(humidity, 0, 99.9, 'humidity')}")
        return values

    def arrange_set(self, run: Run, temperature: float | None = None, humidity: float | None = None) -> None:
        """What the sensor measures before the act: °C (-40 to 80) and %RH (0 to 99.9)."""
        for value in self._values(temperature, humidity):
            self._give(run, value)

    def act_set(self, run: Run, temperature: float | None = None, humidity: float | None = None) -> None:
        """The air changes: the next reading the firmware takes gives these."""
        run.stimulus()
        for value in self._values(temperature, humidity):
            run.part_input(self.name, value)

    def act_started(self, run: Run) -> None:
        self._reads_before_act = int((run.part_state(self.name) or {}).get("reads", 0))

    def assert_reads(self, run: Run) -> int:
        """How many readings the firmware took during the act."""
        return int(run.part_state(self.name).get("reads", 0)) - self._reads_before_act

    def assert_was_read(self, run: Run, at_least: int = 1) -> int:
        """The firmware took at least `at_least` readings during the act; returns how many."""
        run.check()
        reads = self.assert_reads(run)
        if reads < at_least:
            raise AssertionError(f"the firmware read {self.name} {reads} time(s) during the act, "
                                 f"expected at least {at_least}")
        return reads


def _climate(temperature: float | None, humidity: float | None, low: float, high: float) -> list[str]:
    if temperature is None and humidity is None:
        raise ValueError("set temperature=..., humidity=... or both")
    values = []
    if temperature is not None:
        values.append(f"set:temperature={_number(temperature, low, high, 'temperature')}")
    if humidity is not None:
        values.append(f"set:humidity={_number(humidity, 0, 100, 'humidity')}")
    return values


class Sht31(Wasm):
    """A Sensirion SHT31 temperature and humidity sensor on I2C (`sda`, `scl`), at 0x44 unless its ADDR
    pin straps it to 0x45. It measures 22.5 °C and 45 %RH until told otherwise."""

    def __init__(self, sda: int, scl: int, addr: int = 0x44):
        if addr not in (0x44, 0x45):
            raise ValueError(f"an SHT31 answers at 0x44 or 0x45, not 0x{addr:02X}")
        super().__init__("sht31", {"SDA": sda, "SCL": scl}, addr if addr != 0x44 else None)

    def arrange_set(self, run: Run, temperature: float | None = None, humidity: float | None = None) -> None:
        """What the sensor measures before the act: °C (-40 to 125) and %RH (0 to 100)."""
        for value in _climate(temperature, humidity, -40, 125):
            self._give(run, value)

    def act_set(self, run: Run, temperature: float | None = None, humidity: float | None = None) -> None:
        """The air changes: the next measurement the firmware asks for gives these."""
        run.stimulus()
        for value in _climate(temperature, humidity, -40, 125):
            run.part_input(self.name, value)


class Servo(Wasm):
    """A hobby servo (SG90) on a PWM pin (`pin`): a pulse every 3 to 25 ms, 1 ms wide for 0° and 2 ms for
    180°, from LEDC or MCPWM."""

    def __init__(self, pin: int):
        super().__init__("sg90", {"SIG": pin})

    def assert_is_driven(self, run: Run) -> None:
        """The firmware drives the servo when the act ended: pulses at a period a servo holds on."""
        run.check()
        state = run.part_state(self.name) or {}
        if state.get("driven") != "true":
            raise AssertionError(f"{self.name} is not driven when the act ended "
                                 f"(last pulse {state.get('pulse_us', 0)} µs wide)")

    def assert_angle(self, run: Run) -> float | None:
        """The angle the horn is at when the act ended, 0 to 180°; None when the servo is not driven."""
        state = run.part_state(self.name) or {}
        return float(state["angle"]) if state.get("driven") == "true" and "angle" in state else None

    def assert_is_at(self, run: Run, angle: float, tolerance: float = 2) -> None:
        """The horn is at `angle` degrees, give or take `tolerance`, when the act ended."""
        run.check()
        actual = self.assert_angle(run)
        if actual is None:
            raise AssertionError(f"{self.name} is not driven when the act ended, expected it at {angle:g}°")
        if abs(actual - angle) > tolerance:
            raise AssertionError(f"{self.name} is at {actual:g}° when the act ended, expected {angle:g}° ± {tolerance:g}°")


class Ws2812(Wasm):
    """A WS2812 (NeoPixel) LED strip on one data pin (`pin`), the firmware driving it with RMT."""

    def __init__(self, pin: int):
        super().__init__("ws2812", {"DIN": pin})

    def assert_pixels(self, run: Run) -> list[str]:
        """The colour each LED shows when the act ended, as "#rrggbb", first LED first."""
        state = run.part_state(self.name) or {}
        return [state[str(i)] for i in range(int(state.get("pixels", 0)))]

    def assert_frames(self, run: Run) -> int:
        """How many frames the firmware latched since the board booted."""
        return int((run.part_state(self.name) or {}).get("frames", 0))

    def assert_shows(self, run: Run, colors: list[str]) -> None:
        """The strip shows `colors` ("#rrggbb", first LED first) when the act ended."""
        run.check()
        want = [c.lower() for c in colors]
        actual = self.assert_pixels(run)
        if actual != want:
            raise AssertionError(f"{self.name} shows {actual}, expected {want}")


class Encoder(Wasm):
    """A KY-040 rotary encoder with a push switch: `clk` and `dt`, the quadrature pair, and `sw`, the
    switch, all closing to ground. Read it with the PCNT, or with interrupts on CLK."""

    def __init__(self, clk: int, dt: int, sw: int | None = None):
        pins = {"CLK": clk, "DT": dt}
        if sw is not None:
            pins["SW"] = sw
        super().__init__("ky040", pins)

    # Act
    def act_turn(self, run: Run, detents: int) -> None:
        """Turn the knob by `detents`: clockwise when positive. One detent takes 1 ms of edges."""
        if not detents:
            raise ValueError("turn by at least one detent: turn(3) clockwise, turn(-3) the other way")
        run.stimulus()
        for _ in range(abs(detents)):
            run.part_input(self.name, "cw" if detents > 0 else "ccw")

    def act_press(self, run: Run) -> None:
        """Push the knob in and hold it."""
        run.stimulus()
        run.part_input(self.name, "press")

    def act_release(self, run: Run) -> None:
        """Let the knob go."""
        run.stimulus()
        run.part_input(self.name, "release")

    def act_click(self, run: Run, duration: str | float = "100ms") -> None:
        """Push the knob in, hold it for `duration` of emulated time, let it go."""
        self.act_press(run)
        run.run_for(micros(duration))
        run.part_input(self.name, "release")

    # Assert
    def assert_position(self, run: Run) -> int:
        """Detents turned since the board booted, clockwise positive: where the knob is, not what the
        firmware counted."""
        return int((run.part_state(self.name) or {}).get("position", 0))


#: Set by the plugin from --etb-update-snapshots: matches() writes the screen instead of comparing.
UPDATE_SNAPSHOTS = False


class Ssd1306(Wasm):
    """An SSD1306 128x64 OLED screen on I2C (`sda`, `scl`), at 0x3C unless strapped to 0x3D."""

    def __init__(self, sda: int, scl: int, addr: int = 0x3C):
        super().__init__("ssd1306", {"SDA": sda, "SCL": scl}, addr if addr != 0x3C else None)

    def _picture(self, run: Run) -> Picture:
        state = run.part_state(self.name) or {}
        bits = run.part_render(self.name)
        width, height = int(state.get("width", 128)), int(state.get("height", 64))
        if bits is None:
            bits = bytes((width + 7) // 8 * height)  # the firmware drew nothing yet: a dark screen
        if state.get("inverted") == "true":
            bits = bytes(b ^ 0xFF for b in bits)
        if state.get("on") != "true":
            bits = bytes(len(bits))  # a screen that is off shows nothing
        return Picture(width, height, bits)

    def assert_is_on(self, run: Run) -> None:
        """The firmware switched the screen on (display on, command 0xAF)."""
        run.check()
        if (run.part_state(self.name) or {}).get("on") != "true":
            raise AssertionError(f"{self.name} is off when the act ended")

    def assert_is_off(self, run: Run) -> None:
        """The screen is off when the act ended."""
        run.check()
        if (run.part_state(self.name) or {}).get("on") == "true":
            raise AssertionError(f"{self.name} is on when the act ended")

    def assert_picture(self, run: Run) -> Picture:
        """What the screen shows when the act ended, for checks of your own: `.lit(x, y)`, `.count()`, `.text()`."""
        return self._picture(run)

    def assert_lit(self, run: Run) -> int:
        """How many pixels are lit when the act ended."""
        return self._picture(run).count()

    def assert_matches(self, run: Run, snapshot: str | Path, tolerance: int = 0) -> None:
        """The screen shows what the PNG `snapshot` holds (a path from the test's folder), to within
        `tolerance` pixels. A snapshot that is missing, or every one with --etb-update-snapshots, is
        written from the screen instead: check it, and commit it with the test."""
        run.check()
        picture = self._picture(run)
        path = Path(snapshot)
        if not path.is_absolute():
            path = run.test_dir / path
        if UPDATE_SNAPSHOTS:
            picture.save(path)
            return
        if not path.exists():
            picture.save(path)
            raise AssertionError(f"no snapshot at {path}: wrote what {self.name} shows there; "
                                 f"look at it, and run the test again")
        want = Picture.load(path)
        if (want.width, want.height) != (picture.width, picture.height):
            raise AssertionError(f"{path} is {want.width}x{want.height}, {self.name} is "
                                 f"{picture.width}x{picture.height}")
        differ = picture.differences(want)
        if differ > tolerance:
            actual = picture.save(path.with_suffix(".actual.png"))
            raise AssertionError(f"{self.name} differs from {path} in {differ} pixel(s) "
                                 f"(tolerance {tolerance}); what it shows is in {actual}")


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


__all__ = ["Button", "DigitalSource", "Dht22", "Encoder", "Led", "Part", "Potentiometer", "Serial", "Servo", "Sht31",
           "Ssd1306", "Wasm", "Ws2812", "show"]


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
