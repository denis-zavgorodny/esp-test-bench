from pathlib import Path

from esp_test_bench import bench, parts, platformio

PROJECT = Path(__file__).resolve().parents[1]


@bench
def device(b):
    """A bare ESP32: an LED on GPIO2, a button on GPIO4, no network."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("led", parts.Led(pin=2))
    b.part("button", parts.Button(pin=4))
