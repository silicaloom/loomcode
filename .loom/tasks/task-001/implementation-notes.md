# Implementation Notes: task-001

- Task: `task-001` (US-01)
- Branch: `task/task-001-project-baseline`

## Summary

- Added Node 26 ESM TypeScript package baseline with TypeScript, Prettier, ESLint, and Node test runner scripts.
- Added `.loom/config.json` with argv-only checks for format, lint, typecheck, unit, e2e, coverage, smoke, and changelog, the required `requiredFor` matrix, 90/90 coverage floors, test paths, and TAP red-failure parsers for unit/e2e.
- Added `src/core/config.ts`, `src/core/errors.ts`, and `src/core/changelog.ts` with strict unknown/trust/sandbox/env/worktree field rejection, branch pattern and threshold validation, and deterministic descending-semver changelog rendering.
- Added `scripts/changelog.mjs --write|--check` as a thin CLI over the shared renderer, plus generated `CHANGELOG.md`.
- Added README, MIT LICENSE, AGENTS.md, and docs for development, setup, workflow, and troubleshooting that link to `.loom/` without duplicating workflow content.
- Added baseline smoke test and TDD tests for config validation, changelog ordering/inclusion/exclusion/drift, CLI behavior, docs discoverability, and branch/version naming.

## Verification

See `.loom/evidence/verification/task-001-bootstrap.md` and `.loom/evidence/tdd/task-001-bootstrap.md`.

## Known limits carried to later tasks

- Smoke check is staged as the baseline smoke test; task-009 replaces it with the full `opencode --standalone` plugin smoke.
- OpenCode adapter entrypoint and domain services arrive in later tasks per the backlog.
