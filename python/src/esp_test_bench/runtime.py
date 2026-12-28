"""A bench as a test sees it: three phases, each offering only its own actions.

    with device.arrange() as given:
        given.api.respond("POST", "/presses", status=200)
        given.boot(until=given.serial.line("Wi-Fi connected"))

    with device.act() as when:
        when.button.click("200ms")
        when.run_for("3s")

    with device.assert_() as then:
        then.api.received("POST", "/presses", json={"count": 1}, within="3s")

Rules, checked as the test runs:
- the phases come in order, each once; one Act per test unless the test is
  marked @multi_act(reason=...), which allows Act and Assert to repeat;
- Arrange configures parts and services, boots the board and may wait for a
  ready condition; Act applies stimuli and moves emulated time; Assert only
  queries what was recorded: time does not move there;
- outside the three blocks the bench offers nothing;
- a test without an Assert, or an Assert that checks nothing, fails with
  PhaseError: no assertions.
"""

from __future__ import annotations

import base64
import contextlib
from pathlib import Path
from typing import TYPE_CHECKING, Any, Iterator

from .conditions import Condition
from .durations import micros, show
from .host import BenchTimeout, Host

if TYPE_CHECKING:
    from .description import Description

PHASES = ("arrange", "act", "assert")

# Members that exist on one phase object only; asked for elsewhere, they get a pointed error.
_PHASE_OF = {"boot": "arrange", "run_for": "act", "run_until": "act", "t": "assert"}


class PhaseError(AssertionError):
    """The test broke the Arrange / Act / Assert rules."""


class ArrangeError(Exception):
    """Arrange could not reach its ready condition: a setup problem, not the behaviour under test."""


