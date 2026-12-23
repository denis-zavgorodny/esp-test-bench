"""The `esp-test-bench` command.

    esp-test-bench init [--project DIR] [--env NAME] [--tests DIR] [--ci] [--dry-run]

`init` sets a PlatformIO project up for end-to-end tests: a test build
(`[env:bench]`), `.esp-test-bench/` in `.gitignore`, a bench in
`<tests>/conftest.py`, a first test, and with `--ci` a GitHub Actions
workflow. It never overwrites: whatever is there already is left as it is.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from importlib import metadata
from pathlib import Path
from typing import Any, Callable

#: Boards' MCUs the default engine runs, as PlatformIO names them.
SUPPORTED_MCUS = {"ESP32", "ESP32S3", "ESP32C3"}
BENCH_ENV = "bench"

FIRMWARE_HINT = """\
In the firmware, take Wi-Fi and the CA from the bench in the test build:

    #ifdef BENCH_BUILD
    #include <esp_test_bench.h>
    #define WIFI_SSID ETB_WIFI_SSID
    #define WIFI_PASSWORD ETB_WIFI_PASSWORD
    static const char *const ROOT_CA = ETB_CA_PEM;  // signs the bench servers' certificates
    #else
    #include "secrets.h"
    #endif

and point its servers at the bench in [env:bench], by IPv4 address:

    -D REPORT_URL=\\"https://10.0.2.1/readings\\"
"""


class InitError(Exception):
    """The project cannot be set up as it is; the message says why and what to do."""


def pio_command() -> str:
    """PlatformIO's CLI, found as the bench finds it when it builds."""
    if os.environ.get("ESP_TEST_BENCH_PIO"):
        return os.environ["ESP_TEST_BENCH_PIO"]
    core = Path(os.environ.get("PLATFORMIO_CORE_DIR", Path.home() / ".platformio"))
    bundled = core / "penv" / ("Scripts/pio.exe" if os.name == "nt" else "bin/pio")
    if bundled.exists():
        return str(bundled)
    found = shutil.which("pio") or shutil.which("platformio")
    if not found:
        raise InitError("PlatformIO is not installed: pip install platformio")
    return found


def _pio_json(args: list[str], cwd: Path) -> Any:
    result = subprocess.run([pio_command(), *args, "--json-output"], cwd=cwd, capture_output=True, text=True)
    if result.returncode != 0:
        raise InitError(f"pio {' '.join(args)} failed:\n{result.stderr.strip() or result.stdout.strip()}")
    return json.loads(result.stdout)


def read_config(project: Path) -> dict[str, dict[str, Any]]:
    """platformio.ini as PlatformIO resolves it (extends, [env], interpolation), by section."""
    return {name: dict(options) for name, options in _pio_json(["project", "config"], project)}


def board_mcu(board: str, project: Path) -> str | None:
    for entry in _pio_json(["boards", board], project):
        if entry.get("id") == board:
            return entry.get("mcu")
    return None


@dataclass
class Plan:
    """What init does, step by step; `writes` holds the files and their new contents."""

    project: Path
    base_env: str
    notes: list[str] = field(default_factory=list)
    writes: dict[Path, str] = field(default_factory=dict)

    def write(self, path: Path, text: str, what: str) -> None:
        self.writes[path] = text
        self.notes.append(f"{'updated' if path.exists() else 'created'}  {self._rel(path)}  {what}")

    def skip(self, path: Path, why: str) -> None:
        self.notes.append(f"kept     {self._rel(path)}  {why}")

    def _rel(self, path: Path) -> str:
        return Path(os.path.relpath(path, self.project)).as_posix()


