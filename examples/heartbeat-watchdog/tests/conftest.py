from pathlib import Path

from esp_test_bench import bench, platformio, services

PROJECT = Path(__file__).resolve().parents[1]


@bench
def device(b):
    """An ESP32 that sends a heartbeat to an HTTPS server on the bench network."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.service("api", services.Https("api.example.com", ca=b.test_ca))
    b.network(internet=False)
