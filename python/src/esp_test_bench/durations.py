"""Durations as tests write them: "200ms", "3s", "1.5 s", "2min", or a number of seconds."""

from __future__ import annotations

import re

_UNITS = {"us": 1e-6, "ms": 1e-3, "s": 1.0, "min": 60.0}
_PATTERN = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*(us|ms|s|min)\s*$")


def seconds(value: str | float | int) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if value < 0:
            raise ValueError(f"a duration cannot be negative: {value}")
        return float(value)
    match = _PATTERN.match(str(value))
    if not match:
        raise ValueError(f'not a duration: {value!r}; write it like "200ms", "3s" or "2min"')
    return float(match.group(1)) * _UNITS[match.group(2)]


def micros(value: str | float | int) -> int:
    return round(seconds(value) * 1_000_000)


def show(us: float) -> str:
    """Emulated microseconds as a short text: 1.234 s or 56 ms."""
    return f"{us / 1e6:.3f} s" if abs(us) >= 1e6 else f"{us / 1e3:.0f} ms"


def allowance(want_us: float, tolerance: str | float) -> float:
    """How far from `want_us` a measured value may be: "10%" of it, or a duration."""
    if isinstance(tolerance, str) and tolerance.strip().endswith("%"):
        return want_us * float(tolerance.strip()[:-1]) / 100
    return seconds(tolerance) * 1e6
