# Bootstrap TDD Evidence: task-006

- Task: `task-006` (US-06 single active task lock, verifier, and resume reconciliation)
- Branch: `task/task-006-lock-resume`
- Release base: `release/v0.1.0` at `add0ee4f579f9cb552ded43cde56eba3e3e787e8` (subject tree excluding `.loom/evidence/**` `2b6fef601d770bf0f61bc66489d09faf5eee4f88`)
- Bootstrap mode: unsigned manual evidence per design revision 10 §14
- Initial test-only commit: `c68f66d` (full commit `c68f66d142844cfb72b8521a7bc9e15d262d3348`, tree `ca8a097623552cf7485a6d0eedfd69c840b98162`, subject tree excluding `.loom/evidence/**` `a00748fca3e76f1e3b365da3053b7a1b4b33be27`, message `test: add task-006 lock, status, verifier, and resume tests`). During initial test authoring this test-only commit was amended from `1c323de` to `c68f66d` to correct a missing fixture declaration in `test/unit/status.test.ts`; the final test-only history is recorded below.
- Test refinement commit: `7d1e6c0` (full commit `7d1e6c0b7cab1012ecf6c4db65915a68f7c24180`, tree `c7a454ae7d3b3fc5de75cacdf3bd47301236d58c`, subject tree excluding `.loom/evidence/**` `9f5156101735634c0a6bb0dae1cadf0124886209`, message `test: strengthen task-006 error and reconciliation coverage`)
- Initial implementation commit: `87f1009` (full commit `87f10092e020176cc2768640350b1e59cd285c53`, tree `1cce521da2e9193d03ad1d9fcaefc97b8f741296`, subject tree excluding `.loom/evidence/**` `44629125801edd04f17c75cead0828379944bbef`, message `feat: add task lock, status, verifier, and resume reconciliation`)

## Tests written first

All test-only commits (`c68f66d`, `7d1e6c0`) contain only files under configured test paths (`test/unit/`, `test/e2e/`, `test/helpers/`), verified by `git show --stat`; none includes `src/` or `.loom/evidence/`.

- `test/helpers/task006.ts`: shared task-006 module loader/types for lock/status/verifier/reconciler, manual clock helper, and `assertTask006Error`.
- `test/unit/lock.test.ts`: `FileGuard` option validation, in-process serialization, unlock on errors, cross-process crash release while holding the guard; `FileLockManager` option/guard validation, fencing token acquisition/renewal/release, atomic counter/lock writes, corrupt lock/counter rejection, stale takeover requiring expired heartbeat and inactive owner with a single winner, serialized renew/release races against takeover in both orderings, delayed stale owner mutation rejection, default liveness/hostname/clock/runId generation, dead same-host PID handling, and durable active-task blocking.
- `test/unit/status.test.ts`: artifact snapshot parsing including ignored header `Status`, pinned bootstrap approvals exact-history/content validation, lifecycle categories, projection builder (supersession, approvals, authoritative signed reviews, acceptance, verification, task bootstrap records, tags), missing/drifted/tampered projection comparison, branch ownership validation, durable active-task derivation (cleanup-pending/open PR/local branch/evidence/merged exclusion), next-action prioritization, optional/malformed input rejection, and task-006 error classes.
- `test/unit/verifier.test.ts`: option/request validation, explicit check selection order/run IDs/bindings, PR-type union selection, default all checks, candidate-tree version binding, failure aggregation without skipping checks, generated run IDs, producer error propagation, config/clock/tree/producer-result error paths.
- `test/unit/reconciler.test.ts`: constructor validation, remote fetch/empty repository behavior, stale lock recovery, malformed state/invalid JSON/missing keys/unsigned late bootstrap rejection, tampered signature and authoritative GitHub review mismatch rejection, artifact/evidence/state/lock/review failure paths, Git discovery/worktree/GitHub failure blockers, cleanup blockers and retryable branch/worktree/tag cleanup failures, artifact fallback extraction, merged non-branch skip, detached worktrees, signed approval/acceptance/TDD/tag/version evidence verification, malformed envelope rejection, and unsigned review allowlist boundaries.
- `test/e2e/lock-resume.test.ts`: real filesystem lock use across plugin reload/cache deletion/concurrent starts, durable active-task blocking from reconciler, projection rebuild from signed evidence plus GitHub reconciliation and idempotent merged task/release branch cleanup, dirty-worktree cleanup-pending detection/resume, advanced/unowned branch protection and release cleanup retry, and verifier execution through the real sandbox and task-004 evidence producer in a real temporary worktree.

## Red phase

Red run executed from clean test-only commit `7d1e6c0` (all task-006 tests present; implementation files absent):

Commands:

- `node --test test/unit/lock.test.ts test/unit/status.test.ts test/unit/verifier.test.ts test/unit/reconciler.test.ts`
  - Exit code: `1`
  - Result: `tests 33`, `pass 0`, `fail 33`
- `node --test test/e2e/lock-resume.test.ts`
  - Exit code: `1`
  - Result: `tests 6`, `pass 0`, `fail 6`

Failure nature: genuine missing-module failures for task-006 implementation (`src/ports/lock.ts must exist` and the other task-006 modules/error classes). No implementation behavior was present to satisfy the tests.

Red logs captured locally:

- `/private/tmp/opencode/task-006-red-unit.log`
- `/private/tmp/opencode/task-006-red-e2e.log`

## Green phase

After implementation commit `87f1009`:

Command: `npm run verify`

- Exit code: `0`
- Format: Prettier check passed
- Lint: ESLint passed with no errors/warnings
- Typecheck: passed
- Unit: `tests 138`, `pass 138`, `fail 0`
- E2E: `tests 55`, `pass 55`, `fail 0`
- Coverage run: `tests 193`, `pass 193`, `fail 0`
- Coverage: all included core/app files 99.84% lines / 97.29% branches / 99.66% functions; every new/modified core/app module meets the 90% line and 90% branch floors (`src/app/reconciler.ts` 99.73% lines / 90.97% branches, `src/app/verifier.ts` 100% / 99.30%, `src/core/status.ts` 99.46% / 95.47%, `src/core/errors.ts` 100% / 100%)
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Green verification log captured locally:

- `/private/tmp/opencode/task-006-verify.log`

## Evidence-only commits

Bootstrap and subsequent review evidence commits change only `.loom/evidence/**`, preserving final implementation subject tree `44629125801edd04f17c75cead0828379944bbef` (excluding `.loom/evidence/**`). Independent review history is recorded under `.loom/evidence/reviews/` with concrete PR and round numbers.
