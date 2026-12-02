from __future__ import annotations

import json

import pytest

from loom.protocol import Event, encode
from loom.rules import decide


class FakeView:
    """A stand-in project view that records the approval write."""

    def __init__(
        self,
        *,
        approved: list[str] | None = None,
        statuses: dict[str, str | None] | None = None,
        attempts: dict[str, tuple[str, str | None]] | None = None,
    ) -> None:
        self.approved = approved or []
        self.statuses = statuses or {}
        self.attempts = attempts or {}
        self.approve_calls = 0

    def approve(self) -> list[str]:
        self.approve_calls += 1
        return list(self.approved)

    def status_or_none(self, path: str) -> str | None:
        return self.statuses.get(path)

    def attempted_status(self, tool: str, tool_input: dict) -> tuple[str, str | None] | None:
        del tool
        return self.attempts.get(tool_input.get("path"))


def prompt(text: str | None, source: str | None = "interactive") -> Event:
    return Event(kind="human_prompt", cwd="/p", text=text, source=source)


def tool_call(tool: str, **tool_input: object) -> Event:
    return Event(kind="tool_call", cwd="/p", tool=tool, input=tool_input)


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


@pytest.mark.parametrize("text", ["approve", " Approved ", "APPROVED.", "approve!", "approved?"])
def test_a_standalone_interactive_approval_transforms_and_approves(text: str) -> None:
    """Test a standalone interactive approval transforms and approves (R2)."""
    view = FakeView(approved=["docs/requirements.md", "docs/backlog.md"])
    decision = decide(prompt(text), view)
    notice = "[Loom] Approved: docs/requirements.md, docs/backlog.md"
    assert decision.decision == "transform"
    assert decision.text == f"{text}\n\n{notice}"
    assert decision.text.startswith(text)
    assert view.approve_calls == 1
    assert json.loads(encode(decision)) == {
        "decision": "transform",
        "text": f"{text}\n\n{notice}",
    }


def test_an_approval_with_nothing_waiting_still_transforms() -> None:
    """Test an approval with nothing waiting appends a marked notice (R2)."""
    view = FakeView(approved=[])
    decision = decide(prompt("approve"), view)
    notice = "[Loom] No gated documents were waiting for approval."
    assert decision.decision == "transform"
    assert decision.text == f"approve\n\n{notice}"
    assert decision.text.startswith("approve")
    assert view.approve_calls == 1


@pytest.mark.parametrize(
    "text",
    [
        "please approve",
        "approve this change",
        "do not approve",
        "should I approve?",
        "approved already",
        "approve\nnow",
        "",
    ],
)
def test_non_standalone_messages_pass_through_unchanged(text: str) -> None:
    view = FakeView(approved=["docs/requirements.md"])
    decision = decide(prompt(text), view)
    assert decision.decision == "allow"
    assert view.approve_calls == 0


@pytest.mark.parametrize("source", ["agent", "rpc"])
def test_approval_messages_from_non_interactive_sources_change_nothing(source: str) -> None:
    view = FakeView(approved=["docs/requirements.md"])
    decision = decide(prompt("approve", source), view)
    assert decision.decision == "allow"
    assert view.approve_calls == 0


def test_a_non_approval_interactive_prompt_passes_through() -> None:
    view = FakeView()
    assert decide(prompt("what is the next slice?"), view).decision == "allow"
    assert view.approve_calls == 0


def test_an_edit_marking_a_draft_document_approved_is_blocked() -> None:
    """Test an edit marking a draft document approved is blocked (R2)."""
    view = FakeView(
        statuses={"docs/requirements.md": "Draft"},
        attempts={"docs/requirements.md": ("docs/requirements.md", "Approved")},
    )
    decision = decide(tool_call("edit", path="docs/requirements.md"), view)
    assert decision.decision == "block"
    assert "only the human approves" in (decision.reason or "")
    assert "docs/requirements.md" in (decision.reason or "")


def test_a_write_marking_a_missing_document_approved_is_blocked() -> None:
    view = FakeView(
        statuses={"docs/backlog.md": None},
        attempts={"docs/backlog.md": ("docs/backlog.md", "Approved")},
    )
    decision = decide(tool_call("write", path="docs/backlog.md", content="x"), view)
    assert decision.decision == "block"


def test_editing_an_already_approved_document_is_allowed() -> None:
    view = FakeView(
        statuses={"docs/architecture.md": "Approved"},
        attempts={"docs/architecture.md": ("docs/architecture.md", "Approved")},
    )
    assert decide(tool_call("edit", path="docs/architecture.md"), view).decision == "allow"


def test_editing_body_text_that_quotes_the_status_is_allowed() -> None:
    view = FakeView(
        statuses={"docs/requirements.md": "Draft"},
        attempts={"docs/requirements.md": ("docs/requirements.md", None)},
    )
    assert decide(tool_call("edit", path="docs/requirements.md"), view).decision == "allow"


def test_setting_a_document_back_to_draft_is_allowed() -> None:
    view = FakeView(
        statuses={"docs/requirements.md": "Approved"},
        attempts={"docs/requirements.md": ("docs/requirements.md", None)},
    )
    assert decide(tool_call("write", path="docs/requirements.md"), view).decision == "allow"


def test_writing_a_non_gated_file_is_allowed() -> None:
    view = FakeView()
    assert decide(tool_call("write", path="README.md"), view).decision == "allow"


def test_bash_writing_the_approved_status_is_blocked_and_points_to_edit() -> None:
    decision = decide(
        tool_call("bash", command='echo "Status: Approved" > docs/requirements.md'),
        FakeView(),
    )
    assert decision.decision == "block"
    assert "edit tool" in (decision.reason or "")
    assert "only the human approves" in (decision.reason or "")


def test_bash_that_does_not_write_the_approved_status_is_allowed() -> None:
    view = FakeView()
    assert decide(tool_call("bash", command="git status"), view).decision == "allow"
    assert decide(tool_call("bash", command="sed -i s/Draft/Approved/ x"), view).decision == "allow"


def test_bash_without_a_command_is_allowed() -> None:
    assert decide(tool_call("bash"), FakeView()).decision == "allow"
