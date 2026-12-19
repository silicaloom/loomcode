# Implementation Notes: task-003

- Task: `task-003` (US-03)
- Branch: `task/task-003-git-workspace`

## Summary

- Added `src/core/artifacts.ts` with evidence-path and versioned release-notes path rules plus deterministic content SHA-256 helpers.
- Added `src/core/binding.ts` with subject/candidate path filters and tree-hash delegation used for evidence-only and release-notes-only commit binding.
- Added `GitError` (`GIT_FAILED`) and `WorkspaceError` (required code) in `src/core/errors.ts`.
- Added `src/ports/git.ts` and `src/ports/workspace.ts` interfaces for Git operations, workspace file storage, and worktree lifecycle management.
- Added `GitCliAdapter` in `src/adapters/git-cli.ts`: argv-only `execFile` invocation with no shell, input/path/size and ref validation, actionable `GitError` failures, structured operations for init/add/commit/rev-parse/branch/branch delete/remote branch delete/checkout/merge/merge-base/ancestry/log/diff/status, worktree add/list/remove, tag create/read/list, fetch/ls-remote, non-force push retry with partial-failure reconciliation, and temporary-index tree hashing for subject/candidate trees. Local branch deletion supports safe default (`-d`), explicit force (`-D`), and idempotent `missingOk`; remote branch deletion validates branch refs, checks remote state, deletes `refs/heads/<branch>` non-force, and supports idempotent `missingOk` for cleanup retries.
- Added `FsWorkspaceStore` in `src/adapters/fs-workspace.ts`: confined relative paths inside the workspace root, allowed-prefix policy defaulting to `.loom/`, atomic temp+fsync+rename writes, symlink/traversal/absolute-path rejection, evidence listing, and validated staging through `GitPort`.
- Added `WorkspaceWorktrees` in `src/adapters/fs-workspace.ts`: task branch worktrees for document/author roles, read-only detached reviewer worktrees with permissions restored before cleanup, validation of task identifiers/slugs/refs/names, worktree-root containment outside the canonical checkout, symlink escape rejection, and safe cleanup that leaves the canonical checkout untouched.
- Added unit and e2e tests covering real Git repositories, bare remotes, retry/reconciliation shims, base-advance merges, read-only reviewer checkouts, cleanup escape vectors, and tree-hash stability.

## Verification

See `.loom/evidence/verification/task-003-bootstrap.md` and `.loom/evidence/tdd/task-003-bootstrap.md`.

## Known limits carried to later tasks

- GitHub PR/API operations and remote URL/credential selection are owned by the task-005 GitHub gateway; `GitCliAdapter` assumes a configured remote such as `origin`.
- Cleanup policy for when to delete merged task branches or post-tag release branches, and failure/resume handling, is owned by later workflow tasks (task-006 Reconciler and task-008 TaskManager/ReleaseManager); this task supplies the validated local/remote branch deletion primitives plus idempotent `missingOk` behavior.
- High-level task orchestration and commit classification are owned by later workflow tasks; this task supplies the binding and Git/workspace primitives they consume.
- Reviewer worktree read-only enforcement is filesystem permissions on the checkout; the orchestrated reviewer agent additionally operates under plugin-level tool restrictions in later tasks.
