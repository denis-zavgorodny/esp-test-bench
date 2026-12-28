"""What a failing test leaves behind: a timeline of the act and the raw recording.

The timeline puts stimuli, pin edges, serial lines, requests and bench notes
on one emulated-time axis, relative to the start of the act, so a failure
shows what happened and not only which check failed. The artifacts (the
recording as JSON lines, the serial log, the timeline) go to a directory per
test, which JUnit reports link as a property.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .services import show_time

if TYPE_CHECKING:
    from .runtime import Run

CONTEXT_BEFORE_ACT = 6
MAX_LINES = 150


def _pin_names(run: Run) -> dict[int, str]:
    from .parts import Part

    names: dict[int, str] = {}
    for name, model in run.description.models.items():
        if isinstance(model, Part):
            for pin in (*model.drives, *model.reads):
                names[pin] = name
    return names


def _line(record: dict[str, Any], pins: dict[int, str]) -> str | None:
    kind = record["kind"]
    if kind == "uart":
        return f"serial    {record['line']}"
    if kind == "uart_in":
        return f"serial <- {record['text'].rstrip()!r}"
    if kind == "pin":
        name = pins.get(record["pin"], "pin")
        level = "high" if record["level"] else "low"
        who = "bench drives" if record["by"] == "bench" else "firmware sets"
        return f"{name:<9} {who} GPIO{record['pin']} {level}"
    if kind == "http_request":
        body = record["body"] if len(record["body"]) <= 80 else record["body"][:77] + "..."
        return f"{record['service']:<9} {record['method']} {record['path']} {body}"
    if kind == "tcp_open" and not record.get("accepted", True):
        return f"network   refused TCP to {record['ip']}:{record['port']} (no service there)"
    if kind == "dns":
        if not record["known"]:
            return f"dns       {record['name']}: no such name on the bench (no service has it)"
        if record["answer"] is not None:
            return f"dns       {record['name']} -> {record['answer']}"
        return None  # a known name asked for a record type it has none of, such as AAAA
    if kind == "ntp":
        answer = f"answered {show_time(record['time'])}" if record["time"] is not None else "no answer"
        return f"{record['service']:<9} asked for the time: {answer}"
    if kind == "part_add":
        wiring = ", ".join(f"{pin}=GPIO{gpio}" for pin, gpio in record["pins"].items())
        addr = f" at 0x{record['addr']:02X}" if record.get("addr") is not None else ""
        return f"{record['name']:<9} plugged in: {record['module']} on {wiring}{addr}"
    if kind == "part_input":
        return f"{record['name']:<9} {record['input']}"
    if kind.startswith("mqtt_"):
        return _mqtt_line(record)
    if kind == "tls_handshake_failed":
        return f"{record['service']:<9} TLS handshake broken off ({record['reason']})"
    if kind == "power":
        return f"board     power {'on' if record['on'] else 'off'}"
    if kind == "reset":
        return "board     reset button pressed"
    if kind == "note":
        return f"note      {record['text']}"
    if kind == "restart":
        return f"board     restart ({record['reason']})"
    if kind == "fault":
        return f"board     FAULT: {record['report'].splitlines()[0] if record['report'] else ''}"
    if kind == "phase":
        return f"--------- {record['phase']} ---------"
    return None  # engine diagnostics, TCP and UDP bookkeeping


_MQTT_CODES = {0: "accepted", 1: "refused: protocol version", 2: "refused: client id", 3: "refused: server unavailable",
               4: "refused: bad login", 5: "refused: not authorized"}


def _payload(record: dict[str, Any]) -> str:
    if record["payload"] is None:
        return f"0x{record.get('payload_hex', '')}"
    text = record["payload"]
    return repr(text if len(text) <= 60 else text[:57] + "...")


def _mqtt_line(record: dict[str, Any]) -> str | None:
    kind, service = record["kind"], f"{record['service']:<9}"
    flags = lambda r: f" (QoS {r['qos']}{', retained' if r['retain'] else ''})"  # noqa: E731
    if kind == "mqtt_connect":
        will = record["will"]
        will_text = f", will {will['topic']} {_payload(will)}" if will else ""
        return (f"{service} CONNECT {record['client_id']!r}, keep-alive {record['keepalive_s']} s{will_text}: "
                f"{_MQTT_CODES.get(record['return_code'], record['return_code'])}")
    if kind == "mqtt_publish":
        message = f"{record['topic']} {_payload(record)}{flags(record)}"
        if record["by"] == "firmware":
            return f"{service} <- {message}"
        if record["by"] == "will":
            return f"{service} sends the will of {record['client_id']!r}: {message}"
        return f"{service} bench publishes {message}"
    if kind == "mqtt_delivered":
        return f"{service} -> {record['client_id']!r}: {record['topic']} {_payload(record)}{flags(record)}"
    if kind == "mqtt_subscribe":
        granted = "refused" if record["granted"] == 0x80 else f"QoS {record['granted']}"
        return f"{service} {record['client_id']!r} subscribes to {record['filter']} ({granted})"
    if kind == "mqtt_unsubscribe":
        return f"{service} {record['client_id']!r} unsubscribes from {', '.join(record['filters'])}"
    if kind == "mqtt_disconnect":
        return f"{service} {record['client_id']!r} disconnected ({record['reason']})"
    if kind == "mqtt_ping":
        return f"{service} ping from {record['client_id']!r}"
    if kind == "mqtt_protocol_error":
        return f"{service} protocol error: {record['reason']}"
    return None


def timeline(run: Run, records: list[dict[str, Any]]) -> str:
    pins = _pin_names(run)
    shown = [(r, _line(r, pins)) for r in records]
    shown = [(r, text) for r, text in shown if text]
    if "act" in run.seen:
        reference = run.act_start_us
        start = next((i for i, (r, _) in enumerate(shown) if r["at"] >= reference), len(shown))
        shown = shown[max(0, start - CONTEXT_BEFORE_ACT):]
        header = f"times relative to the start of the act ({reference / 1e6:.3f} s emulated)"
    else:
        reference = 0
        shown = shown[-MAX_LINES:]
        header = "times since power-on (the test failed before its act)"
    cut = len(shown) > MAX_LINES
    shown = shown[:MAX_LINES]
    lines = [header]
    lines += [f"{(r['at'] - reference) / 1e6:+10.3f} s  {text}" for r, text in shown]
    if cut:
        lines.append(f"... cut at {MAX_LINES} lines; the whole recording is in the artifacts")
    return "\n".join(lines)


def write_artifacts(root: Path, nodeid: str, run: Run, records: list[dict[str, Any]], text: str) -> Path:
    bench_dir = root / ".esp-test-bench"
    directory = bench_dir / "reports" / re.sub(r"[^A-Za-z0-9_.-]+", "_", nodeid).strip("_")
    directory.mkdir(parents=True, exist_ok=True)
    ignore = bench_dir / ".gitignore"
    if not ignore.exists():
        ignore.write_text("# Generated by esp-test-bench.\n*\n")
    with open(directory / "recording.jsonl", "w") as out:
        for record in records:
            out.write(json.dumps(record) + "\n")
    with open(directory / "serial.log", "w") as out:
        for record in records:
            if record["kind"] == "uart":
                out.write(f"{record['at'] / 1e6:12.6f}  {record['line']}\n")
    (directory / "timeline.txt").write_text(text + "\n")
    return directory
