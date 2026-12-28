from pathlib import Path

from esp_test_bench import bench, parts, platformio

PROJECT = Path(__file__).resolve().parents[1]


# --8<-- [start:bench]
@bench
def station(b):
    """The weather station: a DHT22, an OLED screen and a knob as virtual parts, and the alarm LED."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("air", parts.Dht22(pin=4))
    b.part("screen", parts.Ssd1306(sda=21, scl=22))
    b.part("knob", parts.Potentiometer(pin=34))
    b.part("alarm", parts.Led(pin=2))
# --8<-- [end:bench]
