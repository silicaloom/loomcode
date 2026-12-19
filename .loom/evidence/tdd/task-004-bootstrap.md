# Bootstrap TDD Evidence: task-004

- Task: `task-004` (US-04 Sandboxed verification with signed evidence)
- Branch: `task/task-004-sandbox-verify`
- Release base: `release/v0.1.0` at `6adb11d3bd3a42ae4caef58361f4a98c31cd0d88` (subject tree excluding `.loom/evidence/**` `f1c13716a53898301b4a0f21b8430e4642a1b8ec`)
- Bootstrap mode: unsigned manual evidence per design revision 10 §14
- Initial test-only commit: `df3dc21` (full commit `df3dc21225563d146b5b89fdb0916efca890799f`, tree `a0a12f212013234bf54f5e367a96319e2cb63e93`, subject tree excluding `.loom/evidence/**` `d1ba3a8a298335e17ce2e540db514d0b59365d6c`)
- Initial implementation commit: `d44358d` (full commit `d44358d60f3b440b35a52d696ada95dc2c05244a`, tree `3ce939e24a41bd0285552821d400b408cc4ba98e`, subject tree excluding `.loom/evidence/**` `c37618469a1b19bb54b1426e89efee198c258321`)
- Review round 1 fix test-only commit: `1691def` (full commit `1691deffa1dc73f74bfe9a1655b6f3b64f019979`, tree `30b4035bf0e91949e7afef4004083108b3227321`, subject tree excluding `.loom/evidence/**` `6b47d24720c05cc62e2f361ed8e6b1fdc9df38b6`)
- Review round 1 fix implementation commit: `41e4226` (full commit `41e42266344029a03fbb07467545ba04d71b788c`, tree `65e5ca899ac05e364f53ae2c878d344d77d1aab3`, subject tree excluding `.loom/evidence/**` `147008c853f38c5549a5fa7baaddb0a52f353905`)
- Review round 2 fix test-only commit: `d638207` (full commit `d6382072236ad28fd7f064e163cf48ce0b02cc0e`, tree `58c20f9af5aa8927aafdb2146cac53a1ddcf95d8`, subject tree excluding `.loom/evidence/**` `ae1d854f751971c442fabc8a5a5c93dfc3de8179`)
- Review round 2 fix implementation commit: `2b4c57a` (full commit `2b4c57a0d9b2b233364dfb80b200b76da58e856d`, tree `8cac0c83fa3e6830171792763f6ccf2334291797`, subject tree excluding `.loom/evidence/**` `2d1ea1ccc592dacb1661585af4f98422dc889ef9`)
- Review round 3 fix test-only commit: `b3fc90e` (full commit `b3fc90e8b101614b145af51141c0ec7be7fea03a`, tree `0bf6214269284ed2821e12be8f20b19fa6f9dd85`, subject tree excluding `.loom/evidence/**` `5e2358fa20e61d6788d068197b8791e65179b2cc`)
- Review round 3 fix implementation commit: `ec6159f` (full commit `ec6159fa1c4e68d8f1276a9dd6fcfcdf40922b86`, tree `b12c13d32c95225433e8fbad7559d9b6928b4534`, subject tree excluding `.loom/evidence/**` `0be3d45f676b98e830bd114a3f8871310dbb3185`)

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

## Review round 1 fix cycle

Independent review round 1 (`CHANGES_REQUESTED`, recorded in `.loom/evidence/reviews/pr-8-r1.md`) required fixes for Linux timeout/abort descendant termination under `bwrap --new-session`, Linux child environment/signal/init-failure semantics, platform-aware Linux credential isolation tests, and broader secret redaction forms. Test-only commit `1691def` adds only test changes under configured test paths (`test/unit/`, `test/e2e/`, `test/helpers/`) covering those findings plus output-marker dedup/bounds and payload exit-code normalization.

Red run executed from clean test-only commit `1691def` with task-004 implementation changes stashed/absent:

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 92`, `pass 88`, `fail 4`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `1`
  - Result: `tests 33`, `pass 32`, `fail 1`

Failure nature: genuine contract failures for the review findings — unredacted colon/quoted/JSON secrets, failed payload returning `exitCode: 0`, Linux bwrap invocation missing inner env allowlist wrapper and credential-tool extension, Linux new-session descendant surviving timeout kill, and duplicate `[aborted]` summary marker in signed evidence.

Round 1 red logs captured locally:

- `/private/tmp/opencode/task-004-review1-red-unit.log`
- `/private/tmp/opencode/task-004-review1-red-e2e.log`

Green verification after implementation commit `41e4226`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 92`, `pass 92`, `fail 0`
- E2E: `tests 33`, `pass 33`, `fail 0`
- Coverage run: `tests 125`, `pass 125`, `fail 0`
- Coverage: all included core/app files 100% lines / 99.87% branches / 100% functions (`src/app/verification-producer.ts` 100/100/100, `src/core/sandbox.ts` 100/99.39/100, `src/core/verification.ts` 100/100/100, plus existing core files 100/100/100)
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Round 1 green verification log captured locally:

