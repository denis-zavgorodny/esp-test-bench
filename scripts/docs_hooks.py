"""MkDocs hook: builds the API reference from the code, so it cannot drift from it.

A page asks for a table with a marker on a line of its own, e.g.
`<!-- api: parts.Button -->`, `<!-- api: phases -->` or `<!-- api: bench -->`.
Each part and service lists what it offers in each phase: a method named
`act_click` is `when.<name>.click(...)` in a test.
"""

from __future__ import annotations

import inspect
import re
from typing import Any

from esp_test_bench import description, parts, pictures, runtime, services

PHASES = (("arrange", "given"), ("act", "when"), ("assert", "then"))
MARKER = re.compile(r"^<!-- api: ([\w.]+) -->$", re.M)


def _signature(function: Any, skip: int) -> str:
    params = list(inspect.signature(function).parameters.values())[skip:]
    shown = []
    for p in params:
        if p.default is inspect.Parameter.empty:
            shown.append(p.name)
        else:
            shown.append(f"{p.name}={p.default!r}")
    return ", ".join(shown)


def _doc(function: Any) -> str:
    text = inspect.getdoc(function) or ""
    first = text.split("\n\n")[0].replace("\n", " ").strip()
    return first.replace("|", "\\|")


def _model(cls: Any, name: str) -> str:
    rows = ["| Phase | Call | What it does |", "| --- | --- | --- |"]
    for prefix, variable in PHASES:
        for attr in sorted(a for a in dir(cls) if a.startswith(f"{prefix}_")):
            function = getattr(cls, attr)
            if not callable(function):
                continue
            member = attr.split("_", 1)[1]
            call = f"`{variable}.{name}.{member}({_signature(function, 2)})`"
            rows.append(f"| {prefix.capitalize()} | {call} | {_doc(function)} |")
    return "\n".join(rows)


def _phases() -> str:
    rows = ["| Call | What it does |", "| --- | --- |"]
    for cls, variable in ((runtime.Given, "given"), (runtime.When, "when"), (runtime.Then, "then")):
        for attr, function in sorted(vars(cls).items()):
            if attr.startswith("_") or not callable(function):
                continue
            rows.append(f"| `{variable}.{attr}({_signature(function, 1)})` | {_doc(function)} |")
    return "\n".join(rows)


def _bench() -> str:
    rows = ["| Call | What it does |", "| --- | --- |"]
    for attr, member in sorted(vars(description.Description).items()):
        if attr.startswith("_") or attr in ("start_params", "initial_inputs"):
            continue
        if isinstance(member, property):
            rows.append(f"| `b.{attr}` | {_doc(member.fget)} |")
        elif callable(member):
            rows.append(f"| `b.{attr}({_signature(member, 1)})` | {_doc(member)} |")
    for function in (description.platformio, description.image, description.multi_act):
        rows.append(f"| `{function.__name__}({_signature(function, 0)})` | {_doc(function)} |")
    return "\n".join(rows)


def _checks(cls: Any, how: str) -> str:
    rows = ["| Call | What it does |", "| --- | --- |"]
    for attr, function in sorted(vars(cls).items()):
        if not attr.startswith("_") and callable(function):
            rows.append(f"| `{how}.{attr}({_signature(function, 1)})` | {_doc(function)} |")
    return "\n".join(rows)


def table(what: str) -> str:
    if what == "phases":
        return _phases()
    if what == "bench":
        return _bench()
    if what == "parts.Pattern":
        return _checks(parts.Pattern, 'then.led.pattern(over="4s")')
    if what == "pictures.Picture":
        return _checks(pictures.Picture, "then.screen.picture()")
    if what == "services.Gaps":
        return _checks(services.Gaps, 'then.api.gaps("/path")')
    module, cls = what.split(".")
    names = {"Button": "button", "Led": "led", "DigitalSource": "sensor", "Serial": "serial",
             "Board": "board", "Https": "api", "Ntp": "ntp", "Mqtt": "broker",
             "Wasm": "device", "Potentiometer": "knob", "Dht22": "air", "Ssd1306": "screen",
             "Sht31": "air", "Servo": "servo", "Ws2812": "strip", "Encoder": "knob"}
    return _model(getattr({"parts": parts, "services": services}[module], cls), names[cls])


def on_page_markdown(markdown: str, **_: Any) -> str:
    return MARKER.sub(lambda m: table(m.group(1)), markdown)
