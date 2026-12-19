# Release Plan: v0.1.0

- Document ID: `release-plan`
- Revision: `8`
- Status: `draft`
- Release: `v0.1.0`
- Release type: `initial` (bootstrap version `v0.1.0`)
- Release branch: `release/v0.1.0`
- Requirements: `.loom/requirements/requirements.md` revision 5
- Architecture: `.loom/architecture/architecture.md` revision 7
- Detailed design: `.loom/design/design.md` revision 8
- Backlog: `.loom/releases/v0.1.0/backlog.md` revision 8

## Goal

Deliver the first complete LoomCode OpenCode V2 plugin: Git-tracked workflow artifacts and signed evidence, deterministic gates, serial TDD tasks in isolated worktrees, fresh-session independent review with automatic merge, release preparation/acceptance/tagging, change/bug routing, resume/reconciliation, OpenCode commands/tools/agents/skills, standard documentation, and local verification with at least 90% line and branch coverage for core workflow modules.

## Scope

In scope: all FR-1..FR-13 and NFR-1..NFR-10 from requirements revision 5 for OpenCode V2, GitHub, single project, serial tasks.

Out of scope: team workflows, parallel tasks, Claude Code/Codex adapters, non-GitHub hosts, dedicated GUI/TUI, bypassing GitHub protections.

## Verification Strategy

`.loom/config.json` declares argv-only checks with an explicit `requiredFor` matrix: `format` (all PR types), `lint` (task/release-prep/release/sync), `typecheck` (task/release/sync), `unit` (task/release/sync, TDD test check with `redFailure` parser), `e2e` (task/release/sync, TDD test check with `redFailure` parser), `coverage` (task/release/sync, enforcing >=90% lines and >=90% branches for core/app modules), `smoke` (task/release/sync), and `changelog` (release-prep/release). `unit` and `e2e` are separate from `coverage`: TDD red/green phases run only `unit`/`e2e`; full verification also runs `coverage`.

Every behavioral task requires both e2e and unit TDD red/green evidence (tests committed on a clean test commit containing only configured test paths, including `testPaths.unit`, `testPaths.e2e`, and `testPaths.shared` for shared helpers; genuine red failures parsed from configured `redFailure` parsers; implementation; green; full verification; signed TDD gate). Docs-only tasks may use a `docsOnly: true` rationale only when genuinely non-behavioral and validated by the reviewer.

**Bootstrap/adoption exception**: tasks 001-009 build LoomCode itself before the plugin adapter/commands/tools and signing/verification automation are complete. In bootstrap mode they follow the same substantive gates manually (test-first e2e+unit red/green, full local verification, serial branch/worktree and PR into `release/v0.1.0`, fresh-context independent review) and record unsigned bootstrap evidence under `.loom/evidence/tdd/<task>-bootstrap.md`, `.loom/evidence/verification/<task>-bootstrap.md`, `.loom/evidence/reviews/pr-<n>-r<round>.md`, and bootstrap approval records under `.loom/evidence/approvals/<artifact>-r<revision>.md`. Task TDD/verification/review bootstrap records must include commit/tree SHAs, commands, exit codes, and reviewer verdict; bootstrap approval records are limited to artifact, document ID, revision, content SHA-256, approver, timestamp, and decision (plus pinned artifact commit/PR context). Tasks 001-009 do not require plugin-signed TDD, verification, or review evidence gates; the unsigned Git-tracked bootstrap records under `.loom/evidence/{tdd,verification,reviews}/...md` satisfy those evidence gates for tasks 001-009. Unsigned Markdown approval records satisfy bootstrap developer-approval gates ONLY for the pinned historical allowlist entries (requirements r5 and architecture r7 with exact document ID/revision/content SHA-256/approver/timestamp/decision) as a narrow historical reconciliation exception grounded in `docs/idea.md`'s manual-until-automated practice, NOT an exception in requirements revision 5 (NFR-4/FR-3.7 still reject all other unsigned/tampered/agent-created records); unsigned approvals for any other revision are rejected. After signed automation adoption, new approvals/acceptance require signed evidence while the two pinned historical bootstrap approvals remain valid inputs for requirements r5 and architecture r7. After task-009 merges and the standalone smoke passes, signed plugin gates are adopted for v0.1.0 release preparation/acceptance/release/tag and all subsequent work; any unavailable capability is carried out manually with recorded justification and adopted as soon as usable.

