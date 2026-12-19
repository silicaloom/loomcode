# Independent Review: PR #6, Round 2

- Pull request: #6 (`task/task-003-git-workspace` -> `release/v0.1.0`)
- Base: `bc9ba1351611f6f6719eead56e4be11eba32d9b1` (full tree `05bdcd82ac448617229cdbcc953088bf818fae5a`; subject tree excluding `.loom/evidence/**` `94234afeb2c5b4086b8e91732be8fd3875c484b4`)
- Reviewed head: `678ae916f327d21ea9a0b68e449a64926b454107` (full tree `e4de69898aebc12bbc8798fb0f90439eb13d06e0`; subject tree excluding `.loom/evidence/**` `75774ce0aedc48b653fc181454e1d3c9a774124c`)
- Reviewer: fresh-context independent review subagent (`ses_d721704ecffefwU5ZMSQp9yKNY`), read-only detached worktree `/private/tmp/opencode/review-pr6-r2`
- Verdict: `APPROVED`

## Blocking findings

None.

All four round 1 blocking findings and the additional fixes were independently reproduced against temporary repositories and verified resolved:

1. **Executable-bit preservation:** Reviewer prep now clears only write bits (`0555`) while preserving execute bits; `git status --porcelain` is empty in reviewer and author worktrees, and default cleanup of clean author/reviewer worktrees succeeds without dirtying the canonical checkout.
2. **Force-push guard:** Leading `+` push refspecs (`+main:main`, `main:+main`, `refs/heads/main:+refs/heads/main`, and leading-whitespace variants), extra-colon push specs, and `+` fetch refspecs on either side are rejected with `GitError` before Git runs; remote history remains unchanged.
3. **Worktree containment boundaries:** `..`-prefixed paths inside the canonical repo (for example `<repo>/..worktrees` and nested variants) are rejected with `WORKSPACE_ESCAPE` in prepare without creating directories, and cleanup rejects `..`-prefixed targets inside the canonical repo. A real sibling root named `..worktrees` outside the repo still works.
4. **Remote branch deletion reconciliation:** A shim that deletes the remote branch and then exits `1` now makes `remoteBranchDelete` return `true` with both `missingOk` settings; persistent push failure and reconciliation `ls-remote` failure surface the original `GitError` while the branch remains.
5. **Additional fixes:** Unregistered cleanup targets are rejected with permissions untouched; `branchDelete(..., { missingOk: true })` in a non-Git directory throws `GitError` while missing refs in a repository return `false`; `FsWorkspaceStore` rejects the bare configured prefix (default `.loom` and custom `notes`) and still accepts paths under it.

## Non-blocking suggestions

- TOCTOU symlink swaps between `lstat`/`realpath` validation and path-based mutation remain possible for concurrent untrusted local writers; this is documented in `implementation-notes.md` as defended in depth by later tool-level restrictions. Optional hardening would be `O_NOFOLLOW`/directory-handle operations.
- Cleanup rewrites write permissions before a non-force `git worktree remove` may refuse a dirty worktree; if preserving read-only attributes on refusal matters, consider checking dirty state first or restoring modes on failure.
- `fetch` and some option arrays are not runtime-validated for element/array types as strictly as other adapter inputs; invalid JavaScript callers could receive a `TypeError` rather than `GitError`.
- Remote argument validation still permits Git remote helper syntax (for example `ext::...`); the implementation notes correctly defer restriction to the task-005 gateway/config layer.

## Verification summary

- **SHA/tree recomputation:** Independently recomputed full trees and subject trees (excluding `.loom/evidence/**` via `git ls-tree -r -z` into a temporary index with `update-index -z --index-info` / `write-tree`) for all 11 commits:
  - `bc9ba13` full `05bdcd82...` subject `94234afe...`
  - `b9646ec` full `5ac65833...` subject `a26fe3fd...`
  - `3d1f85e` full `f945b748...` subject `d6aa414c...`
  - `666ae88` full `18540cd4...` subject `d6aa414c...`
  - `9100645` full `13ab0a3f...` subject `493d07f4...`
  - `3ab59cc` full `82da1cec...` subject `6e48111d...`
  - `ba54f9b` full `86bb9984...` subject `6e48111d...`
  - `cf48a53` full `e7e1bafd...` subject `6e48111d...`
  - `d200f08` full `44beae1c...` subject `101c395e...`
  - `c3eb3bc` full `fc6b72fa...` subject `75774ce0...`
  - `678ae91` full `e4de6989...` subject `75774ce0...`
  - All recorded evidence labels match; evidence-only commits preserve their subject trees.
- **Changed paths:** Test-only commits `b9646ec`, `9100645`, and `d200f08` touch only `test/unit/`, `test/e2e/`, and `test/helpers/`; evidence-only commits `666ae88`, `ba54f9b`, `cf48a53`, and `678ae91` touch only `.loom/evidence/**`. `c3eb3bc` is the fix commit and additionally updates `.loom/tasks/task-003/implementation-notes.md`.
- **Full verification:** Ran `npm run verify` in the review worktree: exit `0`; format/lint/typecheck passed, unit `75/75`, e2e `29/29`, coverage `104/104` with 100% lines/branches/functions for all included core files, smoke `1/1`, changelog up to date. Counts match `.loom/evidence/verification/task-003-bootstrap.md` and `/private/tmp/opencode/task-003-verify-5.log`.
- **Red evidence:** Independently re-ran red evidence from extracted `d200f08` in a temporary directory: unit `tests 75, pass 68, fail 7` with the same seven failing tests, e2e `tests 29, pass 28, fail 1` with the same reviewer worktree test. Matches recorded round 1 red logs and TDD evidence.
- **Edge-case probes:** Executed temporary edge-case probes for all four blocking findings and additional fixes (scripts in `/private/tmp/opencode`, no repository files modified). Also checked tree hashing for an evidence-only commit producing the canonical empty tree hash. Review worktree remained git-clean (`git status --porcelain` empty), and no evidence/documentation placeholders or inconsistencies were found.
