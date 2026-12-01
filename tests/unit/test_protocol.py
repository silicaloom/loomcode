from __future__ import annotations

import json

import pytest

from loom.protocol import (
    PROTOCOL_VERSION,
    Decision,
    Event,
    ProtocolError,
    decode_event,
    encode,
)

BASE = {"protocol": 1, "kind": "session_start", "cwd": "/project"}


def test_decode_session_start() -> None:
    event = decode_event(BASE)
    assert event == Event(kind="session_start", cwd="/project")


def test_decode_accepts_a_mapping() -> None:
    event = decode_event(
        {"protocol": 1, "kind": "human_prompt", "cwd": "/p", "text": "hi", "source": "rpc"}
    )
    assert event.text == "hi"
    assert event.source == "rpc"


def test_decode_human_prompt() -> None:
    event = decode_event(
        {
            "protocol": 1,
            "kind": "human_prompt",
            "cwd": "/p",
            "text": "approve",
            "source": "interactive",
        }
    )
    assert event == Event(kind="human_prompt", cwd="/p", text="approve", source="interactive")


@pytest.mark.parametrize("source", ["agent", "rpc"])
def test_decode_preserves_other_prompt_sources(source: str) -> None:
    event = decode_event(
        {"protocol": 1, "kind": "human_prompt", "cwd": "/p", "text": "x", "source": source}
    )
    assert event.source == source


def test_decode_tool_call() -> None:
    event = decode_event(
        {
            "protocol": 1,
            "kind": "tool_call",
            "cwd": "/p",
            "tool": "bash",
            "input": {"command": "git status"},
        }
    )
    assert event.tool == "bash"
    assert event.input == {"command": "git status"}


@pytest.mark.parametrize("final", [True, False])
def test_decode_turn_end(final: bool) -> None:
    event = decode_event({"protocol": 1, "kind": "turn_end", "cwd": "/p", "final": final})
    assert event.final is final
    assert event.usage is None


def test_decode_turn_end_usage() -> None:
    event = decode_event(
        {
            "protocol": 1,
            "kind": "turn_end",
            "cwd": "/p",
            "final": True,
            "usage": {"input": 10, "output": 2, "cacheRead": 100},
        }
    )
    assert event.usage == {"input": 10, "output": 2, "cacheRead": 100}


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        ("not json", "invalid JSON"),
        ({"protocol": 2, "kind": "session_start", "cwd": "/p"}, "unsupported protocol 2"),
        ({"kind": "session_start", "cwd": "/p"}, "unsupported protocol None"),
        ({"protocol": 1, "cwd": "/p"}, "kind must be a non-empty string"),
        ({"protocol": 1, "kind": "unknown", "cwd": "/p"}, "unknown event kind 'unknown'"),
        ({"protocol": 1, "kind": "session_start"}, "cwd must be a non-empty string"),
        ({"protocol": 1, "kind": "session_start", "cwd": ""}, "cwd must be a non-empty string"),
        ({"protocol": 1, "kind": "session_start", "cwd": 7}, "cwd must be a non-empty string"),
        ([], "event must be a JSON object"),
        (
            {"protocol": 1, "kind": "human_prompt", "cwd": "/p", "source": "interactive"},
            "text must be a non-empty string",
        ),
        (
            {"protocol": 1, "kind": "human_prompt", "cwd": "/p", "text": "x"},
            "source must be a non-empty string",
        ),
        (
            {"protocol": 1, "kind": "human_prompt", "cwd": "/p", "text": "x", "source": "web"},
            "unknown prompt source 'web'",
        ),
        (
            {"protocol": 1, "kind": "tool_call", "cwd": "/p", "input": {}},
            "tool must be a non-empty string",
        ),
        (
            {"protocol": 1, "kind": "tool_call", "cwd": "/p", "tool": "read", "input": {}},
            "unknown tool 'read'",
        ),
        (
            {"protocol": 1, "kind": "tool_call", "cwd": "/p", "tool": "bash"},
            "input must be a JSON object",
        ),
        (
            {"protocol": 1, "kind": "turn_end", "cwd": "/p"},
            "final must be a boolean",
        ),
        (
            {"protocol": 1, "kind": "turn_end", "cwd": "/p", "final": True, "usage": []},
            "usage must be a JSON object",
        ),
    ],
)
def test_decode_rejects_invalid_events(payload: object, message: str) -> None:
    """Test decode rejects invalid events (R16)."""
    with pytest.raises(ProtocolError) as raised:
        decode_event(payload)  # type: ignore[arg-type]
    assert message in str(raised.value)


def test_protocol_version_is_one() -> None:
    """Test protocol version is one (R16)."""
    assert PROTOCOL_VERSION == 1


def test_encode_allow() -> None:
    assert json.loads(encode(Decision("allow"))) == {"decision": "allow"}


def test_encode_allow_with_report() -> None:
    assert json.loads(encode(Decision("allow", report="table"))) == {
        "decision": "allow",
        "report": "table",
    }


def test_encode_block() -> None:
    body = json.loads(encode(Decision("block", reason="only the human approves", report="note")))
    assert body == {
        "decision": "block",
        "reason": "only the human approves",
        "report": "note",
    }


@pytest.mark.parametrize("kind", ["transform", "inject"])
def test_encode_text_decisions(kind: str) -> None:
    assert json.loads(encode(Decision(kind, text="payload", report="r"))) == {
        "decision": kind,
        "text": "payload",
        "report": "r",
    }


@pytest.mark.parametrize(
    ("decision", "message"),
    [
        (Decision("deny"), "unknown decision 'deny'"),
        (Decision("block"), "a block decision requires a reason"),
        (Decision("transform"), "a transform decision requires text"),
        (Decision("inject"), "a inject decision requires text"),
        (Decision("allow", reason="x"), "cannot carry a reason"),
        (Decision("allow", text="x"), "cannot carry text"),
        (Decision("block", reason="r", text="t"), "cannot carry text"),
        (Decision("transform", text="t", reason="r"), "cannot carry a reason"),
        (Decision("inject", text="t", reason="r"), "cannot carry a reason"),
    ],
)
def test_encode_rejects_invalid_decisions(decision: Decision, message: str) -> None:
    with pytest.raises(ProtocolError) as raised:
        encode(decision)
    assert message in str(raised.value)