Smoke check is staged: task-001 uses a baseline smoke test; task-009 switches `.loom/config.json` to the full `opencode --standalone` plugin smoke with isolated temporary `HOME`/XDG directories, `OPENCODE_DB`, and project-local config, verifying command/tool/agent/skill registration and cleanup without touching the developer's shared service state, plus GitHub/Git adapter contract tests.

The deterministic changelog renderer is owned by task-001 (`src/core/changelog.ts` plus thin `scripts/changelog.mjs --write|--check`); task-001 owns multi-release/ordering/inclusion/exclusion/drift unit tests, and task-008 reuses the renderer for release-prep generation and adds release-flow/integration changelog tests without duplicating task-001 unit tests or reimplementing the renderer. `CHANGELOG.md` includes all `.loom/releases/*/release-notes.md` present on the release branch, sorted in descending semver order (newest first; numeric major/minor/patch descending, tie-break full version string descending).

## Task Sequence

Tasks run serially; the next task starts only after the previous task PR merges into `release/v0.1.0` and the active task lock is released. Each task maps one-to-one to a vertical, end-to-end testable user story in the backlog.

1. `task-001` (US-01): project baseline, `.loom/config.json`, shared changelog renderer, standard root/docs files, baseline smoke, verification entrypoint.
2. `task-002` (US-02): local trust/keys lifecycle, all signed evidence schemas (including verification evidence schema), developer authorization proofs — developer can provision keys, sign/verify evidence, and self-approval/tamper/replay/revoked-key attempts fail.
3. `task-003` (US-03): real Git adapter, worktrees, and workspace store — plugin prepares isolated worktrees, commits/fetches/pushes non-force, computes subject/candidate trees, merges base preserving ancestry, and cleans up.
4. `task-004` (US-04): sandboxed verification — configured checks run in an OS sandbox with sanitized env, signed verification evidence binds to tree kind/base, and key/secret access fails; task-004 produces bound evidence but does not own currency/required-check evaluation.
5. `task-005` (US-05): GitHub gateway and auth resolver — deterministic auth precedence with fail-closed validation, normalized PR/review/check/merge/tag operations with review/comment IDs, and idempotent reconciliation.
6. `task-006` (US-06): crash-released guard/fencing lock, verifier integration, and resume reconciliation — single active task across crashes/cache deletion, stale-owner mutation rejection, no duplicate external actions.
7. `task-007` (US-07): document workflow services, binding/gates, and independent review — PR type sets/`requiredFor` matrix, `isVerificationCurrent`/required-check/currency evaluation, requirements/architecture/planning/change/bug flows, role orchestration, developer decisions, review submission, and approval currency.
8. `task-008` (US-08): task and release workflow services — TDD task flow, serial PR/review/merge, release prep/changelog (release-flow/integration tests), ordered verification/acceptance/release/tag, merged-tree verification, next/major/hotfix releases, base sync, full acceptance criteria 1-9 end-to-end.
9. `task-009` (US-09): OpenCode V2 adapter, agent/shell isolation tests, full `opencode --standalone` smoke activation, final documentation, and adoption of automated plugin gates for the v0.1.0 release flow.

## Bootstrap and Adoption Policy

Tasks 001-009 build LoomCode itself before plugin automation is available; they follow the same substantive gates manually (test-first e2e+unit red/green, full local verification, serial PRs, fresh-context independent review) and record unsigned bootstrap evidence under `.loom/evidence/tdd/<task>-bootstrap.md`, `.loom/evidence/verification/<task>-bootstrap.md`, `.loom/evidence/reviews/pr-<n>-r<round>.md`, and `.loom/evidence/approvals/<artifact>-r<revision>.md`. Tasks 001-009 do not require plugin-signed TDD, verification, or review evidence gates; the unsigned Git-tracked bootstrap records under `.loom/evidence/{tdd,verification,reviews}/...md` satisfy those evidence gates for tasks 001-009. Unsigned Markdown approval records satisfy bootstrap developer-approval gates ONLY for the pinned historical allowlist entries (requirements r5 and architecture r7 with exact document ID/revision/content SHA-256/approver/timestamp/decision) as a narrow historical reconciliation exception grounded in `docs/idea.md`'s manual-until-automated practice, NOT an exception in requirements revision 5 (NFR-4/FR-3.7 still reject all other unsigned/tampered/agent-created records); unsigned approvals for any other revision are rejected. After signed automation adoption, new approvals/acceptance require signed evidence while the two pinned historical bootstrap approvals remain valid inputs for requirements r5 and architecture r7. Task-001 bootstraps `.loom/config.json`, staged checks, shared changelog renderer, test directories, and docs with tests written first. After task-009 merges and the standalone smoke passes, automated signed plugin gates are adopted for the v0.1.0 release flow and all subsequent work; any capability not yet usable is carried out manually with recorded justification and adopted as soon as usable.

