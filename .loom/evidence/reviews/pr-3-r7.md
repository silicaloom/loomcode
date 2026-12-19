# Independent Review: PR #3, Round 7

- Pull request: #3 (`task/plan-001-v0.1.0-planning` -> `release/v0.1.0`)
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 7
- Reviewed commit: `9637263`
- Reviewer session: `ses_d72723966ffepxqtznG9WgQNyn` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. Medium: Design §14 falsely claimed the pinned unsigned bootstrap approval allowlist was consistent with an NFR-4/FR-3.7 bootstrap-phase exception; requirements revision 5 contains no such exception and NFR-4/FR-3.7 require rejecting unsigned records.

## Non-blocking suggestions

1. Clarify temporal wording: release PR merge requires signed release verification/acceptance/approved review; post-merge verification/tagging requires signed merged-tree verification.
2. Backlog US-08 #4 add explicit negative test that unsigned bootstrap task/review/verification records cannot satisfy release readiness or PR gates for tasks after 009 or the v0.1.0 release PR.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in revisions 8:

- Removed false NFR-4/FR-3.7 bootstrap-exception citation in design §5/§14 and explicitly state the two pinned historical approvals are a narrow historical reconciliation exception grounded in `docs/idea.md`'s manual-until-automated practice for already-merged PR #1/#2 approvals, NOT an exception in requirements revision 5; NFR-4/FR-3.7 still reject all other unsigned/tampered/agent-created records. Plan/backlog aligned.
- Design §5/§10/§14, plan step 3, and backlog US-08 #4 clarify release PR merge requires signed release verification, signed developer acceptance, and approved independent review; post-merge verification/tagging requires signed merged-tree verification.
- Backlog US-08 #4 explicitly requires negative tests rejecting unsigned bootstrap task/review/verification records for tasks after 009 and for the v0.1.0 release PR.

Re-review requested on revisions 8.