def choose_env(config: dict[str, dict[str, Any]], wanted: str | None) -> str:
    envs = [name[len("env:"):] for name in config if name.startswith("env:")]
    if wanted:
        if wanted not in envs:
            raise InitError(f"platformio.ini has no [env:{wanted}]; it has {', '.join(envs) or 'none'}")
        return wanted
    candidates = [e for e in envs if e != BENCH_ENV and "espressif32" in str(config[f"env:{e}"].get("platform", ""))]
    defaults = config.get("platformio", {}).get("default_envs") or []
    for env in defaults:
        if env in candidates:
            return env
    if not candidates:
        raise InitError("platformio.ini has no ESP32 environment (platform = espressif32)")
    return candidates[0]


def bench_env_block(base: str) -> str:
    return f"""
[env:{BENCH_ENV}]
; The test build for esp-test-bench. Before it builds this, the bench writes
; .esp-test-bench/include/esp_test_bench.h: its Wi-Fi network and test CA.
extends = env:{base}
build_flags =
    ${{env:{base}.build_flags}}
    -D BENCH_BUILD
    -I .esp-test-bench/include
"""


def conftest_text(depth: int, chip: str = "esp32") -> str:
    return f'''"""The bench for this project's end-to-end tests: https://github.com/denis-zavgorodny/esp-test-bench"""

from pathlib import Path

from esp_test_bench import bench, platformio

PROJECT = Path(__file__).resolve().parents[{depth}]


@bench
def device(b):
    """The board, as the tests see it."""
    b.board("{chip}", firmware=platformio(PROJECT, env="{BENCH_ENV}"))
    # What is wired to it (from esp_test_bench import parts):
    #   b.part("button", parts.Button(pin=4))
    #   b.part("led", parts.Led(pin=2))
    # The servers it talks to (from esp_test_bench import services), by the host
    # name the firmware already uses; the bench's DNS sends it to them:
    #   b.service("api", services.Https("api.example.com", ca=b.test_ca))
'''


FIRST_TEST = '''"""A first test: the firmware boots and keeps running. Add tests of what it does next to it."""


def test_the_firmware_boots_and_keeps_running(device):
    with device.arrange() as given:
        given.boot()

    with device.act() as when:
        when.run_for("10s")

    with device.assert_() as then:
        then.board.never_restarted()
'''


def workflow_text(project_dir: str, tests: str, version: str) -> str:
    where = "" if project_dir == "." else f"\n    defaults:\n      run:\n        working-directory: {project_dir}"
    prefix = "" if project_dir == "." else f"{project_dir}/"
    return f"""# End-to-end tests of the firmware on esp-test-bench.
name: esp-test-bench

on:
  push:
  pull_request:

jobs:
  e2e:
    runs-on: ubuntu-latest
    timeout-minutes: 30{where}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: "22"
      - uses: actions/setup-python@v7
        with:
          python-version: "3.12"
      - uses: actions/cache@v6
        with:
          path: ~/.platformio
          key: pio-${{{{ runner.os }}}}-${{{{ hashFiles('{prefix}platformio.ini') }}}}
          restore-keys: pio-${{{{ runner.os }}}}-
      - run: pip install platformio "esp-test-bench[parallel]=={version}"
      - run: pytest -n auto {tests}
      - uses: actions/upload-artifact@v7
        if: failure()
        with:
          name: esp-test-bench-reports
          path: {prefix}.esp-test-bench/reports/
          if-no-files-found: ignore
"""


def git_root(start: Path) -> Path | None:
    for directory in (start, *start.parents):
        if (directory / ".git").exists():
            return directory
    return None


