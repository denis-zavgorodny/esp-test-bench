"""The bench description: a function decorated with @bench says what is on the bench.

    @bench
    def device(b):
        b.board("esp32", firmware=platformio(env="bench"))
        b.part("button", parts.Button(pin=4))
        b.part("led", parts.Led(pin=2))
        b.service("api", services.Https("api.example.com"))

pytest gets a fixture of the same name, built fresh for every test.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, Iterator

import pytest

from .host import Host
from .parts import Board, Part, Serial, Wasm
from .runtime import PhaseError, Run, TestBench
from .services import FOREIGN_CA, TEST_CA, Service

#: Each chip the bench runs: its GPIOs, and those that wire the SPI flash (not the firmware's to use).
CHIPS: dict[str, dict[str, frozenset[int]]] = {
    "esp32": {"pins": frozenset(range(0, 40)), "flash": frozenset(range(6, 12))},
    "esp32s3": {"pins": frozenset([*range(0, 22), *range(26, 49)]), "flash": frozenset(range(26, 33))},
    "esp32c3": {"pins": frozenset(range(0, 22)), "flash": frozenset(range(12, 18))},
}


def platformio(project: str | Path = ".", env: str = "bench") -> dict[str, Any]:
    """A PlatformIO environment the bench builds once per session and merges into one flash image.

    Before building, the bench writes .esp-test-bench/include/esp_test_bench.h into
    the project (bench Wi-Fi, test CA); the environment puts it on its include path.
    """
    return {"kind": "platformio", "project": str(Path(project).resolve()), "env": env}


def image(flash: str | Path, elf: str | Path | None = None, chip: str = "esp32") -> dict[str, Any]:
    """A ready merged flash image and, for readable fault reports, the app's ELF."""
    spec: dict[str, Any] = {"kind": "image", "chip": chip, "flash": str(Path(flash).resolve())}
    if elf:
        spec["elf"] = str(Path(elf).resolve())
    return spec


class Description:
    """What a @bench function builds: the board, its parts and services."""

    def __init__(self) -> None:
        self.chip: str | None = None
        self.firmware: dict[str, Any] | None = None
        self.wifi_network: dict[str, str] | None = None
        self.engine = "esp-emu-wasm"
        self.models: dict[str, Any] = {"serial": Serial(), "board": Board()}

    # --- the calls a @bench function makes

    def board(self, chip: str, firmware: dict[str, Any]) -> None:
        """The board: its chip ("esp32", "esp32s3" or "esp32c3") and its firmware, platformio(...) or image(...)."""
        if self.firmware is not None:
            raise ValueError("one board per bench for now")
        if chip not in CHIPS:
            raise ValueError(f"board {chip!r}: the bench runs {', '.join(CHIPS)}")
        self.chip, self.firmware = chip, firmware

    def part(self, name: str, model: Part) -> None:
        """Wire a part to the board; tests reach it by `name`: `when.<name>.click()`."""
        self._name_free(name)
        chip = self.chip or "esp32"
        for pin in (*model.drives, *model.reads):
            if pin not in CHIPS[chip]["pins"]:
                raise ValueError(f"part {name}: the {chip} has no GPIO{pin}")
            if pin in CHIPS[chip]["flash"]:
                raise ValueError(f"part {name}: GPIO{pin} of the {chip} wires its SPI flash")
        for other_name, other in self.models.items():
            if isinstance(other, Part) and set(model.drives) & set(other.drives):
                raise ValueError(f"parts {other_name} and {name} both drive GPIO{sorted(set(model.drives) & set(other.drives))[0]}")
        if isinstance(model, Wasm):
            model.name = name
        self.models[name] = model

    def wifi(self, ssid: str, password: str) -> None:
        """The bench's access point. The firmware's test build gets it from esp_test_bench.h."""
        self.wifi_network = {"ssid": ssid, "password": password}

    def service(self, name: str, model: Service) -> None:
        """Put a server on the bench network; tests reach it by `name`: `given.<name>.respond(...)`."""
        self._name_free(name)
        for other_name, other in self.models.items():
            if isinstance(other, Service) and other.address == model.address:
                raise ValueError(f"services {other_name} and {name} are both at {model.address[0]}:{model.address[1]}")
        model.name = name
        self.models[name] = model

    def network(self, internet: bool = False) -> None:
        """The bench network. Only the bench's own services are on it; internet=True is not supported."""
        if internet:
            raise NotImplementedError("internet access from the bench is not supported")

    @property
    def test_ca(self) -> Any:
        """The project\'s test CA: the bench\'s servers get certificates from it, and the test build trusts it (ETB_CA_PEM)."""
        return TEST_CA

    @property
    def foreign_ca(self) -> Any:
        """A CA the firmware does not trust, for services it must refuse."""
        return FOREIGN_CA

    # --- for the runtime

    def _name_free(self, name: str) -> None:
        if not name.isidentifier() or name.startswith("_"):
            raise ValueError(f"{name!r} is not usable as bench.<name>")
        if name in self.models:
            raise ValueError(f"the bench already has {name!r}")

    def initial_inputs(self) -> dict[int, bool]:
        levels: dict[int, bool] = {}
        for model in self.models.values():
            if isinstance(model, Part):
                levels.update(model.initial_inputs())
        return levels

    def start_params(self) -> dict[str, Any]:
        if self.firmware is None:
            raise PhaseError("the bench has no board: call b.board(...) in the @bench function")
        params: dict[str, Any] = {
            "engine": self.engine,
            "firmware": self.firmware,
            "services": [m.spec() for m in self.models.values() if isinstance(m, Service)],
        }
        virtual = [m.spec() for m in self.models.values() if isinstance(m, Wasm)]
        if virtual:
            params["parts"] = virtual
        if self.wifi_network:
            params["wifi"] = self.wifi_network
        return params


def bench(fn: Callable[[Description], None]) -> Any:
    """Turn a bench description into a pytest fixture of the same name."""

    def fixture(request: pytest.FixtureRequest, bench_host: Host) -> Iterator[TestBench]:
        description = Description()
        fn(description)
        marker = request.node.get_closest_marker("multi_act")
        reason = None
        if marker is not None:
            reason = marker.kwargs.get("reason")
            if not reason:
                raise PhaseError('@multi_act needs a reason: @multi_act(reason="...")')
        run = Run(bench_host, description, reason)
        run.test_dir = Path(request.node.path).parent
        try:
            yield TestBench(run)
            if not getattr(request.node, "_etb_failed", False):
                run.finish()
        finally:
            if run.booted:
                bench_host.call("close")

    fixture._etb_bench = True  # type: ignore[attr-defined]  # for the plugin's source checks
    fixture.__doc__ = fn.__doc__
    return pytest.fixture(name=fn.__name__)(fixture)


def multi_act(reason: str) -> Any:
    """Allow several Act / Assert pairs in one test; the reason shows in the report."""
    if not reason or not reason.strip():
        raise PhaseError('@multi_act needs a reason: @multi_act(reason="...")')
    return pytest.mark.multi_act(reason=reason)
