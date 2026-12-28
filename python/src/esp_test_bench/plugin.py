"""pytest plugin: the session's bench host, the multi_act marker, the source
checks of AAA tests, and the timeline of a failing test. Benches come from @bench."""

from __future__ import annotations

from typing import Iterator

import pytest

from . import parts
from .host import Host
from .report import timeline, write_artifacts
from .runtime import ArrangeError, PhaseError, TestBench
from .static_check import check_function


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.getgroup("esp-test-bench").addoption(
        "--etb-update-snapshots", action="store_true",
        help="write screen snapshots from what the screens show, instead of comparing")


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "multi_act(reason): allow several Act / Assert pairs in one test")
    parts.UPDATE_SNAPSHOTS = bool(config.getoption("--etb-update-snapshots", default=False))


@pytest.fixture(scope="session")
def bench_host() -> Iterator[Host]:
    """One Node.js host for the session; each test gets a fresh bench in it."""
    with Host() as host:
        yield host


def _bench_fixtures(item: pytest.Function) -> set[str]:
    names = set()
    for name, definitions in item._fixtureinfo.name2fixturedefs.items():
        if definitions and getattr(definitions[-1].func, "_etb_bench", False):
            names.add(name)
    return names & set(item._fixtureinfo.argnames)


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    """Reads every bench test's source; a test that breaks the AAA rules is rejected before it runs."""
    for item in items:
        if not isinstance(item, pytest.Function):
            continue
        benches = _bench_fixtures(item)
        if not benches:
            continue
        marker = item.get_closest_marker("multi_act")
        problems = check_function(item.function, benches, multi_act=marker is not None)
        if problems:
            item._etb_rejected = problems  # type: ignore[attr-defined]


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_setup(item: pytest.Item) -> None:
    problems = getattr(item, "_etb_rejected", None)
    if problems:
        raise PhaseError("rejected before running, the test breaks the Arrange / Act / Assert rules:\n"
                         + "\n".join(f"  {p}" for p in problems))


def _runs(item: pytest.Item):
    for value in getattr(item, "funcargs", {}).values():
        if isinstance(value, TestBench):
            yield object.__getattribute__(value, "_run")


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item: pytest.Item, call: pytest.CallInfo[None]):
    report = yield
    if report.when != "call" or not report.failed:
        return report
    item._etb_failed = True  # type: ignore[attr-defined]

    for run in _runs(item):
        if not run.booted:
            continue
        try:
            records = run.host.call("recording")
        except Exception:  # the host may be gone; the failure itself is what matters
            continue
        text = timeline(run, records)
        report.sections.append(("esp-test-bench timeline", text))
        directory = write_artifacts(item.config.rootpath, item.nodeid, run, records, text)
        report.user_properties.append(("esp_test_bench_artifacts", str(directory)))
        report.sections.append(("esp-test-bench artifacts", str(directory)))

    # Arrange could not get the board ready: a setup problem, reported as an error.
    if call.excinfo is not None and call.excinfo.errisinstance(ArrangeError):
        report.when = "setup"
    return report
