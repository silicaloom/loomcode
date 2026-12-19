# Independent Review: PR #8, Round 1

- Pull request: #8 (`task/task-004-sandbox-verify` -> `release/v0.1.0`)
- Base: `6adb11d3bd3a42ae4caef58361f4a98c31cd0d88` (full tree `1de9d896008a361ba88394f51ab85989e1895992`; subject tree excluding `.loom/evidence/**` `f1c13716a53898301b4a0f21b8430e4642a1b8ec`)
- Reviewed head: `a652faca5e7679ec541f0e41df3be7c09904cd6f` (full tree `9a408d1eb5463d35b3136ead56c2e5354115fdd0`; subject tree excluding `.loom/evidence/**` `c37618469a1b19bb54b1426e89efee198c258321`)
- Reviewer: fresh-context independent review subagent (`ses_d71f40ae7ffenaRwpfjs864GAD`), read-only detached worktree `/private/tmp/opencode/review-pr8-r1`
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. **Linux timeout/abort process-group kill does not terminate descendants created by the sandboxed command.** Bubblewrap's `--new-session` puts the command in a new session/process group distinct from the detached outer `/usr/bin/env`/`bwrap` group killed by `process.kill(-child.pid, "SIGKILL")`. Killing the outer group stops the bwrap monitor and the direct child via `--die-with-parent`, but grandchildren spawned by the verification command can remain alive on Linux. The real timeout test's grandchild liveness assertion would fail on a Linux host with `bwrap`; the Linux shim test did not exercise timeout/abort. Fix by walking/killing the full descendant tree while preserving `--new-session`, and add Linux conditional timeout/abort coverage.
2. **Linux child environment is not the fixed allowlist and Linux signal/exit semantics differ from the tested contract.** Bubblewrap injects `PWD=<cwd>` before executing the command, so the child sees an extra variable despite the fixed allowlist. Bubblewrap also propagates a signalled child as exit status `128 + signal` (`SIGTERM` -> `exitCode: 143, signal: null`) rather than dying from the signal. Additionally, the Linux init-failure check (`/^bwrap:/m`) misclassifies `bwrap: execvp ...` missing-command failures as `SandboxUnavailableError` instead of a normal failed command result. Fix by guaranteeing the allowlist inside the Linux sandbox, defining/testing honest Linux signal mapping, and narrowing init-failure classification to actual sandbox setup errors.
3. **Linux conditional real-sandbox e2e test is macOS-only and fails on Linux.** `real sandbox denies keychain CLI execution and keychain IPC` unconditionally runs `/usr/bin/security` (missing on Linux), which then triggers the misclassified bwrap `execvp` error; the Python keychain IPC probe is macOS-only, so Linux has no real-sandbox credential CLI/socket denial probe. Make the test platform-aware or split by platform and add Linux credential CLI/D-Bus denial checks when bwrap is available.
4. **Secret redaction gap for required named patterns.** `redactSecrets` only matched unquoted `NAME=value`. Probes `ARK_API_KEY: ark-secret-value`, `GITHUB_TOKEN: plain-github-token`, `ARK_API_KEY="ark-secret-value"`, and `{"ARK_API_KEY":"ark-secret-value"}` were left unredacted, so those secrets could reach `outputSummary` and signed verification evidence. Broaden the built-in assignment pattern for colon delimiter, quoted values, and JSON/map-like forms, with tests for each form.

## Non-blocking suggestions

- Normalize any failed/timed-out/aborted verification result to a nonzero integer exit code defensively (a `SandboxPort` result with `exitCode: 0, timedOut: true` produced `passed: false, exitCode: 0`).
- Avoid duplicate summary markers (`[aborted]\n[aborted]` from pre-aborted producer evidence) and enforce the output bound after marker insertion.
- Cover the producer's `AbortSignal` pass-through branch with a test.
- Wrap temp sandbox-home setup failures (`mkdtemp`) as `SandboxUnavailableError` fail-closed errors.
- Custom `trustConfigPath` must be passed explicitly in `protectedPaths` by composing services; documented honestly in implementation notes.
- Avoid leaving created parent directories under the developer's real worktree root after the default-worktree-root e2e test.
- Record `.loom/evidence/reviews/pr-8-r1.md` in an evidence-only commit before merge.
- Consider allowing runner-level Linux credential tool extensions and adding common tools (`op`, `bw`, `keepassxc-cli`, etc.).

## Verification summary

- **Scope/tree checks:** test commit `df3dc21225563d146b5b89fdb0916efca890799f` changed only `test/unit/*`, `test/e2e/*`, `test/helpers/*`; implementation commit `d44358d60f3b440b35a52d696ada95dc2c05244a` added implementation files and `implementation-notes.md`; evidence commit `a652fac...` changed only `.loom/evidence/tdd/task-004-bootstrap.md` and `.loom/evidence/verification/task-004-bootstrap.md`, preserving subject tree `c37618469a1b19bb54b1426e89efee198c258321`.
- **SHA/tree recomputation:** independently recomputed base, test, implementation, and head full/subject trees; all recorded values match evidence files.
- **Full verification (`npm run verify` in review worktree):** exit `0`; format/lint/typecheck pass; unit `91/91`; e2e `33/33` (real macOS sandbox-exec tests executed, no skips); coverage `124/124` with 100% lines / 99.61% branches / 100% functions; smoke `1/1`; changelog up to date. Matches recorded verification evidence.
- **Independent red evidence:** extracted `df3dc21` into `/private/tmp/opencode/review-pr8-r1-red` and ran unit (exit `1`; `tests 91, pass 75, fail 16`) and e2e (exit `1`; `tests 33, pass 29, fail 4`); failures are genuine missing-module/contract failures matching recorded red counts.
- **Edge-case probes:** macOS keychain IPC probe failed inside sandbox (`-25307`, exit `1`) and outside returned `0`; environment probe showed only allowlisted keys plus OS-injected `__CF_USER_TEXT_ENCODING`; producer invalid-input probe made zero runner/sign/write calls; pre-aborted producer probe reproduced duplicate `[aborted]` marker; redaction/timeout exit-code-0 probes reproduced findings above.
- **Scope/ownership:** no task-002 schema/domain changes; no currency/required-check ownership added; uses `DOMAINS.pluginVerification` and `validateVerificationPayload`.
