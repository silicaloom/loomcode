# Independent Review: PR #8, Round 3

- Pull request: #8 (`task/task-004-sandbox-verify` -> `release/v0.1.0`)
- Base: `6adb11d3bd3a42ae4caef58361f4a98c31cd0d88` (full tree `1de9d896008a361ba88394f51ab85989e1895992`; subject tree excluding `.loom/evidence/**` `f1c13716a53898301b4a0f21b8430e4642a1b8ec`)
- Reviewed head: `932471759ef37b97acc3c06592d6bfd45c394990` (full tree `42b88923873dc87a688a940f277653138050a34b`; subject tree excluding `.loom/evidence/**` `2d1ea1ccc592dacb1661585af4f98422dc889ef9`)
- Reviewer: fresh-context independent review subagent (`ses_d71d79a1effe0p60XkNh6pA1O8`), read-only detached worktrees `/private/tmp/opencode/review-pr8-r3` and `/private/tmp/opencode/review-pr8-r3-red`
- Verdict: `CHANGES_REQUESTED`

## Blocking finding

1. **Linux runner rejects an empty classified protected-directory list, breaking file-only or clean-home Linux hosts.**
   - `SandboxedProcessRunner` classifies protected paths into `{ directories, files }` and always passes `protectedPaths: directories` to `buildLinuxSandboxArgs`. `classifyLinuxProtectedPaths()` legitimately returns `directories: []` when no default/custom protected path exists as a directory (clean CI/container `$HOME`, only a regular trust file, only missing paths, or no extra paths).
   - `buildLinuxSandboxArgs()` used `normalizeProtectedPaths()`, which throws `SANDBOX_INVALID` (`protectedPaths must be a non-empty array`) for an empty array, with no way to pass `protectedFiles` without at least one protected directory.
   - Independent repro with controlled empty `HOME` and a fake `bwrap` shim: file-only (`protectedPaths: [existingRegularFile]`), missing-only (`protectedPaths: [nonexistentPath]`), and no-extra-path cases all failed with `SANDBOX_INVALID` before invoking `bwrap`. This is a regression in the round-2 fix and defeats real-host clean-home safety.
   - Suggested fix: allow zero protected directories in `buildLinuxSandboxArgs` (Linux only; keep macOS validation strict) and add clean-home/file-only/missing-only tests.

## Round-2 findings status (independently verified)

1. **Linux mount plan (existing-directory cases): fixed.** Fake-bwrap probes with controlled `HOME` confirmed no `Library/Keychains` in Linux args, no `--tmpfs` on regular files/symlinks/missing paths, regular protected files and symlink targets use `--ro-bind /dev/null` (deferred after cwd bind when inside cwd), symlink credential tools resolve to real targets, base `--tmpfs` paths are filtered to existing host paths, and deferred mounts appear after re-binds. Caveat is the blocking empty-directory case above.
2. **Linux init failure classification: fixed for reported cases.** Shims for `Can't mkdir parents...`, `Destination is not a directory...`, `Can't mount on symlink destination...`, `Can't find source path`, uid-map, namespace, bind-mount, and unknown-option errors all threw `SANDBOX_UNAVAILABLE`; `bwrap: execvp ...` returned a normal failed result (`exitCode: 1, signal: null`).
3. **Non-blocking round-2 suggestions:** positive controls, Linux default-args/no-keychains/no-tmpfs-on-file/symlink-credential coverage, stronger D-Bus directory checks, and `pr-8-r2.md` evidence are present.

## Non-blocking suggestions / residual risks

- `isLinuxSandboxInitFailure()` matches any line starting `bwrap:` except `bwrap: execvp`; a failing child command printing `bwrap:` to stderr is misclassified as `SandboxUnavailableError` (fail-closed but misreported). Consider narrowing to known setup-error prefixes while remaining fail-closed.
- `existingLinuxBaseTmpfsPaths()` followed symlinks via `existsSync`; symlinked `/tmp`/`/home` hosts (e.g., ostree `/home -> /var/home`) could pass a symlink as `--tmpfs` destination, and bind parent dirs were only generated under `/home` and `/tmp` (cwd under `/run/user/<uid>` not recreated).
- Optional round-2 suggestions still open: escaped-quote JSON redaction tail and substring-based marker dedup.
- `nvm`/Node installs under `/home` remain a residual real-Linux risk because `/home` is hidden with tmpfs.
- Default protected paths cover LoomCode trust/config, OpenCode auth, `gh`, `.ssh`, `.netrc`, `.git-credentials`, keyrings, and password-store; other credential locations (e.g., `~/.gnupg`, cloud credentials) remain readable on macOS where the profile uses `(allow default)`.
- `bwrap` is absent locally, so real Linux sandbox execution could not be run; mount semantics were assessed by code review and argv/shim probes.

## Verification summary

- **Fetch/refs:** PR #8 remote branch and PR ref head `9324717`; base `release/v0.1.0` at `6adb11d`; canonical checkout clean at base.
- **Review worktrees:** `/private/tmp/opencode/review-pr8-r3` detached at `9324717` with `npm ci`; `/private/tmp/opencode/review-pr8-r3-red` detached at `d638207`.
- **Full verification (`npm run verify` in review worktree):** exit `0`; format/lint/typecheck pass; unit `92/92`; e2e `33/33` (real macOS `sandbox-exec` tests executed, no skips); coverage `125/125` with 100% lines / 99.88% branches / 100% functions (only uncovered branch platform-only `process.getuid` fallback, justified); smoke `1/1`; changelog up to date.
- **Independent red run (`d638207`):** unit exit `1` (`tests 92, pass 90, fail 2`) with genuine failures at `sandbox-core.test.ts:286` and `sandbox-runner.test.ts:414`; e2e exit `0` (`tests 33, pass 33, fail 0`) matching recorded evidence note.
- **Trees/SHAs independently recomputed:** base `6adb11d` full `1de9d89` / subject `f1c1371`; `df3dc21` `a0a12f2` / `d1ba3a8`; `d44358d` `3ce939e` / `c376184`; `a652fac` `9a408d1` / `c376184`; `cb4fb98` `134d99d` / `c376184`; `1691def` `30b4035` / `6b47d24`; `41e4226` `65e5ca8` / `147008c`; `61b7cb5` `c4974f8` / `147008c`; `bbb02f9` `ad51f7c` / `147008c`; `d638207` `58c20f9` / `ae1d854`; `2b4c57a` `8cac0c8` / `2d1ea1c`; head `9324717` `42b8892` / `2d1ea1c`. All match both bootstrap evidence files.
- **Scope/ownership:** test commits touch only configured test paths; implementation commits touch implementation files plus `.loom/tasks/task-004/implementation-notes.md`; evidence commits touch only `.loom/evidence/**` and preserve subject tree `2d1ea1ccc592dacb1661585af4f98422dc889ef9`. No task-002 schema/domain changes, no currency/required-check ownership added, no trust/secret values or mutable `Status` edits introduced.
