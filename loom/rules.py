"""Pure workflow rules: protocol event plus project view to one decision."""

from __future__ import annotations

from loom.protocol import Decision, Event


def decide(event: Event, view: object | None = None) -> Decision:
    """Evaluate one event.

    The approval, write-protection, branch, and completion-guard rules arrive
    with S02 and S08; the walking skeleton only proves the seam and returns
    `allow` for every event.
    """

    del event, view
    return Decision("allow")
