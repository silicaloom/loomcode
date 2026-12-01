from __future__ import annotations

import json

from loom.protocol import Event, encode
from loom.rules import decide


def test_decide_allows_session_start() -> None:
    assert decide(Event(kind="session_start", cwd="/p")).decision == "allow"


def test_decide_allows_every_event_without_a_view() -> None:
    for kind in ("human_prompt", "tool_call", "turn_end"):
        assert decide(Event(kind=kind, cwd="/p")).decision == "allow"


def test_decide_accepts_a_project_view() -> None:
    assert decide(Event(kind="session_start", cwd="/p"), object()).decision == "allow"


def test_decide_returns_a_serializable_allow_decision() -> None:
    decision = decide(Event(kind="turn_end", cwd="/p", final=True, usage={"input": 1}))
    assert json.loads(encode(decision)) == {"decision": "allow"}