## Release Preparation, Acceptance, and Tag Order

After all task PRs merge into `release/v0.1.0`, the release gate sequence is fixed and tested:

1. Release-prep PR (`task/<id>-release-prep` -> `release/v0.1.0`) adds `.loom/releases/<version>/release-notes.md` and generates `CHANGELOG.md` deterministically from all `.loom/releases/*/release-notes.md` entries present on the release branch, ordered newest-first by descending semver (numeric major/minor/patch, tie-break full version string descending; release notes exist only once release prep creates them, so the current release is included before tagging and future drafts without notes are excluded). The release-prep PR requires independent review and `format`/`lint`/`changelog` checks (no TDD, no developer approval).
2. Release-prep PR merges; `CHANGELOG.md` is now part of the release candidate tree.
3. Fresh full release verification runs bound to the updated release candidate tree (`treeKind: "candidate"`, `candidateTreeSha`, current `baseCommitSha`) and must pass before the release is reported ready for acceptance. For v0.1.0, release readiness accepts merged tasks 001-009 via their Git-tracked unsigned bootstrap review/verification/TDD records plus GitHub merged PR state and Git subject-tree equivalence between reviewed PR head and merged commit; later tasks require signed evidence, and unsigned bootstrap task/review/verification records cannot satisfy release readiness or PR gates for tasks after 009 or the v0.1.0 release PR. The v0.1.0 release PR merge requires signed release verification, signed developer acceptance, and approved independent review; its post-merge verification and tagging require signed merged-tree verification.
4. Release readiness is reported only after step 3 passes; developer runs `/loom-accept` (interactive signed acceptance bound to candidate tree/version/base).
5. Release PR `release/vX.Y.Z` -> `main` opens; independent review runs; plugin merges when acceptance + review + verification + GitHub rules permit. Release-notes-only updates after acceptance remain excluded from the candidate tree; any other change (including `CHANGELOG.md`) invalidates acceptance and requires new verification/acceptance.
6. After GitHub confirms merge, plugin verifies merged state/tree (signed merged-tree verification evidence at `.loom/evidence/verification/<reviewedSubjectTreeSha>-merged-<run>.json` under `loomcode/plugin-verification/v1` with payload including `baseCommitSha`, rejecting base mismatch), creates annotated tag `vX.Y.Z` with payload `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature }` where `signature` uses the standard envelope preimage via `KeyProvider.signPlugin("loomcode/plugin-tag/v1", tagPayloadWithoutSignature)` (non-circular), and records the tag in a local durable record at `~/.local/share/opencode/loomcode/tags/<project-id>/<version>.json`. The annotated tag is authoritative at release time; `.loom/evidence/tags/<version>.json` is a `SignedEnvelope` with domain `loomcode/plugin-tag/v1` and payload `tagPayloadWithoutSignature`, added only via a follow-up PR and not required to complete tagging. An existing tag on the expected merge commit is recorded idempotently; an existing tag on a different commit blocks.

## Risks and Mitigations

- **Sandbox platform variance**: macOS `sandbox-exec` is available locally; Linux `bwrap` adapter uses ordered mounts preserving the default worktree root and is tested conditionally when `bwrap` exists; unit tests cover fail-closed behavior when sandbox is unavailable.
- **Advisory lock dependency**: `fs-ext` provides `flock`; tests verify crash-released guard, single-winner takeover, renewal/release races, and stale-owner mutation rejection.
- **Scope size**: tasks are vertical slices with both e2e and unit TDD evidence; coverage and acceptance traceability table in architecture guide verification.
- **OpenCode smoke environment**: isolate temporary `HOME`/XDG/`OPENCODE_DB` and use `--standalone` to avoid shared service state.
- **Key lifecycle**: OS credential store/in-process broker with first-init generation/pinning, rotation/revocation, and persistence tests across reload/restart/cache deletion.
