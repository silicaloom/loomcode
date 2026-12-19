# Bootstrap Verification Evidence: task-006

- Task: `task-006` (US-06 single active task lock, verifier, and resume reconciliation)
- Branch: `task/task-006-lock-resume`
- Release base: `release/v0.1.0` at `add0ee4f579f9cb552ded43cde56eba3e3e787e8` (subject tree excluding `.loom/evidence/**` `2b6fef601d770bf0f61bc66489d09faf5eee4f88`)
- Verified commit: `87f1009` (full commit `87f10092e020176cc2768640350b1e59cd285c53`, tree `1cce521da2e9193d03ad1d9fcaefc97b8f741296`)
- Subject tree: `44629125801edd04f17c75cead0828379944bbef` (excluding `.loom/evidence/**`)
- Initial test-only commit: `c68f66d` (full commit `c68f66d142844cfb72b8521a7bc9e15d262d3348`, tree `ca8a097623552cf7485a6d0eedfd69c840b98162`, subject tree `a00748fca3e76f1e3b365da3053b7a1b4b33be27`)
- Test refinement commit: `7d1e6c0` (full commit `7d1e6c0b7cab1012ecf6c4db65915a68f7c24180`, tree `c7a454ae7d3b3fc5de75cacdf3bd47301236d58c`, subject tree `9f5156101735634c0a6bb0dae1cadf0124886209`)
- Initial implementation commit: `87f1009` (full commit `87f10092e020176cc2768640350b1e59cd285c53`, tree `1cce521da2e9193d03ad1d9fcaefc97b8f741296`, subject tree `44629125801edd04f17c75cead0828379944bbef`)
- Environment: Node v26.12.0, npm 11.20.0, macOS
- Mode: bootstrap manual verification per design revision 10 §14

## Full local verification

Command: `npm run verify` (run from task worktree at implementation commit `87f1009` clean subject tree)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-006-verify.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 138 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 55 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include='src/core/**' --test-coverage-include='src/app/**' test/unit test/e2e` | 0 | 193 tests passed, 0 failed; 99.84% lines, 97.29% branches, 99.66% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

## Coverage detail

- `src/app/reconciler.ts`: 99.73% lines, 90.97% branches, 98.31% functions
- `src/app/verifier.ts`: 100% lines, 99.30% branches, 100% functions
- `src/app/verification-producer.ts`: 100% lines, 100% branches, 100% functions
- `src/core/status.ts`: 99.46% lines, 95.47% branches, 100% functions
- `src/core/errors.ts`: 100% lines, 100% branches, 100% functions
- `src/core/artifacts.ts`, `src/core/binding.ts`, `src/core/changelog.ts`, `src/core/config.ts`, `src/core/evidence.ts`, `src/core/github.ts`, `src/core/verification.ts`: 100% lines, 100% branches, 100% functions
- `src/core/sandbox.ts`: 100% lines, 99.47% branches, 100% functions (pre-existing platform-only `process.getuid` fallback)
- All included files: 99.84% lines, 97.29% branches, 99.66% functions
- Residual uncovered defensive lines: `src/app/reconciler.ts:1225-1226` (canonical checkout skip in branch deletion loop after an earlier `BRANCH_CHECKED_OUT` blocker prevents reaching cleanup) and `1455-1456` (invalid commit-SHA guard in `#diffPaths` when signed payload validators already require 40-character Git SHAs); plus defensive optional-field branches in `src/core/status.ts` task derivation/validation.

Ports under `src/ports/` and adapters under `src/adapters/` are outside the configured core/app coverage include but are exercised behaviorally by the unit and e2e suites: real filesystem `FileGuard`/`FileLockManager` behavior (including cross-process crash release, concurrent acquire/takeover races, atomic writes, corrupt lock/counter rejection, and durable active-task blocking), `SystemClock`, and `GitCliAdapter.status` untracked-file path reporting used by the verifier worktree test. No tests contact real GitHub.

## Dependency and clean install check

`fs-ext@2.1.1` was added as an exact runtime dependency for OS-level `flock`. A clean `npm ci` from only `package.json`/`package-lock.json` in a temporary directory exited `0` and built `node_modules/fs-ext/build/Release/fs_ext.node`; npm emitted its install-script allowlist warning for `fs-ext` (`node-gyp configure build`). Log captured at `/private/tmp/opencode/task-006-npm-ci.log`.

## Notes

- `FileLockManager` serializes all lock/counter mutations through `GuardPort` (async `fs-ext.flock` on a persistent guard file with an in-process queue and pending-operation keepalive), uses atomic temp+`fsync`+rename writes, updates fencing counters durably, requires both heartbeat expiry and owner inactivity for stale takeover under the guard, and rejects stale owners delayed past takeover. Remote-host liveness fails closed; dead same-host PIDs count as inactive.
- `src/core/status.ts` ignores mutable header `Status` when parsing artifact snapshots, honors only exact pinned historical bootstrap approvals for requirements r5/architecture r7, restricts unsigned bootstrap task records to tasks 001-009, rebuilds/detects missing/drifted/tampered projections without trusting stored JSON, validates branch ownership projections, derives durable active tasks from cleanup-pending/open PRs/local branches/task evidence excluding merged task IDs, and computes next actions.
- `Verifier` runs the requested check set through the task-004 producer/sandbox with tree binding and unique run IDs; verification currency gates remain owned by task-007.
- `Reconciler` fetches remote refs, recovers stale locks, reads GitHub PRs/tags, verifies signed evidence with pinned bootstrap allowlist checks, reconciles authoritative review/comment IDs + commit SHA + marker + body digest, rebuilds/compares artifact and cleanup projections (read-only for `status()`/`deriveActiveTask()`), cleans merged task/release branches idempotently with ownership/head/tag/dirty-worktree blockers and retryable cleanup-pending state, and reports existing external state without repeating completed actions.
- Independent review records for this task will be recorded under `.loom/evidence/reviews/` as evidence-only commits preserving final subject tree `44629125801edd04f17c75cead0828379944bbef`.
