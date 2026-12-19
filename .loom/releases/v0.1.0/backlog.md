# Backlog: v0.1.0

- Release: `v0.1.0`
- Design: `.loom/design/design.md` revision 1
- Release plan: `.loom/releases/v0.1.0/plan.md` revision 1

Each user story delivers an end-to-end testable scenario and maps to one implementation task.

## US-01 — Project baseline and verification entrypoint

- Task: `task-001` (branch `task/task-001-project-baseline`)
- Scenario: As a developer, I can clone the repository, inspect standard files (README, MIT LICENSE, CHANGELOG, AGENTS.md, docs guides), run `npm run verify`, and validate `.loom/config.json` so that every later task has a working local verification and documentation baseline.
- Acceptance:
  1. `package.json`, TypeScript/Prettier/ESLint configs, Node test runner setup exist and run on Node 26.
  2. `.loom/config.json` declares required checks with argv-only commands, coverage floors >= 90/90, and red-failure parsers for `unit`/`e2e`.
  3. README, LICENSE (MIT), CHANGELOG, AGENTS.md, and docs/{development,setup,workflow,troubleshooting}.md exist and link to `.loom/` source-of-truth artifacts without duplicating them.
  4. `scripts/changelog.mjs --write/--check` deterministically aggregates release notes.
  5. A discoverability test verifies root files, AGENTS.md topics/links, docs links, and no duplicated workflow content (except derived CHANGELOG).

## US-02 — Deterministic workflow core rules

- Task: `task-002` (branch `task/task-002-workflow-core`)
- Scenario: As the plugin, I can evaluate config, artifact paths, versions, PR types, gates, evidence currency, TDD ordering, change routing, and status next actions purely without I/O, so all workflow decisions are deterministic and testable.
- Acceptance:
  1. Config parser rejects unknown/trust fields and validates checks/coverage/red parsers.
  2. Artifact path policy rejects traversal/symlink escapes and computes content SHA-256.
  3. Version rules validate initial `v0.1.0`, next minor, patch, major, branch names, and plan-bound validation.
  4. Binding rules handle evidence-only commits, subject/candidate trees, historical merged-task evidence, TDD red exemptions, release notes, artifact content approval currency.
  5. Merge matrix/gates enforce all PR types, serial task prerequisites, TDD rules, release readiness, acceptance, sync checks.
  6. Change/bug classification routes approval vs task and requires independent review for analysis-only docs.
  7. Unit tests cover all rules/branches/error paths.

## US-03 — Signed evidence and developer authorization

- Task: `task-003` (branch `task/task-003-evidence-keys`)
- Scenario: As the plugin, I can sign/verify domain-separated evidence with developer/plugin keys, verify authoritative developer identity from local trust config, and reject tampered/forged/unauthorized records so evidence-only commits cannot forge gates.
- Acceptance:
  1. Canonical JSON and Ed25519 signing/verification with domain separation for all record types.
  2. KeyProvider loads local trust config/public keys/authoritative developer identity; rejects repo config trust overrides, missing/invalid/mismatched/revoked keys with actionable errors.
  3. DeveloperAuthorizationProof validation rejects tool/orchestrated/agent/self-approval/replayed proofs; signing unreachable without proof.
  4. Review/verification/TDD/approval/acceptance/version/tag evidence schemas validate and tamper detection works.
  5. Tests prove key material never appears in logs/serialized records and tamper/substitution fails.

## US-04 — Git adapter, worktrees, and workspace store

- Task: `task-004` (branch `task/task-004-git-workspace`)
- Scenario: As the plugin, I can operate real local Git repositories/worktrees/remotes to compute subject/candidate trees, create/cleanup worktrees, merge base branches preserving ancestry, fetch/push non-force, and write `.loom` files atomically within safe paths.
- Acceptance:
  1. GitCliAdapter uses argv-only exec and supports branch/commit/worktree/merge-base/ancestry/fetch/push/ls-remote/tag.
  2. Subject tree hash excludes `.loom/evidence/**`; candidate tree also excludes release notes; evidence-only commits keep hash stable.
  3. Worktree creation under external root, cleanup, realpath containment, symlink escape rejection.
  4. Atomic file writes and path validation in WorkspaceStore.
  5. Real temporary Git repo tests cover remote fetch/push retry/idempotency and base-advance merge preserving test commit ancestry.

## US-05 — GitHub gateway, auth resolver, and sandboxed process runner

