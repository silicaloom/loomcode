"""The shared bounded child-session boundary for review and explore (R14, R16)."""

from __future__ import annotations

import json
import subprocess
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

DEFAULT_TIMEOUT = 900
SUMMARY_CHAR_BUDGET = 2000
SUMMARY_LINE_BUDGET = 60


@dataclass(frozen=True)
class Result:
    """One child session's captured stream, exit status, and any start/timeout problem."""

    status: int
    stdout: str
    stderr: str
    problem: str = ""

    @property
    def text(self) -> str:
        return self.stdout

    @property
    def summary(self) -> str:
        return summary(self.stdout)


def _message_text(message: Mapping[str, Any]) -> str:
    content = message.get("content")
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    parts = [
        part.get("text")
        for part in content
        if isinstance(part, Mapping) and part.get("type") == "text"
    ]
    return "\n".join(part for part in parts if isinstance(part, str)).strip()


def _records(stream: str) -> list[Mapping[str, Any]]:
    records: list[Mapping[str, Any]] = []
    for line in stream.splitlines():
        text = line.strip()
        if not text:
            continue
        try:
            raw = json.loads(text)
        except ValueError:
            continue  # diagnostics on the stream never abort or corrupt the summary
        if isinstance(raw, Mapping):
            records.append(raw)
    return records


def summary(stream: str) -> str:
    """Only the child's final response: its structured summary or its plain text."""

    records = _records(stream)
    if not records:
        return stream.strip()
    for kind in ("turn_end", "agent_end"):
        for record in reversed(records):
            if record.get("type") != kind:
                continue
            if kind == "turn_end":
                message = record.get("message")
                text = _message_text(message) if isinstance(message, Mapping) else ""
            else:
                text = ""
                messages = record.get("messages")
                if isinstance(messages, list):
                    for item in reversed(messages):
                        if isinstance(item, Mapping) and item.get("role") == "assistant":
                            text = _message_text(item)
                            if text:
                                break
            if text:
                return text
    return ""


def messages_end(
    text: str, *, characters: int = SUMMARY_CHAR_BUDGET, lines: int = SUMMARY_LINE_BUDGET
) -> str:
    """Bound the child output kept by the caller: the end drops, never truncates, text."""

    kept = text
    if characters and len(kept) > characters:
        kept = kept[-characters:]
    if lines and len(kept.splitlines()) > lines:
        kept = "\n".join(kept.splitlines()[-lines:])
    return kept


def _usage_of(record: Mapping[str, Any]) -> Mapping[str, Any] | None:
    """The response usage, with a native `cost` object flattened to its numeric total."""

    message = record.get("message")
    messages = record.get("messages")
    final = (
        [item for item in messages if isinstance(item, Mapping) and item.get("role") == "assistant"]
        if isinstance(messages, list)
        else []
    )
    sources = [
        message.get("usage") if isinstance(message, Mapping) else None,
        record.get("usage"),
        *(item.get("usage") for item in final),
    ]
    for source in sources:
        if not isinstance(source, Mapping):
            continue
        cost = source.get("cost")
        if isinstance(cost, Mapping):
            reported = cost.get("total")
            if isinstance(reported, bool) or not isinstance(reported, (int, float)):
                return {key: value for key, value in source.items() if key != "cost"}
            return {**source, "cost": reported}
        return source
    return None


def usage_objects(stream: str) -> list[Mapping[str, Any]]:
    """One usage object per completed response, never a partial `message_update` fragment."""

    return [
        usage
        for record in _records(stream)
        if record.get("type") in ("turn_end", "agent_end")
        and (usage := _usage_of(record)) is not None
    ]


def run(argv: Sequence[str], *, input: str, cwd: str, timeout: int = DEFAULT_TIMEOUT) -> Result:
    """Spawn one child session, feeding it the prompt, and capture its JSONL stream."""

    try:
        result = subprocess.run(
            list(argv),
            cwd=cwd,
            input=input,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return Result(
            status=124, stdout="", stderr="", problem=f"the child did not finish in {timeout}s"
        )
    except OSError as error:
        return Result(status=127, stdout="", stderr="", problem=f"could not run: {error}")
    return Result(status=result.returncode, stdout=result.stdout, stderr=result.stderr)