class Run:
    """The state of one test's bench, shared by its phase objects, parts and services."""

    def __init__(self, host: Host, description: Description, multi_act_reason: str | None):
        self.host = host
        self.description = description
        self.multi_act = multi_act_reason is not None
        self.current: str | None = None
        self.seen: list[str] = []
        self.booted = False
        self.act_start_us = 0
        self.act_end_us = 0
        self.first_stimulus_us: int | None = None
        self.snapshot: list[dict[str, Any]] = []
        #: The act's records are snapshot[act_from:act_to]: between its phase marks.
        self.act_from = 0
        self.act_to = 0
        self.checks = 0
        #: Waits in Act that gave up, as (condition, timeout) pairs; failures in Assert mention them.
        self.gave_up: list[tuple[str, str]] = []
        #: The folder of the test's file: paths a test gives, such as snapshots, are from here.
        self.test_dir = Path.cwd()

    # --- phase bookkeeping

    def enter(self, phase: str) -> None:
        if self.current is not None:
            raise PhaseError(f"{phase} cannot start inside {self.current}")
        last = self.seen[-1] if self.seen else None
        allowed = {
            None: {"arrange", "act"},
            "arrange": {"act"},
            "act": {"assert"},
            "assert": {"act"} if self.multi_act else set(),
        }[last]
        if phase not in allowed:
            if phase == "assert" and "act" not in self.seen:
                raise PhaseError("assert needs an act before it")
            if phase in self.seen:
                raise PhaseError(
                    f"{phase} appears twice; one test checks one behaviour"
                    + (' (mark it @multi_act(reason="...") to allow several Acts)' if phase == "act" else "")
                )
            raise PhaseError(f"{phase} cannot come after {last}")
        self.seen.append(phase)
        self.current = phase
        if self.booted:
            self.host.call("phase", name=phase)
        if phase == "act":
            self.need_boot("act")
            self.act_start_us = self.now_us()
            self.first_stimulus_us = None
            self.gave_up = []
            for model in self.description.models.values():
                started = getattr(model, "act_started", None)
                if started is not None:
                    started(self)
        elif phase == "assert":
            self.act_end_us = self.now_us()
            self.snapshot = self.host.call("recording")
            self.act_from, self.act_to = self._act_span()
            self.checks = 0

    def leave(self, failed: bool) -> None:
        phase, self.current = self.current, None
        if phase == "assert" and not failed and self.checks == 0:
            raise PhaseError("no assertions: the assert block checked nothing")

    def finish(self) -> None:
        if "assert" not in self.seen:
            raise PhaseError("no assertions: the test has no assert block")
        if self.seen[-1] != "assert":
            raise PhaseError("the test ends with an act that nothing checks")

    def need_boot(self, what: str) -> None:
        if not self.booted:
            raise PhaseError(f"{what} needs a running board: call given.boot() in arrange first")

    # --- the bench, for parts and services

    def now_us(self) -> int:
        return self.host.call("now")

    def stimulus(self) -> None:
        """Marks the act's first stimulus: `within=` counts from it."""
        if self.current == "act" and self.first_stimulus_us is None:
            self.first_stimulus_us = self.now_us()

    def set_pin(self, pin: int, level: bool) -> None:
        self.host.call("set_pin", pin=pin, level=level)

    def uart_write(self, text: str, port: int = 0) -> None:
        self.host.call("uart_write", text=text, port=port)

    def run_for(self, us: int) -> None:
        self.host.call("run", us=us)

    def run_until(self, condition: Condition, timeout_us: int) -> dict[str, Any]:
        return self.host.call("run_until", match=condition.pattern, timeout_us=timeout_us)

    def part_input(self, name: str, kind: str) -> None:
        self.host.call("part_input", name=name, input=kind)

    def part_state(self, name: str) -> dict[str, str] | None:
        return self.host.call("part_state", name=name)

    def part_render(self, name: str) -> bytes | None:
        picture = self.host.call("part_render", name=name)
        return base64.b64decode(picture) if picture is not None else None

    def service_set(self, name: str, **changes: Any) -> None:
        self.host.call("service_set", name=name, **changes)

    # --- the recording, for Assert

    def reference_us(self) -> int:
        """Where `within=` starts: the act's first stimulus, or the start of the act."""
        return self.first_stimulus_us if self.first_stimulus_us is not None else self.act_start_us

    def _act_span(self) -> tuple[int, int]:
        """Where the last act's records are in the snapshot: after its "act" mark, before
        the "assert" mark that follows. By order, not by time: what ended Arrange (the
        record `boot(until=...)` waited for) has the act's start time but is not the act's."""
        start = end = None
        for i, record in enumerate(self.snapshot):
            if record["kind"] != "phase":
                continue
            if record["phase"] == "act":
                start, end = i + 1, None
            elif record["phase"] == "assert" and start is not None and end is None:
                end = i
        if start is None:
            raise RuntimeError("the recording has no act mark")
        return start, end if end is not None else len(self.snapshot)

    def act_records(self, kind: str | None = None) -> list[dict[str, Any]]:
        return [r for r in self.snapshot[self.act_from:self.act_to] if kind is None or r["kind"] == kind]

    def check(self) -> None:
        self.checks += 1

    def explain(self, error: AssertionError) -> AssertionError:
        """Adds the act's waits that gave up to a failed check: they are often the real cause."""
        if not self.gave_up:
            return error
        notes = "\n".join(f"  run_until({what}) gave up after {timeout}" for what, timeout in self.gave_up)
        return AssertionError(f"{error}\nNote: in the act,\n{notes}")

    def since_reference(self, record: dict[str, Any]) -> str:
        return show(record["at"] - self.reference_us())


class View:
    """One part or service as one phase sees it: only the members of that phase.

    A model offers member `name` in phase `p` by defining `p_name`
    (`act_press`, `assert_received`); the view passes the run along.
    """

    def __init__(self, run: Run, phase: str, name: str, model: Any):
        self._run, self._phase, self._name, self._model = run, phase, name, model

    def __getattr__(self, member: str) -> Any:
        if member.startswith("_"):
            raise AttributeError(member)
        function = getattr(self._model, f"{self._phase}_{member}", None)
        if function is not None:
            def call(*args: Any, **kwargs: Any) -> Any:
                if self._phase != "assert":
                    return function(self._run, *args, **kwargs)
                self._run.check()  # queries for checks of your own count too
                try:
                    return function(self._run, *args, **kwargs)
                except AssertionError as error:
                    raise self._run.explain(error) from None
            return call
        elsewhere = [p for p in PHASES if hasattr(self._model, f"{p}_{member}")]
        if elsewhere:
            raise PhaseError(f"{self._name}.{member} belongs to {' and '.join(elsewhere)}, not {self._phase}")
        offered = sorted({a.split("_", 1)[1] for a in dir(self._model)
                          if a.startswith(f"{self._phase}_")})
        raise AttributeError(f"{self._name} has no {member!r} in {self._phase}; it offers: {', '.join(offered) or 'nothing'}")

    def __dir__(self) -> list[str]:
        return sorted({a.split("_", 1)[1] for a in dir(self._model) if a.startswith(f"{self._phase}_")})


