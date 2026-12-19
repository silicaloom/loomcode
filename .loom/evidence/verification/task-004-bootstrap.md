# Bootstrap Verification Evidence: task-004

- Task: `task-004` (US-04 Sandboxed verification with signed evidence)
- Branch: `task/task-004-sandbox-verify`
- Release base: `release/v0.1.0` at `6adb11d3bd3a42ae4caef58361f4a98c31cd0d88` (subject tree excluding `.loom/evidence/**` `f1c13716a53898301b4a0f21b8430e4642a1b8ec`)
- Verified commit: `41e4226` (full commit `41e42266344029a03fbb07467545ba04d71b788c`, tree `65e5ca899ac05e364f53ae2c878d344d77d1aab3`)
- Subject tree: `147008c853f38c5549a5fa7baaddb0a52f353905` (excluding `.loom/evidence/**`)
- Initial implementation commit: `d44358d` (full commit `d44358d60f3b440b35a52d696ada95dc2c05244a`, tree `3ce939e24a41bd0285552821d400b408cc4ba98e`, subject tree `c37618469a1b19bb54b1426e89efee198c258321`)
- Final test commit: `1691def` (full commit `1691deffa1dc73f74bfe9a1655b6f3b64f019979`, tree `30b4035bf0e91949e7afef4004083108b3227321`, subject tree `6b47d24720c05cc62e2f361ed8e6b1fdc9df38b6`)
- Environment: Node v26.12.0, npm 11.20.0, macOS (real `sandbox-exec` integration tests executed; Linux `bwrap` integration tests conditional, Linux profiles/runner paths covered by unit tests and shims)
- Mode: bootstrap manual verification per design revision 10 §14

## Full local verification

Command: `npm run verify` (run from task worktree at implementation commit `41e4226`, after review round 1 fixes)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-004-review1-verify.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 92 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 33 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include='src/core/**' --test-coverage-include='src/app/**' test/unit test/e2e` | 0 | 125 tests passed, 0 failed; 100% lines, 99.87% branches, 100% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

## Coverage detail

- `src/app/verification-producer.ts`: 100% lines, 100% branches, 100% functions
- `src/core/sandbox.ts`: 100% lines, 99.39% branches, 100% functions
- `src/core/verification.ts`: 100% lines, 100% branches, 100% functions
- `src/core/artifacts.ts`, `src/core/binding.ts`, `src/core/changelog.ts`, `src/core/config.ts`, `src/core/errors.ts`, `src/core/evidence.ts`: 100% lines, 100% branches, 100% functions
- All included files: 100% lines, 99.87% branches, 100% functions

Ports under `src/ports/` and adapters under `src/adapters/` are outside the configured core/app coverage include but are exercised behaviorally by the unit and e2e suites: real macOS sandbox isolation tests (protected file reads/writes, trust paths, symlink escape, network denial, keychain CLI/IPC denial, default worktree root accessibility), timeout/process-group and Linux new-session descendant kill, aborts, bounded output, exit/signal capture, environment sanitization (including Linux inner env allowlist), redaction, fail-closed sandbox unavailability, and Linux argument/runner shims.

## Notes

- `SandboxedProcessRunner` validates argv-only requests with no config env/shell extension, executes only inside macOS `sandbox-exec` or Linux `bwrap`, wipes inherited environment with `/usr/bin/env -i` plus the fixed seven-variable allowlist (overriding `HOME`/`TMPDIR` to a temporary sandbox home) and repeats the allowlist wrapper inside the Linux sandbox so bwrap-injected variables cannot reach the command, kills the full descendant process tree including descendant process groups on timeout/abort, bounds output capture with deduplicated markers, captures exit/signal, redacts secrets in output/errors, and fails closed with `SandboxUnavailableError` when the sandbox is unavailable or initialization fails while treating `bwrap: execvp ...` command lookup failures as normal failed results.
- macOS profiles deny network, protected-path reads/writes, keychain mach-lookup services, and credential CLI process-exec; Linux args unshare network, hide `/home`, `/tmp`, `/run/user/<uid>`, and `/run/dbus` via tmpfs, re-bind the worktree cwd and sandbox home (with deferred protected-path tmpfs hiding for paths inside re-bound targets), and shadow existing credential CLI tools with `/dev/null` (including common password-manager CLIs and runner-level `credentialTools` extensions). Linux signalled commands are reported honestly as bwrap's propagated `128+signal` exit code with `signal: null`.
- `VerificationEvidenceProducer` validates check inputs before running, produces signed envelopes in `loomcode/plugin-verification/v1` bound to the requested subject/candidate tree kind and base commit, maps signaled/timed-out/aborted/failed runs to `passed: false` with normalized integer nonzero exit codes and redacted bounded summaries, and persists envelopes through `WorkspaceStore` at `.loom/evidence/verification/<boundTreeSha>-<runId>.json`. Currency and required-check policy remain owned by task-007.
- Independent review records for PR #8 are recorded under `.loom/evidence/reviews/` as evidence-only commits preserving final subject tree `147008c853f38c5549a5fa7baaddb0a52f353905`.
