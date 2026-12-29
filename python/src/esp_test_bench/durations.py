"""Durations as tests write them: "200ms", "3s", "1.5 s", "2min" or "2m", "1h", parts together
("1m30s", "15min5s"), or a number of seconds."""

from __future__ import annotations

import re

_UNITS = {"us": 1e-6, "µs": 1e-6, "ms": 1e-3, "s": 1.0, "min": 60.0, "m": 60.0, "h": 3600.0}
# One part: a number and its unit. "ms" and "min" are tried before "m", so "5ms" is never 5 minutes.
_PART = r"(\d+(?:\.\d+)?)\s*(us|µs|ms|min|m|s|h)"
_PATTERN = re.compile(rf"^\s*(?:{_PART}\s*)+$")
_PARTS = re.compile(_PART)


def seconds(value: str | float | int) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if value < 0:
            raise ValueError(f"a duration cannot be negative: {value}")
        return float(value)
    text = str(value)
    if not _PATTERN.match(text):
        raise ValueError(f'not a duration: {value!r}; write it like "200ms", "3s", "2min" or "1m30s"')
    parts = _PARTS.findall(text)
    units = [unit for _, unit in parts]
    if len(set(_UNITS[u] for u in units)) != len(units) or units != sorted(units, key=lambda u: -_UNITS[u]):
        raise ValueError(f'not a duration: {value!r}; give each unit once, the largest first: "1m30s"')
    return sum(float(number) * _UNITS[unit] for number, unit in parts)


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
