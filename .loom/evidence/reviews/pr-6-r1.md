# Independent Review: PR #6, Round 1

- Pull request: #6 (`task/task-003-git-workspace` -> `release/v0.1.0`)
- Base: `bc9ba1351611f6f6719eead56e4be11eba32d9b1` (full tree `05bdcd82ac448617229cdbcc953088bf818fae5a`; subject tree excluding `.loom/evidence/**` `94234afeb2c5b4086b8e91732be8fd3875c484b4`)
- Reviewed head: `ba54f9b1187856c9f5a12c1df9636b089e0b49e2` (full tree `86bb998492c7e9905297e696e4baa1c24962c8fd`; subject tree excluding `.loom/evidence/**` `6e48111d5ae021fb67bd21434f45e3cf756de627`)
- Reviewer: fresh-context independent review subagent (`ses_d72205396ffevp9qToltD7VRlE`), read-only detached worktree `/private/tmp/opencode/review-pr6-r1`
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. **Worktree permission rewriting corrupts executable bits and breaks clean worktrees/cleanup.**
   - Locations: `src/adapters/fs-workspace.ts:629`, `src/adapters/fs-workspace.ts:801`, `src/adapters/fs-workspace.ts:861-878`
   - `#setTreeWritable` rewrites every regular file to `0o444` or `0o644`, discarding executable bits. It is called after reviewer prepare and before every cleanup.
   - Reproduction: tracked executable `run.sh` (`0755`) becomes `0444` in the reviewer checkout, so `git status --porcelain` immediately reports ` M run.sh` and default cleanup fails without force. Clean author worktree cleanup also changes executable files to `0644`, making the worktree dirty before `git worktree remove`.
   - Required fix: preserve execute bits (toggle only write bits) so reviewer checkouts stay git-clean and cleanup does not dirty worktrees.

2. **Force-push guard is bypassable via a leading `+` refspec.**
   - Locations: `src/adapters/git-cli.ts:528-555`, `src/adapters/git-cli.ts:542-549`, `src/adapters/git-cli.ts:677-684`
   - `push` rejects only `options.force === true`, and `#validateRef` rejects only leading `-`. Git treats a leading `+` in a refspec as the force prefix.
   - Reproduction: `adapter.push(repoDir, "+main:main", { maxAttempts: 1 })` succeeds and force-updates remote `main` when `main` is diverged.
   - Required fix: reject leading `+` in push refspecs/local/remote specs and validate parsed refspec components.

3. **Worktree root containment check misclassifies `..`-prefixed paths as outside the canonical repository, allowing worktrees inside the canonical checkout.**
   - Locations: `src/adapters/fs-workspace.ts:533-545`, `src/adapters/fs-workspace.ts:588-600`, cleanup checks at `762-767` and `784-800`
   - `!relative.startsWith("..")` treats paths such as `<repo>/..worktrees` as outside the repository.
   - Reproduction: `prepare({ repoRoot, worktreeRoot: join(repoRoot, "..worktrees"), ... })` succeeds and creates a worktree inside the canonical checkout, dirtying it with `?? ..worktrees/`.
   - Required fix: use proper path-boundary checks (`relative === "" || relative === ".." || relative.startsWith("../") || isAbsolute(relative)`) consistently in prepare and cleanup.

4. **`remoteBranchDelete` silently reports `false` on a partial deletion failure instead of `true` or an error.**
   - Location: `src/adapters/git-cli.ts:214-217`
   - On push failure, if the remote branch no longer exists, the method returns `Boolean(options?.missingOk)`. With `missingOk: false` this returns `false` without surfacing an error even though the branch was deleted.
   - Reproduction: shim performs `git push ... --delete` then exits `1`; `remoteBranchDelete(repoDir, "temp")` returns `false` with no error while remote branch is gone.
   - Required fix: reconcile verified deletion as `true` (or surface the Git error when `missingOk` is false), consistent with push partial-failure reconciliation.

## Non-blocking suggestions

- Cleanup mutates permissions before verifying the target is a registered worktree; validate worktree membership first.
- TOCTOU symlink races after `lstat` checks before path-based mutation; consider `O_NOFOLLOW`/dir-handle validation if concurrent untrusted writers are in scope.
- Reviewer read-only enforcement skips tracked symlinks pointing outside the worktree; consider documenting reliance on later tool-level restrictions.
- `branchDelete(..., { missingOk: true })` in a non-Git directory returns `false` rather than `GitError` because `#localRefExists` allows exit code `128`.
- Remote argument validation permits Git remote helper syntax such as `ext::...`; later gateway/config layers should restrict remote values.
- `FsWorkspaceStore` allows the bare configured prefix (for example `.loom`) as a file path via `normalized === prefix.slice(0, -1)`.

## Verification summary

- Independently recomputed full trees and subject trees (excluding `.loom/evidence/**` via filtered `ls-tree` + temporary index `update-index`/`write-tree`) for base, all five PR commits, and head; all matched evidence labels.
- Verified test-only commits `b9646ec` and `9100645` change only configured test paths (`test/unit/`, `test/e2e/`, `test/helpers/`), and evidence-only commits `666ae88` and `ba54f9b` change only `.loom/evidence/**` preserving subject trees.
- Ran `npm run verify` in the review worktree: exit `0`; unit `72/72`, e2e `29/29`, coverage `101/101` with 100% lines/branches/functions for all included core files, smoke `1/1`, changelog up to date; counts match evidence.
- Re-ran red evidence from extracted test-only commits: `b9646ec` unit `71/52/19` and e2e `29/25/4`; `9100645` unit `72/71/1` and e2e `29/28/1`; all matched recorded red logs and evidence.
- Reproduced all four blocking edge cases with temporary repositories without modifying repository files; review worktree remained clean. No evidence/documentation inconsistencies or placeholders found.
