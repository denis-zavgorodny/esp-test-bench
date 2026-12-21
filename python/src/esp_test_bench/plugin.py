"""pytest plugin: the session's bench host and the multi_act marker; benches come from @bench."""

from __future__ import annotations

from typing import Iterator

import pytest

from .host import Host


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "multi_act(reason): allow several Act / Assert pairs in one test")


@pytest.fixture(scope="session")
def bench_host() -> Iterator[Host]:
    """One Node.js host for the session; each test gets a fresh bench in it."""
    with Host() as host:
        yield host


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item: pytest.Item, call: pytest.CallInfo[None]):
    report = yield
    if report.when == "call" and report.failed:
        item._etb_failed = True  # type: ignore[attr-defined]
    return report
