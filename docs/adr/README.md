# Architecture Decision Records

ADRs record decisions that are costly to reverse. They are design history,
not gated deliverables: they are not in the core's `GATED_DOCUMENTS`, they
have no approval command of their own, and they are approved together with
the stage that owns the decision (requirements in `spec`, architecture and
backlog in `design`), or explicitly by the human when the decision is
costly enough to record on its own.

Every ADR carries a `Status:` line under its title. `Accepted` means the
human approved the decision and the code and documents may rely on it;
`Accepted` is not implied by a merged file alone.

- `Proposed` — drafted and not yet approved; work that depends on it must
  not be built.
- `Accepted` — the human approved the decision.
- `Superseded` — a later ADR replaced it; the replacement is named.
- `Deprecated` — no longer recommended but not yet replaced.

An agent may set `Proposed`, `Superseded`, or `Deprecated`. Only an explicit
human approval sets `Accepted`. ADRs 0001-0006 predate this convention and
are recorded as `Accepted` because they were merged as accepted decisions.

Terminology note: ADR 0007 and older text call the release artifact a
**delivery report**. That artifact is now the **release report** at
`docs/releases/vX.Y.Z.md`; **delivery** alone means per-slice pre-merge
delivery (`loom deliver`, R20/S10).
