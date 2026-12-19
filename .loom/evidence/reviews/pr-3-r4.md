# Independent Review: PR #3, Round 4

- Pull request: #3 (`task/plan-001-v0.1.0-planning` -> `release/v0.1.0`)
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 4
- Reviewed commit: `6f12e50`
- Reviewer session: `ses_d727b6424ffeSVc67U6zzVi6jz` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. Medium: TDD gate payload lacked final commit SHA (`finalCommitSha`) despite FR-2.3/commit-SHA evidence requirement and US-02 #4 claim.

## Non-blocking suggestions

1. Attribute changelog unit tests explicitly to task-001 vs task-008 release-flow/integration tests in design §10/§12.
2. Update design §3 evidence path policy to permit Markdown bootstrap/review records under `.loom/evidence/...`.
3. Remove stale `<subject>` parenthetical in design §4/§8 merged-tree filename wording.
4. Clarify Verifier (task-006) delegates bound verification-evidence production to task-004's producer.
5. State explicitly in design §14/plan/backlog bootstrap policy that unsigned bootstrap records also satisfy plugin-signed verification and review evidence gates for tasks 001-009.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in revisions 5:

- TDD gate payload now includes `finalCommitSha`; `loom_verify` binds/validates it against final task head and green evidence `commitSha`; backlog US-02 #4/US-08 #1 updated.
- Design §10/§12 explicitly attribute changelog unit tests to task-001 and release-flow/integration tests to task-008.
- Design §3 permits Markdown bootstrap/review/approval records under `.loom/evidence/{tdd,verification,reviews,approvals}/...md`.
- Removed stale `<subject>` parenthetical; filename uses `<reviewedSubjectTreeSha>-merged-<run>.json`.
- Design §13 and backlog US-06 #4 clarify Verifier delegates bound-evidence production to task-004 producer.
- Design §14, plan, and backlog bootstrap policy explicitly state unsigned bootstrap records satisfy TDD, verification, and review evidence gates for tasks 001-009.

Re-review requested on revisions 5.
