"""Durations as tests write them."""

import pytest

from esp_test_bench.durations import micros, seconds


@pytest.mark.parametrize("text, value", [
    ("200ms", 0.2), ("3s", 3), ("1.5 s", 1.5), ("500us", 0.0005), ("10µs", 0.00001),
    ("2min", 120), ("16m", 960), ("1h", 3600),
    ("1m30s", 90), ("15min5s", 905), ("1h 2m 3.5s", 3723.5), ("2s500ms", 2.5),
    (2, 2), (0.25, 0.25),
])
def test_a_duration_is_read_in_its_units(text, value):
    assert seconds(text) == pytest.approx(value)


def test_m_is_minutes_and_ms_is_milliseconds():
    assert micros("5m") == 300_000_000
    assert micros("5ms") == 5_000


@pytest.mark.parametrize("text, error", [
    ("16", "write it like"), ("1.5", "write it like"), ("m", "write it like"), ("2 mins", "write it like"),
    ("-1s", "write it like"), ("30s1m", "the largest first"), ("1m1m", "each unit once"),
    ("1m2min", "each unit once"),
])
def test_what_is_not_a_duration_is_refused(text, error):
    with pytest.raises(ValueError, match=error):
        seconds(text)


def test_a_negative_number_is_refused():
    with pytest.raises(ValueError, match="cannot be negative"):
        seconds(-1)
