from pathlib import Path

from esp_test_bench import bench, parts, platformio, services

PROJECT = Path(__file__).resolve().parents[1]


@bench
def device(b):
    """The lamp on GPIO2, its button on GPIO4, and the MQTT broker it talks to over TLS."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("lamp", parts.Led(pin=2))
    b.part("button", parts.Button(pin=4))
    b.service("broker", services.Mqtt("mqtt.example.com", ca=b.test_ca, username="lamp", password="bench-password"))
    b.network(internet=False)