- Task: `task-005` (branch `task/task-005-github-sandbox`)
- Scenario: As the plugin, I can talk to GitHub through a normalized gateway with deterministic auth precedence and run verification commands in an OS sandbox with sanitized environment so secrets/keys cannot leak and external actions reconcile idempotently.
- Acceptance:
  1. GitHubGateway contract implemented by REST, gh CLI, and fake; supports identity/permission validation, PRs, reviews/comments, checks/statuses, branch rules, mergeability/merge state/merged commit, tags.
  2. Auth precedence GITHUB_TOKEN -> OpenCode integration (non-external; External routes to CLI or fails closed) -> gh; invalid configured credential fails closed; errors redact secrets.
  3. SandboxedProcessRunner enforces argv-only, env allowlist, timeout, output cap, redaction, fail-closed when sandbox unavailable; macOS/Linux profiles deny key/trust paths, keychain IPC/CLI, network.
  4. Isolation tests prove subprocess/agent/shell/symlink/credential-store access fails and logs don't leak.
  5. Idempotency marker/body digest reconciliation tests prevent duplicates.

## US-06 — Atomic lock, verifier, and resume reconciliation

- Task: `task-006` (branch `task/task-006-lock-resume`)
- Scenario: As the plugin, I can enforce one active task across crashes/cache deletion via crash-released guard + fencing, run verification with signed evidence, and resume/reconcile Git/GitHub state without repeating completed actions or trusting stale evidence.
- Acceptance:
  1. FileLockManager uses fs-ext flock guard, atomic fencing counter/lock writes, single-winner acquire/stale takeover, stale-owner mutation rejection.
  2. Durable active-task derivation from `.loom` evidence/branches/worktrees/PRs prevents concurrent tasks even after ctx.storage deletion.
  3. Verifier executes configured checks with sandbox, captures signed evidence bound to subject/candidate tree, computes current/stale status.
  4. Reconciler fetches remote refs, verifies signatures, matches GitHub authoritative review/comment/merge/tag state, recovers stale locks/worktrees, avoids duplicate actions.
  5. Tests cover crash while holding guard, renewal/release racing takeover, delayed stale owner, cache deletion resume.

## US-07 — Document workflow services and independent review orchestration

- Task: `task-007` (branch `task/task-007-document-workflows`)
- Scenario: As a developer, I can run requirements, architecture, planning, change, and bug workflows through application services that create isolated worktrees, orchestrate fresh role sessions, collect independent reviews via submit service, record signed developer decisions, and enforce gates.
- Acceptance:
  1. Loom facade implements initialize/status/resume/requirements/architecture/planning/change/bug workflows.
  2. DeveloperDecisionService only path for signed approvals/acceptance; rejects unauthorized callers.
  3. WorkspaceManager creates worktrees for document roles and reviewer read-only detached checkout; RoleOrchestrator binds session location/permissions and records session IDs.
  4. WorkflowToolService enforces role/path policies; ReviewSubmissionService maps reviewer session to review run, signs/posts/reconciles, rejects duplicates.
  5. Fake-port e2e tests cover approval gates, planning review, analysis-only PR review, change routing, base-advance approval currency.

## US-08 — Task/release workflow services and full end-to-end workflow

- Task: `task-008` (branch `task/task-008-task-release`)
- Scenario: As a developer, I can complete a full release workflow from requirements to tag with TDD tasks, serial lock, independent review/auto-merge, release prep/changelog, acceptance, release PR/tag, next/major/hotfix releases, and base sync using real Git repos and fakes.
- Acceptance:
  1. TaskManager enforces serial task, TDD state machine/evidence, worktrees, verification, PR/review/fix loop, merge eligibility, cleanup/unlock.
  2. ReleaseManager handles version validation evidence, release prep PR/changelog, fresh candidate verification, readiness, acceptance, release PR/merge/tag, next/major/hotfix, base sync invalidation/review/acceptance.
  3. Full e2e workflow tests cover all requirements release acceptance criteria 1-9 with real temp Git and fake GitHub/agents/sandbox.
  4. Negative tests cover stale review/verification/acceptance, evidence tamper, self-approval, TDD passing-only/out-of-order, unverifiable squash/rebase, multi-task fresh verification.
  5. Tests cover cache deletion/resume no duplicate PR/review/merge/tag.

## US-09 — OpenCode V2 adapter, standalone smoke, final docs

- Task: `task-009` (branch `task/task-009-opencode-adapter`)
- Scenario: As a developer using OpenCode V2 (shared service or `opencode --standalone`), I can load LoomCode, discover its commands/tools/agents/skills, invoke workflows, and unload cleanly without touching shared service state in smoke tests.
- Acceptance:
  1. Plugin id `loomcode` registers all commands, namespaced tools, role agents, skills, hooks, permissions, session runtime, storage, integration adapter; cleanup disposes resources.
  2. Developer commands approve/accept require confirmation and reject orchestrated sessions; tool service enforces role/session/path checks.
  3. `opencode --standalone` smoke test with isolated temp HOME/XDG/OPENCODE_DB/project config verifies load/registration/cleanup.
  4. Final docs complete (README, docs/*, AGENTS.md, CHANGELOG, LICENSE) and discoverability tests pass.
  5. Full local verification passes with >=90% line/branch coverage for core modules and all acceptance criteria evidence recorded.
