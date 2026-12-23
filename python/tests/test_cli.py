"""esp-test-bench init: what it writes, what it leaves alone, what it refuses.

PlatformIO is faked: config and mcu stand in for `pio project config` and
`pio boards`. CI runs the real command on a fresh project (from the wheel).
"""

from pathlib import Path

import pytest

from esp_test_bench.cli import InitError, apply, plan_init

INI = """[platformio]
default_envs = dev

[env:dev]
platform = espressif32@6.9.0
board = esp32dev
framework = arduino
"""


def project(tmp_path: Path, ini: str = INI) -> Path:
    (tmp_path / "platformio.ini").write_text(ini)
    return tmp_path


def config(envs: dict[str, str], default: list[str] | None = None, bench: bool = False):
    sections = {f"env:{name}": {"platform": "espressif32@6.9.0", "board": board} for name, board in envs.items()}
    if default:
        sections["platformio"] = {"default_envs": default}
    if bench:
        sections["env:bench"] = {"platform": "espressif32@6.9.0", "board": "esp32dev"}
    return lambda _project: sections


MCUS = {"esp32dev": "ESP32", "esp32-s3-devkitc-1": "ESP32S3", "esp32-c3-devkitm-1": "ESP32C3",
        "esp32-c6-devkitc-1": "ESP32C6"}


def mcu(board, _project):
    return MCUS.get(board)


def init(tmp_path, cfg=None, **options):
    return plan_init(tmp_path, config=cfg or config({"dev": "esp32dev"}), mcu=mcu, version="9.9.9", **options)


def test_init_writes_the_test_build_the_ignore_the_bench_and_a_first_test(tmp_path):
    plan = init(project(tmp_path))
    apply(plan)
    ini = (tmp_path / "platformio.ini").read_text()
    assert ini.startswith(INI)
    assert "[env:bench]\n" in ini and "extends = env:dev" in ini
    assert "${env:dev.build_flags}\n    -D BENCH_BUILD\n    -I .esp-test-bench/include" in ini
    assert ".esp-test-bench/" in (tmp_path / ".gitignore").read_text().splitlines()
    conftest = (tmp_path / "tests/conftest.py").read_text()
    assert "parents[1]" in conftest and 'platformio(PROJECT, env="bench")' in conftest
    assert "then.board.never_restarted()" in (tmp_path / "tests/test_boot.py").read_text()
    assert not (tmp_path / ".github").exists()


def test_init_twice_changes_nothing_the_second_time(tmp_path):
    apply(init(project(tmp_path)))
    before = {p: p.read_text() for p in tmp_path.rglob("*") if p.is_file()}
    plan = init(tmp_path, config({"dev": "esp32dev"}, bench=True))
    assert plan.writes == {}
    assert all(note.startswith("kept") for note in plan.notes)
    apply(plan)
    assert {p: p.read_text() for p in tmp_path.rglob("*") if p.is_file()} == before


def test_init_keeps_what_is_there(tmp_path):
    project(tmp_path)
    (tmp_path / ".gitignore").write_text(".pio")  # no newline at the end
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests/conftest.py").write_text("# mine\n")
    apply(init(tmp_path))
    assert (tmp_path / ".gitignore").read_text().splitlines()[0] == ".pio"
    assert (tmp_path / "tests/conftest.py").read_text() == "# mine\n"
    assert (tmp_path / "tests/test_boot.py").exists()


def test_tests_in_a_nested_directory_find_the_project(tmp_path):
    apply(init(project(tmp_path), tests="test/e2e"))
    assert "parents[2]" in (tmp_path / "test/e2e/conftest.py").read_text()


def test_the_default_env_is_taken_before_the_first_one(tmp_path):
    plan = init(project(tmp_path), config({"a": "esp32dev", "b": "esp32dev"}, default=["b"]))
    assert plan.base_env == "b"


def test_a_board_the_bench_does_not_run_is_refused(tmp_path):
    with pytest.raises(InitError, match=r"'esp32-c6-devkitc-1' \(ESP32C6\).*--env"):
        init(project(tmp_path), config({"c6": "esp32-c6-devkitc-1"}))


@pytest.mark.parametrize("board, chip", [("esp32-s3-devkitc-1", "esp32s3"), ("esp32-c3-devkitm-1", "esp32c3")])
def test_the_bench_declares_the_projects_chip(tmp_path, board, chip):
    apply(init(project(tmp_path), config({"dev": board})))
    assert f'b.board("{chip}", ' in (tmp_path / "tests/conftest.py").read_text()


def test_an_unknown_env_is_refused_with_the_ones_there_are(tmp_path):
    with pytest.raises(InitError, match=r"no \[env:prod\]; it has dev"):
        init(project(tmp_path), env="prod")


def test_no_platformio_project_is_refused(tmp_path):
    with pytest.raises(InitError, match="no platformio.ini"):
        init(tmp_path)


def test_ci_puts_the_workflow_at_the_repository_root(tmp_path):
    (tmp_path / ".git").mkdir()
    fw = tmp_path / "firmware"
    fw.mkdir()
    apply(init(project(fw), ci=True))
    workflow = (tmp_path / ".github/workflows/esp-test-bench.yml").read_text()
    assert "working-directory: firmware" in workflow
    assert "hashFiles('firmware/platformio.ini')" in workflow
    assert 'pip install platformio "esp-test-bench[parallel]==9.9.9"' in workflow
    assert "pytest -n auto tests" in workflow
    assert "path: firmware/.esp-test-bench/reports/" in workflow
