# Task 006 Implementation Notes

## Summary

- Added `fs-ext@2.1.1` as a runtime dependency for OS-level `flock` guards and verified that a clean `npm ci` builds `node_modules/fs-ext/build/Release/fs_ext.node`; npm reports the existing install-script allowlist warning for `fs-ext` (`node-gyp configure build`).
- Added `LockError`, `StateError`, `VerificationError`, and `ReconcileError` in `src/core/errors.ts`, preserving the `LoomError` code/path/nextAction/custom context contract.
- Added `ClockPort` (`src/ports/clock.ts`), `SystemClock` (`src/adapters/system-clock.ts`), and lock/guard contracts (`src/ports/lock.ts`).
- Added `FileGuard` and `FileLockManager` in `src/adapters/file-lock.ts`:
  - `FileGuard` uses async `fs-ext.flock` on a persistent guard file (released by the OS when a process crashes), an in-process promise queue, a keepalive timer while a guard operation is pending so Node does not exit early, unlock in `finally`, and strict option validation.
  - All lock/counter mutations run under the guard with atomic temporary-file + `fsync` + rename writes. Lock records contain owner host/PID, task/run identity, heartbeat timestamp, and fencing token; counter increments are durable.
  - `acquire` rejects concurrent active tasks, including tasks derived from durable `.loom` state. `renew`, `release`, `assertFencing`, and `runFenced` reject stale tokens so an owner delayed past takeover cannot mutate the new owner's lock.
  - Stale takeover re-reads and validates heartbeat expiry and owner inactivity under the guard with a single winner. Renewal/release racing takeover is serialized so neither can remove a new owner's lock. Remote-host liveness fails closed; dead same-host PIDs are treated as inactive. Corrupt lock/counter files fail closed with `LOCK_INVALID`, while `recoverStale` only removes verified stale locks.
- Added `src/core/status.ts`:
  - Artifact snapshot parsing (document/task headers, content hashes, optional target release/branch) ignores the mutable header `Status` line.
  - Exact pinned historical bootstrap approvals for requirements r5 and architecture r7; unsigned bootstrap task records are restricted to tasks 001-009 with no new allowlist entries.
  - Derived artifact status projection with supersession, approvals, authoritative signed reviews, acceptance, verification, task bootstrap records, tags, lifecycle categories, provenance, and strict validators.
  - Projection comparison distinguishes missing, drifted, and tampered state without trusting stored JSON. Branch ownership projection parsing validates repository/branch/remote/role/task/PR/head metadata.
  - Durable active-task derivation prioritizes cleanup-pending work, then open task PRs, local task branches, and task evidence while excluding merged task IDs. `computeNextAction` prioritizes blockers, cleanup-pending, active task, projection rebuilds, and ready state.
  - Branch task-ID extraction accepts release-style slugs containing dots (for example `task/plan-001-v0.1.0-planning`).
- Added `src/app/verifier.ts`: validates verifier options and requests, selects checks by explicit names xor PR-type union (or all checks), supports candidate-tree version binding, computes subject/candidate tree SHAs through `GitPort`, delegates each check to the task-004 verification evidence producer with unique run IDs, aggregates failures without skipping remaining checks, and validates producer results. Verification currency/current-stale evaluation remains owned by task-007.
- Added `src/app/reconciler.ts`:
  - Fetches remote refs when enabled, recovers stale locks, reads GitHub PRs/tags, discovers tracked artifacts, parses branch ownership, scans evidence with bootstrap policy checks, validates signed envelopes/payloads, verifies plugin/developer signatures, and reconciles signed reviews against authoritative GitHub review/comment IDs, commit SHA, marker, and body digest.
  - Builds artifact-status and cleanup projections from authoritative evidence/Git/GitHub state. `status()` and `deriveActiveTask()` reconcile read-only (`writeState: false`); state JSON is compared and rebuilt only through explicit `writeState` reconciliation, never trusted as a root of truth.
  - Cleans merged task/release branches idempotently with ownership checks, reviewed-head local/remote comparison, worktree dirty/checked-out detection, release tag existence/commit checks, and retryable cleanup-pending blockers for dirty worktrees, advanced/unowned branches, missing/mismatched tags, and failed worktree/branch/remote deletions. Dirty worktrees become actionable `WORKTREE_DIRTY` cleanup-pending records and resume idempotently after resolution.
  - Records stale evidence and blockers for unsigned late bootstrap records, malformed JSON/envelopes, missing keys, signature failures, authoritative review mismatches, and unavailable GitHub state; reports existing PR/review/merge/tag state to avoid duplicate external actions.
- Updated `GitCliAdapter.status` porcelain output to include `--untracked-files=all` so untracked verification evidence files are reported by their full path in worktrees.

## Tests

- Unit tests cover lock validation/fencing/takeover/race/crash/guard behavior, status parsing/projection/validators/active-task/next-action/bootstrap policy, verifier validation/selection/delegation/failure aggregation, reconciler validation/evidence/review reconciliation/cleanup/error paths, and error classes.
- E2E tests use real filesystem locks, temporary Git repositories, and fake GitHub gateways for lock/reload/cache-deletion/concurrent-start behavior, durable active-task blocking, projection rebuild/drift, ignored header `Status`, pinned bootstrap approvals/tasks 001-009, dirty cleanup-pending retry, advanced/unowned branch protections, release cleanup retry/idempotency, and real sandboxed verifier execution.
- `npm run verify` passes (193 tests). Coverage is 99.84% lines / 97.29% branches overall; every `src/core/**` and `src/app/**` module is at or above 90% lines and 90% branches.
- Residual uncovered defensive lines are limited to unreachable guards: `src/app/reconciler.ts:1225-1226` (canonical checkout skip inside deletion loop after an earlier `BRANCH_CHECKED_OUT` blocker prevents reaching cleanup) and `1455-1456` (invalid commit-SHA guard in `#diffPaths` when signed payload validators already require 40-character SHAs), plus defensive optional-field branches in `src/core/status.ts` task derivation/validation.

## Verification

See `.loom/evidence/tdd/task-006-bootstrap.md` and `.loom/evidence/verification/task-006-bootstrap.md`.

## Known limits carried to later tasks

- Verification evidence currency/current-stale gate evaluation belongs to task-007.
- Full TDD task state machine/PR gates, release candidate verification acceptance/tagging, and release-flow integration belong to task-008; task-006 provides lock, verifier, derived status/active-task, cleanup, and resume reconciliation primitives.
- Interactive/OpenCode adapter wiring for commands, role sessions, and the full orchestrator belongs to task-009.
