"""Conditions: what Arrange waits for in boot(until=...) and Act in run_until(...).

A condition is a record pattern the bench host matches in its step loop, so
waiting costs no bridge traffic per step.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Condition:
    pattern: dict[str, Any]
    description: str

    def __str__(self) -> str:
        return self.description


def serial_line(text: str, port: int = 0) -> Condition:
    return Condition({"kind": "uart", "port": port, "line": {"re": re.escape(text)}},
                     f"a serial line containing {text!r}")


def serial_line_matching(regex: str, port: int = 0) -> Condition:
    return Condition({"kind": "uart", "port": port, "line": {"re": regex}},
                     f"a serial line matching {regex!r}")


def http_request(service: str, method: str, path: str, json: Any = None) -> Condition:
    pattern: dict[str, Any] = {"kind": "http_request", "service": service, "method": method, "path": path}
    text = f"{method} {path}"
    if json is not None:
        pattern["body_json"] = json
        text += f" with {json!r}"
    return Condition(pattern, f"{service} receiving {text}")


def mqtt_connected(service: str, client_id: str | None = None) -> Condition:
    pattern: dict[str, Any] = {"kind": "mqtt_connect", "service": service, "return_code": 0}
    if client_id is not None:
        pattern["client_id"] = client_id
    who = f"{client_id!r}" if client_id is not None else "the firmware"
    return Condition(pattern, f"{who} connecting to {service}")


def mqtt_subscribed(service: str, filter: str) -> Condition:
    return Condition({"kind": "mqtt_subscribe", "service": service, "filter": filter},
                     f"the firmware subscribing to {filter!r} on {service}")


def mqtt_published(service: str, topic: str, payload: str | None = None) -> Condition:
    pattern: dict[str, Any] = {"kind": "mqtt_publish", "service": service, "by": "firmware", "topic": topic}
    text = f"{topic!r}"
    if payload is not None:
        pattern["payload"] = payload
        text += f" = {payload!r}"
    return Condition(pattern, f"the firmware publishing {text} on {service}")


def ntp_query(service: str) -> Condition:
    return Condition({"kind": "ntp", "service": service}, f"the firmware asking {service} for the time")
