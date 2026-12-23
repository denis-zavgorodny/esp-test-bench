from pathlib import Path

from esp_test_bench import bench, parts, platformio, services

PROJECT = Path(__file__).resolve().parents[1]


@bench
def device(b):
    """The example board: a button on GPIO4, an LED on GPIO2, and the report server."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("button", parts.Button(pin=4))
    b.part("led", parts.Led(pin=2))
    b.service("api", services.Https("api.example.com", ca=b.test_ca))
    b.network(internet=False)


# --8<-- [start:untrusted]
@bench
def device_with_untrusted_server(b):
    """The same device, but the server's certificate comes from a CA the firmware does not trust."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("button", parts.Button(pin=4))
    b.part("led", parts.Led(pin=2))
    b.service("api", services.Https("api.example.com", ca=b.foreign_ca))
    b.network(internet=False)
# --8<-- [end:untrusted]
