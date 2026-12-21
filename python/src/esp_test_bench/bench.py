"""A bench as a test sees it, with the Arrange / Act / Assert phases enforced.

    with bench.arrange():
        bench.set_pin(27, True)
    with bench.act():
        bench.set_pin(27, False)
    with bench.assert_():
        bench.run_until(http_request(path="/sensor"), seconds=5)

Rules, checked as the test runs:
- the phases come in that order, each at most once;
- a test has exactly one Act, unless it is marked @pytest.mark.multi_act;
- Assert only observes: it may let time pass and read the recording, but
  changing an input (pins, UART) there raises PhaseError.
"""

from __future__ import annotations

import contextlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator


from .host import Host

S = 1_000_000


class PhaseError(AssertionError):
    """The test broke the Arrange / Act / Assert rules."""


@dataclass
class Firmware:
    flash: Path
    elf: Path | None = None
    chip: str = "esp32"


@dataclass
class HttpService:
    """An HTTP(S) service with fixed answers, keyed by "METHOD /path"."""

    name: str
    port: int
    routes: dict[str, dict[str, Any]]
    ip: str | None = None
    tls: dict[str, Any] | None = None

    def spec(self) -> dict[str, Any]:
        spec: dict[str, Any] = {"type": "http", "name": self.name, "port": self.port, "routes": self.routes}
        if self.ip:
            spec["ip"] = self.ip
        if self.tls:
            spec["tls"] = {k: str(v) if isinstance(v, Path) else v for k, v in self.tls.items()}
        return spec


@dataclass
class _Phases:
    multi_act: bool
    current: str | None = None
    seen: list[str] = field(default_factory=list)

    def enter(self, phase: str) -> None:
        if self.current is not None:
            raise PhaseError(f"{phase} cannot start inside {self.current}")
        last = self.seen[-1] if self.seen else None
        allowed = {
            None: {"arrange", "act"},
            "arrange": {"act"},
            "act": {"assert"} | ({"act"} if self.multi_act else set()),
            "assert": {"act"} if self.multi_act else set(),
        }[last]
        if phase not in allowed:
            if phase == "assert" and "act" not in self.seen:
                raise PhaseError("assert needs an act before it")
            if phase in self.seen:
                raise PhaseError(
                    f"{phase} appears twice; one test checks one behaviour"
                    + (" (mark it @pytest.mark.multi_act to allow several Acts)" if phase == "act" else "")
                )
            raise PhaseError(f"{phase} cannot come after {last}")
        self.seen.append(phase)
        self.current = phase

    def leave(self) -> None:
        self.current = None

    def check_stimulus(self, what: str) -> None:
        if self.current == "assert":
            raise PhaseError(f"{what} in assert: assert only observes; change inputs in arrange or act")

    def check_complete(self) -> None:
        if "act" not in self.seen:
            raise PhaseError("the test has no act")


class Bench:
    def __init__(self, host: Host, *, multi_act: bool = False):
        self._host = host
        self._phases = _Phases(multi_act=multi_act)

    def start(
        self,
        firmware: Firmware,
        *,
        wifi: tuple[str, str] | None = None,
        services: list[HttpService] = (),  # type: ignore[assignment]
        engine: str = "esp-emu-wasm",
        step_us: int = 1000,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {
            "engine": engine,
            "firmware": {"chip": firmware.chip, "flash": str(firmware.flash),
                         "elf": str(firmware.elf) if firmware.elf else None},
            "step_us": step_us,
            "services": [s.spec() for s in services],
        }
        if wifi:
            params["wifi"] = {"ssid": wifi[0], "password": wifi[1]}
        return self._host.call("start", **params)

    # --- phases

    @contextlib.contextmanager
    def _phase(self, name: str) -> Iterator[None]:
        self._phases.enter(name)
        self._host.call("phase", name=name)
        try:
            yield
        finally:
            self._phases.leave()

    def arrange(self) -> contextlib.AbstractContextManager[None]:
        return self._phase("arrange")

    def act(self) -> contextlib.AbstractContextManager[None]:
        return self._phase("act")

    def assert_(self) -> contextlib.AbstractContextManager[None]:
        return self._phase("assert")

    # --- stimuli

    def set_pin(self, pin: int, level: bool) -> None:
        self._phases.check_stimulus(f"set_pin({pin}, {level})")
        self._host.call("set_pin", pin=pin, level=level)

    def uart_write(self, text: str, port: int = 0) -> None:
        self._phases.check_stimulus("uart_write")
        self._host.call("uart_write", text=text, port=port)

    # --- time and observation

    def now(self) -> float:
        """Emulated time in seconds."""
        return self._host.call("now") / S

    def run(self, seconds: float) -> None:
        self._host.call("run", us=round(seconds * S))

    def run_until(self, match: dict[str, Any], seconds: float) -> dict[str, Any]:
        """Let time pass until a record matches; BenchTimeout after `seconds` of emulated time."""
        return self._host.call("run_until", match=match, timeout_us=round(seconds * S))

    def wait_for_line(self, pattern: str, seconds: float, port: int = 0) -> str:
        return self.run_until({"kind": "uart", "port": port, "line": {"re": pattern}}, seconds)["line"]

    def pin_level(self, pin: int) -> bool | None:
        return self._host.call("pin_level", pin=pin)

    def recording(self, since_s: float | None = None) -> list[dict[str, Any]]:
        params = {} if since_s is None else {"since": round(since_s * S)}
        return self._host.call("recording", **params)

    def stats(self) -> dict[str, Any]:
        return self._host.call("stats")

    def finish(self) -> None:
        self._phases.check_complete()


# --- record patterns for run_until


def http_request(**fields: Any) -> dict[str, Any]:
    """A pattern for an HTTP request record; body_json={...} matches the parsed JSON body."""
    return {"kind": "http_request", **fields}


def uart_line(pattern: str, port: int = 0) -> dict[str, Any]:
    return {"kind": "uart", "port": port, "line": {"re": pattern}}
