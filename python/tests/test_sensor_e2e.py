"""Spike: the power sensor firmware, end to end, through the Python layer.

Needs a test build of the sensor (test CA, URL https://10.0.2.1:8443/sensor,
Wi-Fi poc-ssid) and its test certificates in $SENSOR_POC; skipped otherwise.
The firmware is not part of this repository.

TLS is negotiated as with the real server (ECDHE), so the handshake takes a
few milliseconds more or less each run; timing checks allow for that.
"""

import json
import os
from pathlib import Path

import pytest

from esp_test_bench import Firmware, HttpService, http_request

SCRATCH = Path("/private/tmp/claude-501/s/229031235168/scratchpad")
POC = Path(os.environ.get("SENSOR_POC", SCRATCH / "espemu/poc"))
MAINS_PIN = 27

pytestmark = pytest.mark.skipif(not (POC / "merged.bin").exists(), reason="no sensor test build")


@pytest.fixture
def sensor(bench):
    bench.start(
        Firmware(flash=POC / "merged.bin", elf=POC / "fw/.pio/build/esp32dev/firmware.elf"),
        wifi=("poc-ssid", "poc-password"),
        services=[HttpService(
            name="power-server", ip="10.0.2.1", port=8443,
            tls={"cert": POC / "certs/server.pem", "key": POC / "certs/server.key"},
            routes={"POST /sensor": {"body": '{"ok":true}', "content_type": "application/json"}},
        )],
    )
    return bench


def test_power_cut_is_reported_after_the_debounce(sensor):
    with sensor.arrange():
        sensor.set_pin(MAINS_PIN, True)
        sensor.run_until(http_request(path="/sensor", body_json={"mains": True}), seconds=30)

    with sensor.act():
        cut_at = sensor.now()
        sensor.set_pin(MAINS_PIN, False)

    with sensor.assert_():
        report = sensor.run_until(http_request(path="/sensor", body_json={"mains": False}), seconds=5)
        # 2 s debounce, then an HTTPS POST: about 1 s on the emulated chip.
        delay = report["at"] / 1e6 - cut_at
        assert 2.0 < delay < 3.5, f"reported {delay:.3f} s after the cut"
        assert json.loads(report["body"])["source"]


def test_a_flicker_shorter_than_the_debounce_is_not_reported(sensor):
    with sensor.arrange():
        sensor.set_pin(MAINS_PIN, True)
        sensor.run_until(http_request(path="/sensor", body_json={"mains": True}), seconds=30)

    with sensor.act():
        sensor.set_pin(MAINS_PIN, False)
        sensor.run(0.5)
        sensor.set_pin(MAINS_PIN, True)
        since = sensor.now()

    with sensor.assert_():
        sensor.run(5)
        reports = [r for r in sensor.recording(since_s=since)
                   if r["kind"] == "http_request" and json.loads(r["body"])["mains"] is False]
        assert reports == []
