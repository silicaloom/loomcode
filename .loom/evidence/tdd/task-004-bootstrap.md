# Bootstrap TDD Evidence: task-004

- Task: `task-004` (US-04 Sandboxed verification with signed evidence)
- Branch: `task/task-004-sandbox-verify`
- Release base: `release/v0.1.0` at `6adb11d3bd3a42ae4caef58361f4a98c31cd0d88` (subject tree excluding `.loom/evidence/**` `f1c13716a53898301b4a0f21b8430e4642a1b8ec`)
- Bootstrap mode: unsigned manual evidence per design revision 10 §14
- Final test-only commit: `df3dc21` (full commit `df3dc21225563d146b5b89fdb0916efca890799f`, tree `a0a12f212013234bf54f5e367a96319e2cb63e93`, subject tree excluding `.loom/evidence/**` `d1ba3a8a298335e17ce2e540db514d0b59365d6c`)
- Implementation commit: `d44358d` (full commit `d44358d60f3b440b35a52d696ada95dc2c05244a`, tree `3ce939e24a41bd0285552821d400b408cc4ba98e`, subject tree excluding `.loom/evidence/**` `c37618469a1b19bb54b1426e89efee198c258321`)

## Tests written first

Test-only commit `df3dc21` contains only files under configured test paths:

- `test/unit/sandbox-core.test.ts`: core sandbox validation (argv-only, shell/env/extra-field rejection, bounds, malformed signal/options), fixed environment allowlist and HOME/TMPDIR override, built-in redaction for all GitHub token prefixes, bearer tokens, `sk-` keys, and token/API-key/secret/password assignments, macOS profile denials (network, protected paths, keychain services, credential CLI tools, escaping), Linux bwrap argv ordering with `/home` and `/tmp` hiding, re-bound worktree/sandbox home, deferred protected-path hiding after binds, credential tool shadowing and network unshare, verification check input validation/payload binding/evidence paths, malformed run-result rejection, signalled/timed-out/aborted evidence mapping, error-class defaults, and producer constructor validation.
- `test/unit/sandbox-runner.test.ts`: real macOS sandbox execution with sanitized environment and redacted stdout/stderr/summary, bounded combined output/truncation, process-group kill on timeout with child termination and exit/signal capture, pre- and mid-run abort handling, fail-closed unsupported platform/missing binary/sandbox init failure/invalid inputs, plus Linux bwrap invocation/env/fail-closed coverage through executable shims.
- `test/e2e/sandbox-isolation.test.ts`: real OS sandbox integration tests for direct protected file reads/writes, trust-path reads, symlink escapes, network denial, default worktree root accessibility, and keychain CLI/keychain IPC denial (conditional on OS sandbox availability; macOS `sandbox-exec` verified locally, Linux `bwrap` when present).
- `test/e2e/verification-evidence.test.ts`: end-to-end producer test in a real task worktree verifying signed subject/candidate verification evidence persisted at the bound tree/run path, signature/domain/fingerprint and payload validation, redacted failing output, subject tree stability, and invalid input producing no evidence file.
- `test/helpers/sandbox.ts`, `test/helpers/keys.ts`: shared module loaders, sandbox availability detection, error assertions, and validation module type updates.

## Red phase

Red run executed from clean test-only commit `df3dc21` with task-004 implementation files stashed/absent:

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 91`, `pass 75`, `fail 16`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `1`
  - Result: `tests 33`, `pass 29`, `fail 4`

Failure nature: genuine missing-module/contract failures for task-004 implementation (`src/core/sandbox.ts must exist`, `src/core/verification.ts must exist`, `src/adapters/sandbox-process.ts must exist`, `src/app/verification-producer.ts must exist`, and missing sandbox error classes). The 75 passing unit tests and 29 passing e2e tests are the task-001/task-002/task-003 baseline.

Red logs captured locally during bootstrap:

- `/private/tmp/opencode/task-004-red-unit-final.log`
- `/private/tmp/opencode/task-004-red-e2e-final.log`

## Green phase

After implementation commit `d44358d`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 91`, `pass 91`, `fail 0`
- E2E: `tests 33`, `pass 33`, `fail 0`
- Coverage run: `tests 124`, `pass 124`, `fail 0`
- Coverage: all included core/app files 100% lines / 99.61% branches / 100% functions (`src/app/verification-producer.ts` 100/90/100, `src/core/sandbox.ts` 100/99.25/100, `src/core/verification.ts` 100/100/100, plus existing core files 100/100/100)
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Green verification log captured locally:

- `/private/tmp/opencode/task-004-verify-final.log`

## Evidence-only commits

Bootstrap and review evidence commits change only `.loom/evidence/**`, preserving final implementation subject tree `c37618469a1b19bb54b1426e89efee198c258321`. Independent review history is recorded under `.loom/evidence/reviews/` with concrete PR and round numbers once the task PR is opened; round 1 record is `.loom/evidence/reviews/pr-8-r1.md`.
