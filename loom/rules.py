"""Pure workflow rules: protocol event plus project view to one decision."""

from __future__ import annotations

import re
from typing import Any

from loom.protocol import Decision, Event

APPROVAL_RE = re.compile(r"^\s*(?:approve|approved)\s*(?:[^\w\s]+)?\s*$", re.IGNORECASE)
APPROVED_STATUS_RE = re.compile(r"Status\s*:\s*Approved")

ONLY_HUMAN_APPROVES = "only the human approves gated documents"


def _is_standalone_approval(text: str | None) -> bool:
    return bool(text) and APPROVAL_RE.match(text) is not None


def _approval_notice(text: str, notice: str) -> str:
    """Keep the human's message and append the [Loom] machine notice."""

    return f"{text}\n\n[Loom] {notice}"


def _human_prompt(event: Event, view: Any) -> Decision:
    if event.source != "interactive" or not _is_standalone_approval(event.text):
        return Decision("allow")
    approved = list(view.approve())
    text = event.text or ""
    if not approved:
        return Decision(
            "transform",
            text=_approval_notice(text, "No gated documents were waiting for approval."),
        )
    return Decision(
        "transform",
        text=_approval_notice(text, f"Approved: {', '.join(approved)}"),
    )


def _write_protection(event: Event, view: Any) -> Decision:
    attempt = view.attempted_status(event.tool, event.input)
    if attempt is None:
        return Decision("allow")
    path, after = attempt
    if after == "Approved" and view.status_or_none(path) != "Approved":
        return Decision(
            "block",
            reason=(
                f"{path}: {ONLY_HUMAN_APPROVES}; edit body text or set the status back "
                "to Draft instead"
            ),
        )
    return Decision("allow")


def _bash_protection(event: Event) -> Decision:
    command = event.input.get("command") if event.input else None
    if isinstance(command, str) and APPROVED_STATUS_RE.search(command):
        return Decision(
            "block",
            reason=(
                f"{ONLY_HUMAN_APPROVES}; use the edit tool to change body text, never "
                "the Status line"
            ),
        )
    return Decision("allow")


def decide(event: Event, view: Any | None = None) -> Decision:
    """Evaluate one event against the project view.

    Approval and gated-document write protection live here so every harness
    gets the same behavior. The view is the decoded project state; rules never
    touch the filesystem, a harness, or a clock.
    """

    if view is None:
        return Decision("allow")
    if event.kind == "human_prompt":
        return _human_prompt(event, view)
    if event.kind == "tool_call" and event.tool in ("edit", "write"):
        return _write_protection(event, view)
    if event.kind == "tool_call" and event.tool == "bash":
        return _bash_protection(event)
    return Decision("allow")
