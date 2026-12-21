"""A firmware fault on the real engine reaches Python as FirmwareFault, with its report.

Uses the host directly: a test that expects a fault has no Act / Assert of its own.
"""

from pathlib import Path

import pytest

from esp_test_bench import FirmwareFault, platformio

PROBE = Path(__file__).resolve().parents[2] / "packages/conformance/firmware/etb-probe"


def test_abort_in_the_firmware_raises_firmware_fault(bench_host):
    bench_host.call("start", firmware=platformio(PROBE, env="esp32"))
    try:
        bench_host.call("run_until", match={"kind": "uart", "line": {"re": "^ETB boot"}}, timeout_us=3_000_000)
        bench_host.call("uart_write", text="panic\n")
        with pytest.raises(FirmwareFault) as fault:
            bench_host.call("run", us=1_000_000)
        assert fault.value.report
        assert 0 < fault.value.at_us < 2_000_000
        # Time cannot move on after a fault.
        with pytest.raises(FirmwareFault):
            bench_host.call("run_until", match={"kind": "uart"}, timeout_us=1_000_000)
    finally:
        bench_host.call("close")
