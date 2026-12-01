"""The versioned JSON seam between a harness and the core."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

PROTOCOL_VERSION = 1

KINDS = ("session_start", "human_prompt", "tool_call", "turn_end")
TOOLS = ("edit", "write", "bash")
SOURCES = ("interactive", "agent", "rpc")
DECISIONS = ("allow", "block", "transform", "inject")


class ProtocolError(Exception):
    """An event or decision does not satisfy the `protocol: 1` schema."""


@dataclass(frozen=True)
class Event:
    kind: str
    cwd: str
    text: str | None = None
    source: str | None = None
    tool: str | None = None
    input: Mapping[str, Any] | None = None
    final: bool | None = None
    usage: Mapping[str, Any] | None = None


@dataclass(frozen=True)
class Decision:
    decision: str
    reason: str | None = None
    text: str | None = None
    report: str | None = None


def _require_object(value: Any, label: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ProtocolError(f"{label} must be a JSON object")
    return value


def _require_string(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value:
        raise ProtocolError(f"{label} must be a non-empty string")
    return value


def decode_event(payload: str | Mapping[str, Any]) -> Event:
    """Decode exactly one `protocol: 1` event, rejecting anything else loudly."""

    if isinstance(payload, str):
        try:
            raw: Any = json.loads(payload)
        except ValueError as error:
            raise ProtocolError(f"invalid JSON: {error}") from None
    else:
        raw = payload
    document = _require_object(raw, "event")

    version = document.get("protocol")
    if version != PROTOCOL_VERSION:
        raise ProtocolError(f"unsupported protocol {version!r}: expected {PROTOCOL_VERSION}")

    kind = _require_string(document.get("kind"), "kind")
    if kind not in KINDS:
        raise ProtocolError(f"unknown event kind '{kind}'")
    cwd = _require_string(document.get("cwd"), "cwd")

    if kind == "human_prompt":
        text = _require_string(document.get("text"), "text")
        source = _require_string(document.get("source"), "source")
        if source not in SOURCES:
            raise ProtocolError(f"unknown prompt source '{source}'")
        return Event(kind=kind, cwd=cwd, text=text, source=source)

    if kind == "tool_call":
        tool = _require_string(document.get("tool"), "tool")
        if tool not in TOOLS:
            raise ProtocolError(f"unknown tool '{tool}'")
        tool_input = _require_object(document.get("input"), "input")
        return Event(kind=kind, cwd=cwd, tool=tool, input=tool_input)

    if kind == "turn_end":
        final = document.get("final")
        if not isinstance(final, bool):
            raise ProtocolError("final must be a boolean")
        usage = document.get("usage")
        if usage is not None:
            usage = _require_object(usage, "usage")
        return Event(kind=kind, cwd=cwd, final=final, usage=usage)

    return Event(kind=kind, cwd=cwd)


def encode(decision: Decision) -> str:
    """Serialize one decision, omitting fields that carry no information."""

    if decision.decision not in DECISIONS:
        raise ProtocolError(f"unknown decision '{decision.decision}'")
    if decision.decision == "block" and not decision.reason:
        raise ProtocolError("a block decision requires a reason")
    if decision.decision in ("transform", "inject") and not decision.text:
        raise ProtocolError(f"a {decision.decision} decision requires text")
    if decision.decision != "block" and decision.reason is not None:
        raise ProtocolError(f"decision '{decision.decision}' cannot carry a reason")
    if decision.decision not in ("transform", "inject") and decision.text is not None:
        raise ProtocolError(f"decision '{decision.decision}' cannot carry text")

    body: dict[str, Any] = {"decision": decision.decision}
    if decision.reason is not None:
        body["reason"] = decision.reason
    if decision.text is not None:
        body["text"] = decision.text
    if decision.report is not None:
        body["report"] = decision.report
    return json.dumps(body, ensure_ascii=False, sort_keys=True)