def plan_init(project: Path, env: str | None = None, tests: str = "tests", ci: bool = False,
              config: Callable[[Path], dict[str, dict[str, Any]]] = read_config,
              mcu: Callable[[str, Path], str | None] = board_mcu,
              version: str | None = None) -> Plan:
    project = project.resolve()
    ini = project / "platformio.ini"
    if not ini.exists():
        raise InitError(f"no platformio.ini in {project}: run this in a PlatformIO project, or give --project")
    sections = config(project)
    base = choose_env(sections, env)
    board = str(sections[f"env:{base}"].get("board", ""))
    chip = mcu(board, project) if board else None
    if chip not in SUPPORTED_MCUS:
        raise InitError(f"[env:{base}] is for board {board!r} ({chip or 'unknown MCU'}); esp-test-bench runs "
                        "the ESP32, ESP32-S3 and ESP32-C3. Give one of those environments with --env.")
    plan = Plan(project, base)

    if f"env:{BENCH_ENV}" in sections:
        plan.skip(ini, f"[env:{BENCH_ENV}] is there already")
    else:
        text = ini.read_text(encoding="utf-8")
        plan.write(ini, text.rstrip("\n") + "\n" + bench_env_block(base), f"[env:{BENCH_ENV}] extends [env:{base}]")

    gitignore = project / ".gitignore"
    existing = gitignore.read_text(encoding="utf-8") if gitignore.exists() else ""
    if any(line.strip().rstrip("/") in (".esp-test-bench", "/.esp-test-bench") for line in existing.splitlines()):
        plan.skip(gitignore, ".esp-test-bench/ is ignored already")
    else:
        sep = "" if not existing or existing.endswith("\n") else "\n"
        plan.write(gitignore, existing + sep + "# esp-test-bench: builds, reports, test-only keys\n.esp-test-bench/\n",
                   ".esp-test-bench/ (test-only keys)")

    tests_dir = project / tests
    depth = len(Path(tests).parts)
    conftest = tests_dir / "conftest.py"
    if conftest.exists():
        plan.skip(conftest, "exists, left as it is: the tests need a @bench fixture named device in it")
    else:
        plan.write(conftest, conftest_text(depth, chip.lower()), f"the bench: the {chip.lower()} and what is wired to it")
    first = tests_dir / "test_boot.py"
    if first.exists():
        plan.skip(first, "exists, left as it is")
    else:
        plan.write(first, FIRST_TEST, "a first test: it boots and keeps running")

    if ci:
        root = git_root(project) or project
        workflow = root / ".github" / "workflows" / "esp-test-bench.yml"
        if workflow.exists():
            plan.skip(workflow, "exists, left as it is")
        else:
            rel = project.relative_to(root).as_posix() or "."
            plan.write(workflow, workflow_text(rel, Path(tests).as_posix(), version or _version()),
                       "GitHub Actions: the tests on every push and pull request")
    return plan


def _version() -> str:
    try:
        return metadata.version("esp-test-bench")
    except metadata.PackageNotFoundError:
        return "0"


def apply(plan: Plan) -> None:
    for path, text in plan.writes.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="esp-test-bench", description="End-to-end tests for ESP32 firmware.")
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="set a PlatformIO project up for end-to-end tests",
                               description="Set a PlatformIO project up for end-to-end tests. Nothing is overwritten.")
    init.add_argument("--project", default=".", help="the PlatformIO project (default: the current directory)")
    init.add_argument("--env", help="the environment the test build extends (default: the first ESP32 one)")
    init.add_argument("--tests", default="tests", help="the directory for the tests (default: tests)")
    init.add_argument("--ci", action="store_true", help="also add a GitHub Actions workflow")
    init.add_argument("--dry-run", action="store_true", help="show what would change, change nothing")
    args = parser.parse_args(argv)

    try:
        plan = plan_init(Path(args.project), args.env, args.tests, args.ci)
    except InitError as error:
        print(f"esp-test-bench init: {error}", file=sys.stderr)
        return 1
    if not args.dry_run:
        apply(plan)
    print(("Would change (dry run):" if args.dry_run else "Done:") + "\n")
    for note in plan.notes:
        print(f"  {note}")
    print("\n" + FIRMWARE_HINT)
    tests = Path(args.tests).as_posix()
    print(f"Then run the tests:\n\n    pytest -n auto {tests}    # -n needs esp-test-bench[parallel]; "
          f"else: pytest {tests}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
