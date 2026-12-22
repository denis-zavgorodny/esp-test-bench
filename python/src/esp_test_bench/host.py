"""The bridge to the Node.js bench host: JSON-RPC 2.0 over the host's stdin and stdout.

The step loop, the engine and the services all run in the host; this side
sends phase commands and reads the recording, a few dozen messages a test.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any

PACKAGE_DIR = Path(__file__).resolve().parent
#: In an installed package: the host compiled to JavaScript, with the default engine.
BUNDLED_HOST = PACKAGE_DIR / "_node" / "node_modules" / "@esp-test-bench" / "core" / "src" / "host.js"
#: In the repository (python/src/esp_test_bench): the TypeScript sources, run directly.
SOURCE_HOST = PACKAGE_DIR.parents[2] / "packages" / "core" / "src" / "host.ts"


def host_script() -> Path:
    """The host the bench runs: $ESP_TEST_BENCH_HOST, the bundled one, or the repository's sources."""
    override = os.environ.get("ESP_TEST_BENCH_HOST")
    if override:
        return Path(override)
    if BUNDLED_HOST.exists():
        return BUNDLED_HOST
    if SOURCE_HOST.exists():
        return SOURCE_HOST
    raise FileNotFoundError(f"the bench host is missing: neither {BUNDLED_HOST} nor {SOURCE_HOST} exists; "
                            "reinstall esp-test-bench")


class HostError(Exception):
    """The host refused a request."""

    def __init__(self, message: str, kind: str = "Error"):
        super().__init__(message)
        self.kind = kind


class BenchTimeout(HostError):
    """What the test waited for did not happen in the emulated time it allowed."""


class FirmwareFault(Exception):
    """The firmware stopped on a fault (panic, abort, CPU exception); time cannot move on.

    `report` is the engine's fault report, with the backtrace when the ELF was given.
    """

    def __init__(self, message: str, report: str = "", at_us: int = 0):
        super().__init__(message)
        self.report = report
        self.at_us = at_us


class Host:
    """One Node.js host process; it runs at most one bench at a time."""

    def __init__(self, node: str | None = None, script: Path | None = None):
        script = script or host_script()
        node = node or os.environ.get("ESP_TEST_BENCH_NODE") or shutil.which("node")
        if not node:
            raise HostError("Node.js 22.18+ is needed to run the bench host; set ESP_TEST_BENCH_NODE")
        env = dict(os.environ)
        # Workers of one pytest-xdist run share one firmware build (see buildPlatformio).
        run_id = os.environ.get("PYTEST_XDIST_TESTRUNUID")
        if run_id and "ESP_TEST_BENCH_RUN_ID" not in env:
            env["ESP_TEST_BENCH_RUN_ID"] = run_id
        self._process = subprocess.Popen(
            [node, str(script)],
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self._next_id = 0
        self._stderr: list[str] = []
        threading.Thread(target=self._drain_stderr, daemon=True).start()

    def _drain_stderr(self) -> None:
        assert self._process.stderr
        for line in self._process.stderr:
            self._stderr.append(line)

    def call(self, method: str, **params: Any) -> Any:
        assert self._process.stdin and self._process.stdout
        self._next_id += 1
        request = {"jsonrpc": "2.0", "id": self._next_id, "method": method, "params": params}
        try:
            self._process.stdin.write(json.dumps(request) + "\n")
            self._process.stdin.flush()
        except BrokenPipeError:
            raise HostError("the bench host exited:\n" + "".join(self._stderr[-20:])) from None
        line = self._process.stdout.readline()
        if not line:
            raise HostError("the bench host exited:\n" + "".join(self._stderr[-20:]))
        response = json.loads(line)
        if response.get("id") != self._next_id:
            raise HostError(f"out-of-order response: {line.strip()}")
        if "error" in response:
            error = response["error"]
            data = error.get("data") or {}
            kind = data.get("type", "Error")
            if kind == "FirmwareFault":
                raise FirmwareFault(error.get("message", "the firmware faulted"), data.get("report", ""),
                                    data.get("at", 0))
            cls = BenchTimeout if kind == "BenchTimeout" else HostError
            raise cls(error.get("message", "host error"), kind)
        return response.get("result")

    def close(self) -> None:
        if self._process.poll() is None:
            try:
                self.call("close")
            except HostError:
                pass
            assert self._process.stdin
            self._process.stdin.close()
            try:
                self._process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self._process.kill()

    def __enter__(self) -> Host:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()
