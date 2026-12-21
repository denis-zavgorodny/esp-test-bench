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

# python/src/esp_test_bench/host.py -> repository root
REPO_ROOT = Path(__file__).resolve().parents[3]
HOST_SCRIPT = REPO_ROOT / "packages" / "core" / "src" / "host.ts"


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

    def __init__(self, node: str | None = None, script: Path = HOST_SCRIPT):
        node = node or os.environ.get("ESP_TEST_BENCH_NODE") or shutil.which("node")
        if not node:
            raise HostError("Node.js 22.18+ is needed to run the bench host; set ESP_TEST_BENCH_NODE")
        self._process = subprocess.Popen(
            [node, str(script)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            cwd=REPO_ROOT,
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
