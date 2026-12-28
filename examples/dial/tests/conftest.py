from pathlib import Path

from esp_test_bench import bench, parts, platformio

PROJECT = Path(__file__).resolve().parents[1]


# --8<-- [start:bench]
@bench
def dial(b):
    """The dial: a rotary encoder, a servo and an LED strip, all virtual parts."""
    b.board("esp32", firmware=platformio(PROJECT, env="bench"))
    b.part("knob", parts.Encoder(clk=25, dt=26, sw=27))
    b.part("servo", parts.Servo(pin=13))
    b.part("strip", parts.Ws2812(pin=14))
# --8<-- [end:bench]
