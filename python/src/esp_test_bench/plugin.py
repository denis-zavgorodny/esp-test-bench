"""pytest plugin: the `bench` fixture and the multi_act marker."""

from __future__ import annotations

from typing import Iterator

import pytest

from .bench import Bench
from .host import Host


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "multi_act: allow several Act phases in one test")


@pytest.fixture(scope="session")
def bench_host() -> Iterator[Host]:
    """One Node.js host for the session; each test gets a fresh bench in it."""
    with Host() as host:
        yield host


@pytest.fixture
def bench(request: pytest.FixtureRequest, bench_host: Host) -> Iterator[Bench]:
    bench = Bench(bench_host, multi_act=request.node.get_closest_marker("multi_act") is not None)
    try:
        yield bench
        if not getattr(request.node, "_etb_failed", False):
            bench.finish()
    finally:
        bench_host.call("close")


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item: pytest.Item, call: pytest.CallInfo[None]):
    report = yield
    if report.when == "call" and report.failed:
        item._etb_failed = True  # type: ignore[attr-defined]
    return report