- `/private/tmp/opencode/task-004-review1-verify.log`

## Review round 2 fix cycle

Independent review round 2 (`CHANGES_REQUESTED`, recorded in `.loom/evidence/reviews/pr-8-r2.md`) required fixes for the Linux real-host mount plan (macOS-only default paths, `--tmpfs` on regular files, symlink credential tool destinations) and fail-closed classification of all bubblewrap setup errors. Test-only commit `d638207` adds only test changes under configured test paths covering protected-file mounts, symlink credential tool resolution, platform-filtered default Linux paths, missing-path skipping, base tmpfs filtering, expanded `bwrap:` init-failure classification, positive sandbox-alive controls in real sandbox e2e tests, Linux symlink credential CLI denial, and D-Bus directory emptiness checks.

Red run executed from clean test-only commit `d638207` with task-004 implementation changes stashed/absent:

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 92`, `pass 90`, `fail 2`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `0`
  - Result: `tests 33`, `pass 33`, `fail 0` (macOS real sandbox positive controls pass pre-fix; new Linux-only real-sandbox branch is conditional on `bwrap`, which is absent locally, while the Linux mount plan and classification defects are captured by the failing unit shims)

Failure nature: genuine contract failures for round 2 findings — `buildLinuxSandboxArgs` did not support protected-file `/dev/null` binds or filtered base tmpfs paths, and the Linux runner shim observed macOS-only keychain paths, `--tmpfs` on a regular trust file, and unresolved symlink credential-tool destinations while failing to classify `bwrap: Can't mkdir parents...`/`Destination is not a directory...`/symlink mount errors as `SANDBOX_UNAVAILABLE`.

Round 2 red logs captured locally:

- `/private/tmp/opencode/task-004-review2-red-unit.log`
- `/private/tmp/opencode/task-004-review2-red-e2e.log`

Green verification after implementation commit `2b4c57a`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 92`, `pass 92`, `fail 0`
- E2E: `tests 33`, `pass 33`, `fail 0`
- Coverage run: `tests 125`, `pass 125`, `fail 0`
- Coverage: all included core/app files 100% lines / 99.88% branches / 100% functions (`src/app/verification-producer.ts` 100/100/100, `src/core/sandbox.ts` 100/99.47/100, `src/core/verification.ts` 100/100/100, plus existing core files 100/100/100); residual uncovered branch is the platform-only `process.getuid` fallback
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Round 2 green verification log captured locally:

- `/private/tmp/opencode/task-004-review2-verify.log`

## Review round 3 fix cycle

Independent review round 3 (`CHANGES_REQUESTED`, recorded in `.loom/evidence/reviews/pr-8-r3.md`) found one blocking regression: the Linux runner passed an empty classified protected-directory array to `buildLinuxSandboxArgs`, which rejected empty `protectedPaths`, breaking file-only, missing-only, and clean-home Linux hosts. Test-only commit `b3fc90e` adds only test changes under configured test paths covering Linux empty protected-directory lists with protected files, clean-home/file-only/missing-only runner paths, generalized bind parent-directory creation for any base tmpfs prefix (including `/run/user/<uid>` and nested base paths), and base tmpfs path resolution.

Red run executed from clean test-only commit `b3fc90e` with task-004 implementation changes stashed/absent:

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 92`, `pass 90`, `fail 2`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `0`
  - Result: `tests 33`, `pass 33`, `fail 0`

Failure nature: genuine contract failures for the round 3 finding — `buildLinuxSandboxArgs` rejected empty `protectedPaths` with `SANDBOX_INVALID`, the Linux runner failed on clean-home/file-only/missing-only protected paths, and bind parent directories were not created for base tmpfs prefixes outside `/home` and `/tmp`.

Round 3 red logs captured locally:

- `/private/tmp/opencode/task-004-review3-red-unit.log`
- `/private/tmp/opencode/task-004-review3-red-e2e.log`

Green verification after implementation commit `ec6159f`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 92`, `pass 92`, `fail 0`
- E2E: `tests 33`, `pass 33`, `fail 0`
- Coverage run: `tests 125`, `pass 125`, `fail 0`
- Coverage: all included core/app files 100% lines / 99.88% branches / 100% functions (`src/app/verification-producer.ts` 100/100/100, `src/core/sandbox.ts` 100/99.47/100, `src/core/verification.ts` 100/100/100, plus existing core files 100/100/100); residual uncovered branch is the platform-only `process.getuid` fallback
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Round 3 green verification log captured locally:

- `/private/tmp/opencode/task-004-review3-verify.log`

## Evidence-only commits

Bootstrap and review evidence commits change only `.loom/evidence/**`, preserving final implementation subject tree `0be3d45f676b98e830bd114a3f8871310dbb3185` (excluding `.loom/evidence/**`). Independent review history is recorded under `.loom/evidence/reviews/` with concrete PR and round numbers; round 1 record is `.loom/evidence/reviews/pr-8-r1.md`, round 2 record is `.loom/evidence/reviews/pr-8-r2.md`, round 3 record is `.loom/evidence/reviews/pr-8-r3.md`, and subsequent rounds are recorded as they complete.
