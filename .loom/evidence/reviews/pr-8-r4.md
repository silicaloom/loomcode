# Independent Review: PR #8, Round 4

- Pull request: #8 (`task/task-004-sandbox-verify` -> `release/v0.1.0`)
- Base: `6adb11d3bd3a42ae4caef58361f4a98c31cd0d88` (full tree `1de9d896008a361ba88394f51ab85989e1895992`; subject tree excluding `.loom/evidence/**` `f1c13716a53898301b4a0f21b8430e4642a1b8ec`)
- Reviewed head: `cd703164db744cb16499f2fa32e66313aa5666ba` (full tree `9d5b63e693545f888ae9352e155e4a2b7ea6ece7`; subject tree excluding `.loom/evidence/**` `0be3d45f676b98e830bd114a3f8871310dbb3185`)
- Reviewer: fresh-context independent review subagent (`ses_d71cef7e5ffeK7OFnkB80YDalE`), read-only detached worktrees `/private/tmp/opencode/review-pr8-r4` and `/private/tmp/opencode/review-pr8-r4-red`
- Verdict: `APPROVED`

## Blocking findings

None.

Round-3 finding status: fixed.
- `buildLinuxSandboxArgs()` accepts an empty protected-directory list while `buildMacSandboxProfile()` remains strict via `normalizeProtectedPaths()`.
- Tests cover Linux empty protected directories with protected files, clean-home/file-only/missing-only runner paths, bind parent directories for `/run/user/<uid>` and nested base prefixes, and canonical base tmpfs resolution.
- Independent controlled-`HOME` fake-`bwrap` probes confirmed all cases invoke `bwrap` successfully with no `SANDBOX_INVALID`, including symlink credential tools, symlink protected paths, protected directories/files, missing paths, and resolved base tmpfs paths.

## Non-blocking suggestions / residual risks

- `bwrap` is absent on this macOS host, so real Linux mount execution could not be run; mount semantics were assessed by code review, argv shims, and independent probes. Standard fixed base paths resolve to canonical directories, create bind parent dirs before `--bind`, and mount protected dirs/files correctly in generated argv.
- Theoretical nested `baseTmpfsPaths` ordering: nested base prefixes emit `--tmpfs` before `--dir`; the runner's fixed candidates cannot normally produce nested base paths.
- Existing broad `bwrap:` init-failure classification remains fail-closed but can misreport a failing child command that prints `bwrap:` itself.
- Existing optional redaction/marker items remain open: escaped-quote JSON redaction is partial and marker dedup is substring-based.
- Existing platform residuals: nvm/Node installs under `/home` remain hidden by `/home` tmpfs on real Linux; default protected paths do not cover every possible credential location (e.g. `~/.gnupg`, cloud credentials), and macOS still uses `(allow default)`.

## Verification summary

- **Refs/worktrees:** canonical checkout clean at base `6adb11d`; remote `task/task-004-sandbox-verify` and `refs/pull/8/head` both `cd70316`; review worktree `/private/tmp/opencode/review-pr8-r4` detached at `cd70316` with `npm ci`; red worktree `/private/tmp/opencode/review-pr8-r4-red` detached at `b3fc90e` with `npm ci`.
- **Full verification (`npm run verify` at `cd70316`):** exit `0`; format/lint/typecheck pass; unit `92/92`; e2e `33/33` (real macOS `sandbox-exec` tests executed, 0 skipped); coverage `125/125` with 100.00% lines / 99.88% branches / 100.00% functions (only uncovered branch platform-only `process.getuid` fallback, justified); smoke `1/1`; `CHANGELOG.md is up to date`.
- **Independent red run (`b3fc90e`):** unit exit `1` (`tests 92, pass 90, fail 2`) with genuine `SANDBOX_INVALID: protectedPaths must be a non-empty array` failures at `sandbox-core.test.ts` and `sandbox-runner.test.ts`; e2e exit `0` (`tests 33, pass 33, fail 0`), matching recorded evidence.
- **Trees/SHAs independently recomputed:** base `6adb11d` full `1de9d896...` / subject `f1c13716...`; `df3dc21` `a0a12f21...` / `d1ba3a8a...`; `d44358d` `3ce939e2...` / `c3761846...`; `a652fac` `9a408d1e...` / `c3761846...`; `cb4fb98` `134d99d4...` / `c3761846...`; `1691def` `30b4035b...` / `6b47d247...`; `41e4226` `65e5ca89...` / `147008c8...`; `61b7cb5` `c4974f85...` / `147008c8...`; `bbb02f9` `ad51f7c0...` / `147008c8...`; `d638207` `58c20f9a...` / `ae1d854f...`; `2b4c57a` `8cac0c83...` / `2d1ea1cc...`; `9324717` `42b88923...` / `2d1ea1cc...`; `b3fc90e` `0bf62142...` / `5e2358fa...`; `ec6159f` `b12c13d3...` / `0be3d45f...`; head `cd70316` `9d5b63e6...` / `0be3d45f...`. All match both bootstrap evidence files.
- **Scope/ownership:** test-only commits touch only configured test paths; implementation commits touch implementation files plus `.loom/tasks/task-004/implementation-notes.md`; evidence commits touch only `.loom/evidence/**` and preserve subject tree `0be3d45f676b98e830bd114a3f8871310dbb3185`. No task-002 schema/domain changes, no currency/required-check ownership added, no trust keys/secret values in repository files, no mutable `Status` edits. Linear commit chain from base `6adb11d` to head `cd70316`.
