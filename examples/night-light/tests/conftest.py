from pathlib import Path

from esp_test_bench import bench, parts, platformio, services

PROJECT = Path(__file__).resolve().parents[1]


@bench
def device(b):
    """The night light: a lamp on GPIO2, and the time server it asks."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("lamp", parts.Led(pin=2))
    b.service("ntp", services.Ntp("pool.ntp.org"))
    b.network(internet=False)