class PhaseObject:
    phase = ""

    def __init__(self, run: Run):
        self._run = run

    def __getattr__(self, name: str) -> Any:
        if name.startswith("_"):
            raise AttributeError(name)
        model = self._run.description.models.get(name)
        if model is not None:
            return View(self._run, self.phase, name, model)
        if name in _PHASE_OF:
            raise PhaseError(f"{name} belongs to {_PHASE_OF[name]}, not {self.phase}")
        raise AttributeError(f"the bench has no part or service named {name!r}")


class Given(PhaseObject):
    phase = "arrange"

    def boot(self, until: Condition | None = None, timeout: str | float = "30s") -> None:
        """Power the board on; with `until`, run until it happens or fail Arrange."""
        run = self._run
        if run.booted:
            raise PhaseError("the board is already booted")
        result = run.host.call("start", **run.description.start_params())
        chip = run.description.chip
        if chip and result.get("chip") and result["chip"] != chip:
            raise ArrangeError(f"the bench declares board {chip!r}, the firmware is built for {result['chip']!r}")
        run.booted = True
        run.host.call("phase", name="arrange")
        for pin, level in run.description.initial_inputs().items():
            run.set_pin(pin, level)
        if until is not None:
            try:
                run.run_until(until, micros(timeout))
            except BenchTimeout:
                raise ArrangeError(f"Arrange: {until} did not happen within {timeout} of boot") from None


class When(PhaseObject):
    phase = "act"

    def run_for(self, duration: str | float) -> None:
        """Let `duration` of emulated time pass ("3s", "200ms", or seconds)."""
        self._run.run_for(micros(duration))

    def run_until(self, condition: Condition, timeout: str | float) -> dict[str, Any] | None:
        """Run until `condition` happens, but no longer than `timeout`.

        Act does not judge: if the condition does not happen, time stops at the
        timeout and the act goes on; Assert decides, and its failures mention
        the wait that gave up. Returns the record that met the condition, or None.
        """
        try:
            return self._run.run_until(condition, micros(timeout))
        except BenchTimeout:
            self._run.gave_up.append((str(condition), str(timeout)))
            self._run.host.call("note", text=f"run_until({condition}) gave up after {timeout}")
            return None


class Then(PhaseObject):
    phase = "assert"

    def t(self, record: dict[str, Any]) -> float:
        """A record's emulated time in seconds."""
        self._run.check()
        return record["at"] / 1e6


class TestBench:
    """What a @bench fixture gives a test: the three phases and nothing else."""

    __test__ = False  # not a pytest test class

    def __init__(self, run: Run):
        object.__setattr__(self, "_run", run)

    @contextlib.contextmanager
    def _phase(self, phase: str, cls: type[PhaseObject]) -> Iterator[Any]:
        run: Run = object.__getattribute__(self, "_run")
        run.enter(phase)
        failed = False
        try:
            yield cls(run)
        except BaseException:
            failed = True
            raise
        finally:
            run.leave(failed)

    def arrange(self) -> contextlib.AbstractContextManager[Given]:
        return self._phase("arrange", Given)

    def act(self) -> contextlib.AbstractContextManager[When]:
        return self._phase("act", When)

    def assert_(self) -> contextlib.AbstractContextManager[Then]:
        return self._phase("assert", Then)

    def __getattr__(self, name: str) -> Any:
        raise PhaseError(f"bench.{name} is outside a phase; use it inside "
                         "`with bench.arrange() as given:`, `act() as when:` or `assert_() as then:`")

    def __setattr__(self, name: str, value: Any) -> None:
        raise PhaseError("a bench is configured in its @bench function, not in the test")
