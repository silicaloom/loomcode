# Independent Review: PR #3, Round 6

- Pull request: #3 (`task/plan-001-v0.1.0-planning` -> `release/v0.1.0`)
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 6
- Reviewed commit: `6ce6674`
- Reviewer session: `ses_d7274bdc8ffeBszfFEnJT4Y4RO` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. Medium: Bootstrap approval records conflicted with signed-approval rules and required-field list (unsigned approvals unbounded/unforgeable-proof gap; actual approval records lacked tree SHA/commands/exit codes/reviewer verdict).
2. Medium: No observable rule for v0.1.0 release readiness with bootstrap task 001-009 evidence (release readiness/merged-task validation and tests).

## Non-blocking suggestions

1. Define final implementation head operationally for evidence-only commits.
2. Align the three bootstrap passages and round-5 resolution claim across design/plan/backlog.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in revisions 7:

- Design §5 adds `isBootstrapApprovalCurrent`: unsigned Markdown approvals accepted ONLY for pinned historical allowlist entries (requirements r5 and architecture r7 with exact artifact/document ID/revision/content SHA-256/approver/decision/artifact commit/timestamp/PR number) and matching artifact content hash; all other unsigned approvals rejected. Design §14 lists exact pinned hashes/fields; required fields for approval records limited to artifact/document ID/revision/content SHA-256/approver/timestamp/decision (plus pinned context); commands/exit codes/reviewer verdict apply only to task TDD/verification/review bootstrap records. Plan/backlog wording corrected and aligned including post-adoption signed requirement and historical allowlist validity.
- Design §5/§10/§14, plan release order, and backlog US-08 add first-release bootstrap task readiness: v0.1.0 release readiness accepts merged tasks 001-009 via Git-tracked unsigned bootstrap review/verification/TDD records plus GitHub merged PR state and Git subject-tree equivalence; release PR requires signed merged-tree verification/release verification/acceptance; later tasks require signed evidence and signed merged-tree verification; US-08 tests cover this and unsigned-approval rejection.
- Design §4/§6 and backlog US-08 #1 define operational final implementation head validation (`finalCommitSha` ancestor of reviewed head; commits after it change only `.loom/evidence/**`; `finalSubjectTreeSha` recomputed; green commit/subject match; green and gate `baseCommitSha` equal expected release base head).
- Design §14, plan, and backlog bootstrap passages now consistently state pinned allowlist specificity, signed post-adoption requirement, and historical validity.

Re-review requested on revisions 7.
