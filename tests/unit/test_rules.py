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
        branch: str | None = "main",
        branches: dict[str, str | None] | None = None,
    ) -> None:
        self.approved = approved or []
        self.statuses = statuses or {}
        self.attempts = attempts or {}
        self.branch = branch
        self.branches = branches or {}
        self.approve_calls = 0

    def approve(self) -> list[str]:
        self.approve_calls += 1
        return list(self.approved)

    def status_or_none(self, path: str) -> str | None:
        return self.statuses.get(path)

    def attempted_status(self, tool: str, tool_input: dict) -> tuple[str, str | None] | None:
        del tool
        return self.attempts.get(tool_input.get("path"))

    def branch_at(self, path: str | None) -> str | None:
        return self.branches.get(path or ".", self.branch)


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


@pytest.mark.parametrize("tool", ["edit", "write"])
def test_an_approved_document_write_is_blocked_until_reopened_to_draft(tool: str) -> None:
    """Test an approved document write is blocked until reopened to draft (R2)."""
    path = "docs/architecture.md"
    approved = FakeView(
        statuses={path: "Approved"},
        attempts={path: (path, "Approved")},
    )
    decision = decide(tool_call(tool, path=path), approved)
    assert decision.decision == "block"
    reason = decision.reason or ""
    assert path in reason
    assert "reopen it to Draft first" in reason

    reopened = FakeView(
        statuses={path: "Approved"},
        attempts={path: (path, None)},
    )
    assert decide(tool_call(tool, path=path), reopened).decision == "allow"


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


def test_a_commit_on_main_is_blocked() -> None:
    """Test a direct commit on main is blocked (R9)."""
    decision = decide(tool_call("bash", command="git commit -m 'S08'"), FakeView(branch="main"))
    assert decision.decision == "block"
    assert "main" in (decision.reason or "")
    assert "feature branch" in (decision.reason or "")


def test_a_commit_on_a_feature_branch_is_allowed() -> None:
    """Test a commit on a feature branch is allowed (R9)."""
    view = FakeView(branch="slice/S08")
    assert decide(tool_call("bash", command="git commit -m 'S08'"), view).decision == "allow"


def test_a_push_to_main_is_blocked_from_a_feature_branch() -> None:
    """Test a push to main is blocked from a feature branch (R9)."""
    decision = decide(tool_call("bash", command="git push origin main"), FakeView(branch="feature"))
    assert decision.decision == "block"
    assert "main" in (decision.reason or "")
    assert "pull request" in (decision.reason or "")


def test_a_plain_push_on_main_is_blocked_and_on_a_feature_branch_is_allowed() -> None:
    """Test a plain push is governed by the current branch (R9)."""
    blocked = decide(tool_call("bash", command="git push"), FakeView(branch="main"))
    assert blocked.decision == "block"
    allowed = decide(tool_call("bash", command="git push"), FakeView(branch="feature"))
    assert allowed.decision == "allow"


@pytest.mark.parametrize(
    "command",
    [
        "git push --force origin feature",
        "git push -f origin feature",
        "git push --force-with-lease origin feature",
        "git push origin +feature",
    ],
)
def test_any_force_push_is_blocked(command: str) -> None:
    """Test any force push is blocked (R9)."""
    decision = decide(tool_call("bash", command=command), FakeView(branch="feature"))
    assert decision.decision == "block"
    assert "force" in (decision.reason or "")


def test_a_push_explicitly_targeting_main_refs_is_blocked() -> None:
    """Test a push explicitly targeting main refs is blocked (R9)."""
    decision = decide(
        tool_call("bash", command="git push origin HEAD:refs/heads/main"),
        FakeView(branch="feature"),
    )
    assert decision.decision == "block"


def test_branch_detection_accounts_for_switch_create_earlier_in_the_command() -> None:
    """Test branch detection accounts for switch -c earlier in the command (R9)."""
    view = FakeView(branch="main")
    command = "git switch -c slice/S08 && git commit -m 'S08' && git push origin HEAD"
    assert decide(tool_call("bash", command=command), view).decision == "allow"


def test_branch_detection_accounts_for_checkout_create_earlier_in_the_command() -> None:
    """Test branch detection accounts for checkout -b earlier in the command (R9)."""
    view = FakeView(branch="main")
    command = "git checkout -b feature && git push origin feature"
    assert decide(tool_call("bash", command=command), view).decision == "allow"


def test_branch_detection_accounts_for_checkout_of_main_earlier_in_the_command() -> None:
    """Test branch detection accounts for checking out main earlier in the command (R9)."""
    view = FakeView(branch="feature")
    command = "git checkout main && git commit -m 'S08'"
    assert decide(tool_call("bash", command=command), view).decision == "block"


def test_branch_detection_accounts_for_cd_earlier_in_the_command() -> None:
    """Test branch detection accounts for cd earlier in the command (R9)."""
    main_view = FakeView(branch="feature", branches={"sub": "main"})
    blocked = decide(tool_call("bash", command="cd sub && git commit -m 'x'"), main_view)
    assert blocked.decision == "block"

    feature_view = FakeView(branch="main", branches={"sub": "feature"})
    allowed = decide(tool_call("bash", command="cd sub && git commit -m 'x'"), feature_view)
    assert allowed.decision == "allow"


def test_branch_detection_accounts_for_git_dash_c_earlier_in_the_command() -> None:
    """Test branch detection accounts for git -C earlier in the command (R9)."""
    main_view = FakeView(branch="feature", branches={"sub": "main"})
    blocked = decide(tool_call("bash", command="git -C sub commit -m 'x'"), main_view)
    assert blocked.decision == "block"

    feature_view = FakeView(branch="main", branches={"sub": "feature"})
    allowed = decide(tool_call("bash", command="git -C sub commit -m 'x'"), feature_view)
    assert allowed.decision == "allow"


def test_a_git_mention_inside_another_command_is_not_a_git_command() -> None:
    view = FakeView(branch="main")
    assert decide(tool_call("bash", command="echo 'git commit -m x'"), view).decision == "allow"
