"""Spike leftover: the power sensor firmware, end to end, in the agreed syntax.

Needs the PoC test build of the sensor and its certificates in $SENSOR_POC;
skipped otherwise. The framework's own end-to-end tests live in examples/.
"""

import os
from pathlib import Path

import pytest

from esp_test_bench import bench, image, parts, services

POC = Path(os.environ.get("SENSOR_POC", "/private/tmp/claude-501/s/229031235168/scratchpad/espemu/poc"))

pytestmark = pytest.mark.skipif(not (POC / "merged.bin").exists(), reason="no sensor test build")


@bench
def sensor_bench(b):
    b.board("esp32", firmware=image(POC / "merged.bin", elf=POC / "fw/.pio/build/esp32dev/firmware.elf"))
    b.wifi(ssid="poc-ssid", password="poc-password")
    b.part("mains", parts.DigitalSource(pin=27, level=1))
    b.part("led", parts.Led(pin=2))
    b.service("api", services.Https("10.0.2.1", port=8443,
                                    certificate=(POC / "certs/server.pem", POC / "certs/server.key")))


def test_outage_is_reported(sensor_bench):
    with sensor_bench.arrange() as given:
        given.api.respond("POST", "/sensor", status=200)
        given.boot(until=given.api.received("POST", "/sensor"))

    with sensor_bench.act() as when:
        when.mains.set(0)
        when.run_for("5s")

    with sensor_bench.assert_() as then:
        then.api.received("POST", "/sensor", json={"mains": False}, within="5s")


def test_glitch_under_2s_is_ignored(sensor_bench):
    with sensor_bench.arrange() as given:
        given.api.respond("POST", "/sensor", status=200)
        given.boot(until=given.api.received("POST", "/sensor"))

    with sensor_bench.act() as when:
        when.mains.set(0)
        when.run_for("1s")
        when.mains.set(1)
        when.run_for("5s")

    with sensor_bench.assert_() as then:
        then.api.never("POST", "/sensor", json={"mains": False})
