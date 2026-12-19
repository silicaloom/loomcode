# Bootstrap Verification Evidence: task-003

- Task: `task-003` (US-03 Git adapter, workspace store, and worktrees)
- Branch: `task/task-003-git-workspace`
- Release base: `release/v0.1.0` at `bc9ba1351611f6f6719eead56e4be11eba32d9b1` (subject tree excluding `.loom/evidence/**` `94234afeb2c5b4086b8e91732be8fd3875c484b4`)
- Verified commit: `3d1f85e` (full commit `3d1f85ee4223d51a76c0c0764ba1d68f686cdb94` tree `f945b74807463a1cd2b4d2909c531a3d7a699c21`)
- Subject tree: `d6aa414cda590e27eb83479b4eaf3f7ec2a4ac3a` (excluding `.loom/evidence/**`)
- Initial test commit: `b9646ec` (tree `5ac65833f28776a1e692536e463442e008f689dd`; subject tree `a26fe3fd957ad2fa5b4f8588455315b4a10c943c`)
- Environment: Node v26.12.0, npm 11.20.0, macOS
- Mode: bootstrap manual verification per design revision 9 §14

## Full local verification

Command: `npm run verify` (run from task worktree at implementation commit `3d1f85e`)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-003-verify-3.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 71 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 29 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include='src/core/**' --test-coverage-include='src/app/**' test/unit test/e2e` | 0 | 100 tests passed, 0 failed; 100% lines, 100% branches, 100% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

## Coverage detail

- `src/core/artifacts.ts`: 100% lines, 100% branches, 100% functions
- `src/core/binding.ts`: 100% lines, 100% branches, 100% functions
- `src/core/changelog.ts`: 100% lines, 100% branches, 100% functions
- `src/core/config.ts`: 100% lines, 100% branches, 100% functions
- `src/core/errors.ts`: 100% lines, 100% branches, 100% functions
- `src/core/evidence.ts`: 100% lines, 100% branches, 100% functions
- All included files: 100% lines, 100% branches, 100% functions

Adapters under `src/adapters/` and ports under `src/ports/` are outside the configured core/app coverage include but are exercised behaviorally by the unit and e2e suites (real temporary Git repositories/remotes, argv-only failures, push retry/reconciliation, tree hashing, worktree preparation/cleanup, read-only reviewer checkout, workspace store atomic writes and escape rejection).

## Notes

- `GitCliAdapter` invokes `git` only through argv arrays with `execFile` (no shell), validates inputs/refs/paths, rejects force pushes, retries transient push failures, reconciles partial pushes when the remote ref already equals the expected SHA, and computes subject/candidate trees via a temporary `GIT_INDEX_FILE` plus filtered `git ls-tree -z` / `git update-index -z --index-info` / `git write-tree`.
- `FsWorkspaceStore` confines writes to configured relative prefixes (default `.loom/`), uses temp+fsync+rename atomic writes, and rejects traversal, absolute paths, and symlink escapes.
- `WorkspaceWorktrees` creates task branch worktrees for document/author roles and read-only detached reviewer worktrees under a local worktree root outside the canonical repository, and cleanup refuses paths outside the root, symlink escapes, and canonical-checkout overlap without touching the canonical checkout.
- Independent review records for PR #6 are recorded under `.loom/evidence/reviews/` as evidence-only commits preserving subject tree `d6aa414cda590e27eb83479b4eaf3f7ec2a4ac3a`.
