# Implementation Notes: task-004

- Task: `task-004` (US-04)
- Branch: `task/task-004-sandbox-verify`

## Summary

- Added `SandboxError` (`SANDBOX_INVALID`) and `SandboxUnavailableError` (`SANDBOX_UNAVAILABLE`) in `src/core/errors.ts`.
- Added `src/core/sandbox.ts` with the fixed environment allowlist (`PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, `CI`, `NO_COLOR`), argv-only request validation that rejects shell mode, request env extensions, unknown fields, bad paths, invalid timeouts, invalid output limits, and malformed signals, built-in redaction patterns for GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`), `Bearer` credentials, `sk-` keys, and `*TOKEN`/`*API_KEY`/`*SECRET`/`*PASSWORD` assignments, macOS `sandbox-exec` profile generation (network, protected path file read/write, keychain mach services, credential CLI process-exec), and Linux `bwrap` argv generation with network/IPC isolation and ordered mounts that re-expose the worktree/sandbox home after hiding `/home` and `/tmp` while hiding protected paths both before and after rebinding.
- Added `src/core/verification.ts` with verification check input validation, tree-kind/candidate binding normalization, safe evidence path generation (`.loom/evidence/verification/<boundTreeSha>-<runId>.json`), and verification payload building on top of task-002's `validateVerificationPayload`. Signalled, timed-out, aborted, and failed runs always map to `passed: false` with an integer nonzero exit code and redacted output summary markers.
- Added `src/ports/process.ts` with the `SandboxPort`/`ProcessRunner` request and result contracts (`exitCode`, `signal`, `stdout`, `stderr`, `outputSummary`, `timedOut`, `aborted`, `truncated`, timings).
- Added `SandboxedProcessRunner` in `src/adapters/sandbox-process.ts`: validates requests, resolves the OS sandbox binary from the allowlisted PATH, creates a temporary sandbox HOME, runs only through argv (no shell) inside `sandbox-exec -p <profile>` on macOS or `bwrap` on Linux, wipes inherited environment with `/usr/bin/env -i` plus only allowlisted values (including overriding `HOME`/`TMPDIR`), kills the detached process group on timeout/abort, bounds combined stdout/stderr capture with truncation reporting, captures exit codes/signals, redacts output/errors, and fails closed with `SandboxUnavailableError` on unsupported platforms, missing sandbox binaries, or sandbox initialization failures. Default protected paths cover LoomCode trust/config and local state directories, OpenCode auth, `gh`/SSH/netrc/git-credential files, keychains, keyrings, and password stores; callers can add custom protected paths such as a non-default trust config location.
- Added `VerificationEvidenceProducer` in `src/app/verification-producer.ts`: validates the check request before running anything, executes it through `SandboxPort`, builds the bound verification payload, signs it with the plugin key in domain `loomcode/plugin-verification/v1`, and persists the signed envelope through `WorkspaceStore` at the bound tree/run evidence path. It does not evaluate verification currency or required-check selection.
- Added unit tests covering sandbox validation, environment filtering, redaction patterns, macOS profile content, Linux mount ordering and deferred protected-path hiding, runner timeout/process-group kill, abort handling, bounded output, exit/signal capture, fail-closed behavior (including Linux missing/failing `bwrap` shims), verification payload validation/error paths, error class defaults, and producer constructor validation.
- Added real sandbox e2e tests covering protected file reads/writes, trust-path reads, symlink escapes, network denial, credential CLI/keychain IPC denial, default worktree root accessibility, and signed subject/candidate verification evidence persistence for passing and failing checks.

## Verification

See `.loom/evidence/verification/task-004-bootstrap.md` and `.loom/evidence/tdd/task-004-bootstrap.md`.

## Known limits carried to later tasks

- Verification currency (`isVerificationCurrent` for release-notes-only commits/evidence-only base advances), required-check selection per PR type, and gate consumption are owned by task-007; `VerificationEvidenceProducer` only produces signed evidence bound to the requested tree kind/base and leaves policy evaluation to those gates.
- `Verifier` orchestration and configured-check execution wiring are owned by task-006, delegating bound-evidence production to this producer.
- Merged-tree verification payload production (release PR merge flow) is owned by task-008; this task's producer emits standard check verification payloads validated by task-002's `validateVerificationPayload`.
- Linux real `bwrap` integration tests run conditionally when `bwrap` exists; local bootstrap verification runs the real macOS `sandbox-exec` tests and exercises Linux argument construction plus runner behavior through unit shims.
- The runner protects the standard LoomCode config trust path by default; a custom `trustConfigPath` must be supplied through `protectedPaths` by the composing service (tests pass the custom path explicitly).
- macOS injects `__CF_USER_TEXT_ENCODING` into Node child processes during startup; the runner's explicit `/usr/bin/env -i` allowlist prevents inherited variables (including coverage variables) from reaching the sandboxed command, and the macOS test filters only that OS-injected variable from strict key assertions.
