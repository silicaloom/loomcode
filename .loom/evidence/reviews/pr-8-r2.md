# Independent Review: PR #8, Round 2

- Pull request: #8 (`task/task-004-sandbox-verify` -> `release/v0.1.0`)
- Base: `6adb11d3bd3a42ae4caef58361f4a98c31cd0d88` (full tree `1de9d896008a361ba88394f51ab85989e1895992`; subject tree excluding `.loom/evidence/**` `f1c13716a53898301b4a0f21b8430e4642a1b8ec`)
- Reviewed head: `61b7cb5cad6123b0745cc4f913d9206ecfb7b2d2` (full tree `c4974f85ca7552d380e6548f3465c90b7052a5f9`; subject tree excluding `.loom/evidence/**` `147008c853f38c5549a5fa7baaddb0a52f353905`)
- Reviewer: fresh-context independent review subagent (`ses_d71e3e370ffeDtfGLb2Y7mh71S`), read-only detached worktree `/private/tmp/opencode/review-pr8-r2`
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. **Linux `bwrap` mount plan fails on a real Linux host with default and file-based protected paths.**
   - `defaultProtectedPaths()` in `src/adapters/sandbox-process.ts` unconditionally includes the macOS-only `/Library/Keychains` path and file paths such as `~/.local/share/opencode/auth.json`, `~/.netrc`, and `~/.git-credentials`.
   - `buildLinuxSandboxArgs()` emits every protected path not under `/home`, `/tmp`, `/run/user/<uid>`, or `/run/dbus` as `--tmpfs <path>`. Bubblewrap cannot create missing mount parents under the read-only `/` bind (`bwrap: Can't mkdir parents for /Library/Keychains: Read-only file system`), cannot `--tmpfs` an existing regular file (`bwrap: Destination is not a directory <path>`), and cannot `--ro-bind /dev/null` over a symlink credential tool (`bwrap: Can't mount on symlink destination <path>`).
   - The Linux real-sandbox tests pass an existing regular file `trust.json`/`trustConfigPath` as a protected path, so every command using those paths would fail at bwrap setup on a real Linux host; denial-only assertions could falsely pass on setup failure while success-required tests would fail.
2. **Linux initialization failures are not fail-closed `SandboxUnavailableError`s.**
   - `isLinuxSandboxInitFailure()` only matches a limited set of phrases, so bubblewrap errors such as `bwrap: Can't mkdir parents for ...` and `bwrap: Destination is not a directory ...` return a normal failed result (`exitCode: 1`) instead of throwing `SandboxUnavailableError`, violating the fail-closed sandbox-unavailable rule.

## Round-1 findings status (independently verified)

1. **Linux descendant kill under `--new-session`: fixed.** Shim timeout/abort probes killed direct child and grandchild; `/proc` parsing reviewed for Linux.
2. **Linux env/signal/init classification:** env allowlist wrapper, signal/exit semantics (`exitCode: 143, signal: null`), and `bwrap: execvp` normal-failure classification verified; broader init classification remains part of Blocking #2.
3. **Platform-aware credential e2e:** test code is platform-aware; real Linux execution remains blocked by Blocking #1.
4. **Redaction forms:** colon, quoted, JSON, single-quoted, spaced JSON, `sk-`, `ghp_`, and Bearer probes all redacted with no leakage.

## Non-blocking suggestions

- Add a positive control to Linux real-sandbox tests (e.g., `/bin/true` or an echo check with the same runner/protected paths) so sandbox-init failures cannot masquerade as successful denial assertions.
- Filter `defaultProtectedPaths` by platform, avoid relying on `--tmpfs` for file paths/symlink destinations, and add unit coverage for default Linux arguments (no macOS-only `/Library/Keychains`, no `--tmpfs` targets on regular files, symlink credential tools).
- Strengthen Linux D-Bus socket test so absence is proven rather than trivially true when the host has no sockets.
- Consider escaped-quote handling in JSON redaction and marker dedup based on exact marker lines rather than substring matching.
- Linux real-sandbox tests rely on `process.execPath` and PATH tools being outside `/home`; nvm-style installs under `/home` are a residual risk.
- Record `.loom/evidence/reviews/pr-8-r2.md` in an evidence-only commit after fixes/verdict.

## Verification summary

- **Fetch/refs:** PR #8 head `61b7cb5` on remote branch and PR ref; base `release/v0.1.0` at `6adb11d`.
- **Review worktree:** `/private/tmp/opencode/review-pr8-r2` detached at `61b7cb5`; `npm ci` succeeded.
- **Full verification (`npm run verify` in review worktree):** exit `0`; format/lint/typecheck pass; unit `92/92`; e2e `33/33` (real macOS `sandbox-exec` tests executed, no skips); coverage `125/125` with 100% lines / 99.87% branches / 100% functions (only uncovered branch `src/core/sandbox.ts:436` platform-only `getuid` fallback, justified); smoke `1/1`; changelog up to date.
- **Independent red evidence:** extracted test-only commit `1691def` into `/private/tmp/opencode/review-pr8-r2-red`; unit exit `1` (`tests 92, pass 88, fail 4`) and e2e exit `1` (`tests 33, pass 32, fail 1`), matching recorded failures.
- **Trees/SHAs independently recomputed:** base `6adb11d` full `1de9d89` / subject `f1c1371`; initial test `df3dc21` full `a0a12f2` / subject `d1ba3a8`; initial implementation `d44358d` full `3ce939e` / subject `c376184`; evidence `a652fac` full `9a408d1` / subject `c376184`; evidence `cb4fb98` full `134d99d` / subject `c376184`; round-1 test `1691def` full `30b4035` / subject `6b47d24`; round-1 implementation `41e4226` full `65e5ca8` / subject `147008c`; head `61b7cb5` full `c4974f8` / subject `147008c`. Recorded values match both bootstrap evidence files.
- **Scope/ownership:** test commits touch only `test/unit/`, `test/e2e/`, `test/helpers/`; implementation commits touch only implementation files plus `.loom/tasks/task-004/implementation-notes.md`; evidence commits touch only `.loom/evidence/**` and preserve subject tree `147008c853f38c5549a5fa7baaddb0a52f353905`. No task-002 schema/domain changes, no currency/required-check ownership added, no trust/secret values or mutable `Status` edits introduced.
- **Residual risk:** `bwrap` is not installed locally, so real Linux mount acceptance could not be executed; blocking finding is established from generated argv and upstream bubblewrap setup behavior. Linux `/proc` process-table parsing is untested locally (shim coverage used `ps` fallback on macOS).
