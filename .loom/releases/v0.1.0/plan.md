# Release Plan: v0.1.0

- Release: `v0.1.0`
- Release type: `initial` (bootstrap version `v0.1.0`)
- Release branch: `release/v0.1.0`
- Requirements: `.loom/requirements/requirements.md` revision 5
- Architecture: `.loom/architecture/architecture.md` revision 7
- Detailed design: `.loom/design/design.md` revision 1

## Goal

Deliver the first complete LoomCode OpenCode V2 plugin: Git-tracked workflow artifacts and signed evidence, deterministic gates, serial TDD tasks in isolated worktrees, fresh-session independent review with automatic merge, release preparation/acceptance/tagging, change/bug routing, resume/reconciliation, OpenCode commands/tools/agents/skills, standard documentation, and local verification with 90% line/branch coverage for core workflow modules.

## Scope

In scope: all FR-1..FR-13 and NFR-1..NFR-10 from requirements revision 5 for OpenCode V2, GitHub, single project, serial tasks.

Out of scope: team workflows, parallel tasks, Claude Code/Codex adapters, non-GitHub hosts, dedicated GUI/TUI, bypassing GitHub protections.

## Verification Strategy

`.loom/config.json` declares argv-only checks: `format`, `lint`, `typecheck`, `unit`, `e2e`, `smoke`, `changelog`. `unit` and `e2e` are TDD test checks with red-failure parsers; all are required for task/release verification as appropriate. Coverage threshold is at least 90% lines and 90% branches for core workflow modules, with every business rule/gate/error path covered; residual uncovered code must be defensive/unreachable/platform-specific and justified in review.

Smoke test loads the plugin via `opencode --standalone` with isolated temporary `HOME`/XDG/`OPENCODE_DB` and project-local config, verifying command/tool/agent/skill registration and cleanup without touching shared service state.

## Task Sequence

Tasks run serially; the next task starts only after the previous task PR merges into `release/v0.1.0`.

1. `task-001`: project tooling, config, standard root/docs files.
2. `task-002`: pure workflow core domain (config, artifacts, binding, versions, merge matrix, gates, TDD rules, changes, status).
3. `task-003`: evidence schemas, canonical signing, key provider, developer authorization proof/decisions, review evidence tamper/reconciliation rules.
4. `task-004`: Git CLI adapter and workspace store with real temporary Git repositories/worktrees/remotes, subject/candidate tree hashing, path safety, atomic writes.
5. `task-005`: GitHub gateway (REST/gh/fake), auth resolver precedence/validation, sandboxed process runner and isolation tests.
6. `task-006`: atomic guard/fencing lock manager, verifier, reconciler/resume, durable active-task derivation.
7. `task-007`: document workflow application services (requirements/architecture/planning/change, role orchestration, workspace manager, tool service, review submission service) with fake ports.
8. `task-008`: task and release workflow services (TDD flow, task PR/review/merge, release prep/changelog, readiness/acceptance/release PR/tag, major/hotfix/base-sync) end-to-end with real Git and fake GitHub/agents.
9. `task-009`: OpenCode V2 adapter (plugin entry, commands, tools, agents, skills, hooks, permissions, session runtime, storage/integration), standalone smoke test, and final documentation.

## Release Preparation and Acceptance

After all task PRs merge: release-prep PR (`task/<id>-release-prep` -> `release/v0.1.0`) adds release notes and generates `CHANGELOG.md` with independent review; fresh full verification runs bound to the updated release candidate tree; developer performs acceptance and runs `/loom-accept`; release PR `release/v0.1.0` -> `main` gets independent review; plugin merges when acceptance + review + verification + GitHub rules permit and creates annotated tag `v0.1.0` after merge confirmation.

## Risks and Mitigations

- **Sandbox platform variance**: macOS `sandbox-exec` available locally; Linux `bwrap` adapter tested conditionally when available; fail closed when unavailable.
- **Advisory lock dependency**: `fs-ext` provides `flock`; tests verify crash-released guard and single-winner takeover.
- **Scope size**: tasks are vertical slices with tests; coverage and acceptance traceability table in architecture guide verification.
- **OpenCode smoke test environment**: isolate temp `HOME`/XDG/`OPENCODE_DB` and use `--standalone` to avoid shared service state.
