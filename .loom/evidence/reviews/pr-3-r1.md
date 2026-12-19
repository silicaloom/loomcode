# Independent Review: PR #3, Round 1

- Pull request: #3 (`task/plan-001-v0.1.0-planning` -> `release/v0.1.0`)
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 1
- Reviewed commit: `e1b40e8`
- Reviewer session: `ses_d728c8ca7ffe0phqP4rAK09TBA` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. High: US-02..US-06 were internal capability slices, not end-to-end testable user stories; tasks 002-006 lacked required e2e + unit TDD red/green evidence.
2. High: Review evidence/reconciliation omitted authoritative GitHub review/comment IDs.
3. High: Verification evidence lacked treeKind/candidate tree binding and baseCommitSha; approval/acceptance lacked commit/base context; release-notes-only/evidence-only base advance currency unspecified.
4. High: TDD evidence incomplete (green schema/domain/path, red sessionId, test-path policy, implementation-before-red rejection, gate validation algorithm).
5. High: Local trust/key lifecycle incomplete (key references, first-init generation/pinning, provisioning/rotation/revocation, persistence across reload/restart/cache deletion and fail-closed tests).
6. High: `DeveloperAuthorizationProof` schema/validation rules, nonce/registry storage, self-approval prevention, and validation placement undefined.
7. High: Sandbox design had config env extension contradiction and broken Linux `/home` mount ordering; needed explicit denials and default worktree root tests.
8. High: PR type model lacked combined/multi-type gates, `release-prep`/`analysis` rules, and concrete `requiredFor` matrix.
9. Medium: Named `coverage` verification check omitted; must be separate from TDD red/green.
10. Medium: Lock design needed atomic lock writes, stale re-read/validate, clearer acquire algorithm, and plugin reload/cache-deletion active-task tests.
11. Medium: Bootstrap ordering contradictions (smoke check before adapter, agent/shell isolation tests before adapter, changelog renderer ownership).
12. Medium: Plan/backlog lacked Document ID/Revision/Status metadata and cross-revision alignment.
13. Medium: CHANGELOG inclusion rule and ordered release gate sequence ambiguous.
14. Medium: Tag payload omitted signerFingerprint/signature and existing-tag idempotency/blocker behavior.

## Non-blocking suggestions

1. Add `OpenCodeStorageCache`/`logging` layout entries; align GuardPort naming; list GitHubAuthResolver in ports.
2. Align OpenCode session creation `model` field and hook API naming.
3. Add `updatePullRequest` to gateway and contract tests.
4. Require docs topic coverage (setup key provisioning/rotation/backup, auth precedence, worktree root).
5. Clarify task ownership between evidence primitives (task-002) and decision/review services (task-007).
6. Specify merged-tree verification algorithm/evidence.
7. Specify redaction pattern source and fail-closed sandbox-unavailable test.
8. Clarify config defaults/branch naming and test coverage.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in revisions:

- `design.md` revision 2, `plan.md` revision 2, `backlog.md` revision 2.
- Backlog US-02..US-06 rewritten as vertical developer-facing scenarios with e2e + unit TDD requirements; plan task sequence and design §13 aligned to US-01..US-09/task-001..task-009.
- Added GitHub review/comment IDs to review evidence/gateway/reconciliation; verification treeKind/boundTreeSha/baseCommitSha and approval/acceptance commit/base context; TDD green schema/domain/test-path policy/clean test commit/gate algorithm; trust config key lifecycle/provisioning/rotation/revocation/persistence tests; DeveloperAuthorizationProof schema/rules/nonce/registry; fixed sandbox env allowlist and ordered Linux mounts/denials/fail-closed; PrTypeSet combined gates with release-prep/analysis rules and requiredFor matrix; separate named `coverage` check; atomic lock writes/acquire algorithm/tests; staged smoke (task-001 baseline -> task-009 full standalone) and task-009 agent/shell isolation tests; shared changelog renderer owned by task-001; metadata headers and revision alignment; explicit CHANGELOG inclusion and ordered release gate sequence; tag payload signer fingerprint/signature and idempotency/blocker; merged-tree verification algorithm; docs topic coverage; ownership clarity.

Re-review requested on revisions 2.
