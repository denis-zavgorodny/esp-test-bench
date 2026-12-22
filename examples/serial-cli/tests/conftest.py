from pathlib import Path

from esp_test_bench import bench, parts, platformio

PROJECT = Path(__file__).resolve().parents[1]


@bench
def device(b):
    """An ESP32 with an LED on GPIO2, driven by commands on its serial port."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("led", parts.Led(pin=2))
