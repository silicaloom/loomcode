# Bootstrap TDD Evidence: task-003

- Task: `task-003` (US-03 Git adapter, workspace store, and worktrees)
- Branch: `task/task-003-git-workspace`
- Release base: `release/v0.1.0` at `bc9ba1351611f6f6719eead56e4be11eba32d9b1` (subject tree excluding `.loom/evidence/**` `94234afeb2c5b4086b8e91732be8fd3875c484b4`)
- Bootstrap mode: unsigned manual evidence per design revision 9 §14
- Initial test commit: `b9646ec` (full commit `b9646ecbd89ca4a67e98e34b278ea4b62551eef8` tree `5ac65833f28776a1e692536e463442e008f689dd`; subject tree excluding `.loom/evidence/**` `a26fe3fd957ad2fa5b4f8588455315b4a10c943c`)
- Initial implementation commit: `3d1f85e` (full commit `3d1f85ee4223d51a76c0c0764ba1d68f686cdb94` tree `f945b74807463a1cd2b4d2909c531a3d7a699c21`; subject tree excluding `.loom/evidence/**` `d6aa414cda590e27eb83479b4eaf3f7ec2a4ac3a`)
- Follow-up branch deletion test commit: `9100645` (full commit `9100645332918e90c06bf71486f3d9110cb9bed5` tree `13ab0a3f03ea67b7b4899b307399ee8326e4dddb`)
- Follow-up implementation commit: `3ab59cc` (full commit `3ab59cc737542de389c27d928b42dbe9ac52a162` tree `82da1cec507be4989ab239341074357389e0af57`; subject tree excluding `.loom/evidence/**` `6e48111d5ae021fb67bd21434f45e3cf756de627`)
- PR #6 round 1 review-record commit: `cf48a53` (evidence-only; subject tree preserved `6e48111d5ae021fb67bd21434f45e3cf756de627`)
- Round 1 finding test commit: `d200f08` (full commit `d200f08644d03500a21c4b6b9311fe6679ee5bce` tree `44beae1c654a8741d826a739e5bfafafecd24332`)
- Round 1 finding implementation commit: `c3eb3bc` (full commit `c3eb3bc58c65784ed6779e9f71ddbc850ed56138` tree `fc6b72fa1bb0bc2f5491ccb7e510d02597accefc`; subject tree excluding `.loom/evidence/**` `75774ce0aedc48b653fc181454e1d3c9a774124c`)

## Tests written first

Test-only commit `b9646ec` contains only files under configured test paths:

- `test/unit/artifacts-binding.test.ts`: evidence and versioned release-notes path rules, deterministic content SHA-256, subject/candidate path filters, tree hash delegation, and `GitError`/`WorkspaceError` actionable fields.
- `test/unit/git-cli.test.ts`: argv-only `execFile` behavior, actionable Git failures, init/add/commit/status/diff/log/branch/checkout/merge/ancestry/merge-base on real Git, subject and candidate tree hashing, fetch/push/ls-remote against a real bare remote with retry/reconcile shims and force rejection, validated tags, worktree add/list/remove including detached branches.
- `test/unit/workspace-store.test.ts`: atomic writes, reads, deletes, evidence listing, staging, traversal/absolute/prefix rejection, invalid option validation, and symlink escape rejection for files, parents, listings, and staging.
- `test/unit/worktrees.test.ts`: document/author task branch preparation, read-only detached reviewer preparation and cleanup, task/slug/role/ref/name validation, worktree root containment, canonical checkout overlap rejection, symlink escapes, and cleanup validation.
- `test/e2e/git-workspace.test.ts`: real temporary repositories and bare remotes covering workspace store staging inside a task worktree, canonical checkout untouched, document worktree branch, reviewer read-only detached checkout, cleanup safety and dirty refusal, fetch/push/base-advance merge preserving test commit ancestry, remote ref checks, post-merge local/remote task branch cleanup, and evidence/release-notes tree binding stability.
- `test/helpers/workspace.ts`: shared module loaders, Git/workspace fixtures, temporary repositories, shims, and error assertions.
- Follow-up test commit `9100645` added only test-path changes for `branchDelete` (safe `-d`, explicit force `-D`, missing handling and validation) and `remoteBranchDelete` (remote ref validation, deletion, idempotent `missingOk`) plus e2e post-merge local/remote task branch cleanup.
- Round 1 finding test commit `d200f08` added only test-path changes covering `+` force-push/fetch refspec rejection, `branchDelete` missingOk in a non-repository, `remoteBranchDelete` verified partial deletion reconciliation plus failure propagation, executable-mode preservation and clean worktree status for reviewer/author worktrees, `..`-prefixed worktree-root containment, rejection of unregistered cleanup targets without permission mutation, and bare allowed-prefix rejection in the workspace store.

## Red phase

Red run executed from clean test-only commit `b9646ec` with task-003 implementation files absent (implementation work stashed):

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 71`, `pass 52`, `fail 19`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `1`
  - Result: `tests 29`, `pass 25`, `fail 4`

Failure nature: genuine missing-module/contract failures for task-003 implementation. Unit failures report `src/core/artifacts.ts must exist` (18 failures through module loaders) and `errors.GitError is not a constructor` (1 failure); e2e failures report `src/core/artifacts.ts must exist` (4 failures). The 52 passing unit tests and 25 passing e2e tests are the task-001/task-002 baseline.

Red logs captured locally during bootstrap:

- `/private/tmp/opencode/task-003-red-unit.log`
- `/private/tmp/opencode/task-003-red-e2e.log`

## Follow-up red phase (branch deletion)

Red run from follow-up test-only commit `9100645` against pre-change adapter implementation `3d1f85e`:

- `npm run unit`: exit code `1`; `tests 72`, `pass 71`, `fail 1` (`TypeError: adapter.branchDelete is not a function`)
- `npm run e2e`: exit code `1`; `tests 29`, `pass 28`, `fail 1` (`TypeError: adapter.remoteBranchDelete is not a function`)

Red logs:

- `/private/tmp/opencode/task-003-branch-red-unit.log`
- `/private/tmp/opencode/task-003-branch-red-e2e.log`

## PR #6 round 1 finding red phase

Red run from test-only commit `d200f08` against pre-fix implementation `ba54f9b`:

- `npm run unit`: exit code `1`; `tests 75`, `pass 68`, `fail 7` (the seven new/updated failure modes cover leading-`+` force push bypass, missingOk non-repository deletion, partial remote deletion false return, bare `.loom` prefix acceptance, executable-bit corruption in reviewer worktree, `..`-prefixed worktree root containment bypass, and unregistered cleanup target mutation)
- `npm run e2e`: exit code `1`; `tests 29`, `pass 28`, `fail 1` (reviewer/author worktree executable mode and cleanup regression)

Red logs:

- `/private/tmp/opencode/task-003-review1-red-unit.log`
- `/private/tmp/opencode/task-003-review1-red-e2e.log`

## Green phase

After initial implementation commit `3d1f85e`, follow-up implementation commit `3ab59cc`, and round 1 fix commit `c3eb3bc`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 75`, `pass 75`, `fail 0`
- E2E: `tests 29`, `pass 29`, `fail 0`
- Coverage run: `tests 104`, `pass 104`, `fail 0`
- Coverage: all included core files 100% lines / 100% branches / 100% functions (`src/core/artifacts.ts`, `src/core/binding.ts`, `src/core/changelog.ts`, `src/core/config.ts`, `src/core/errors.ts`, `src/core/evidence.ts`)
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Green verification logs captured locally:

- Initial implementation `3d1f85e`: `/private/tmp/opencode/task-003-verify-3.log` (unit 71, e2e 29, coverage 100)
- Follow-up implementation `3ab59cc`: `/private/tmp/opencode/task-003-verify-4.log` (unit 72, e2e 29, coverage 101)
- Round 1 fixes `c3eb3bc`: `/private/tmp/opencode/task-003-verify-5.log` (unit 75, e2e 29, coverage 104)

## Evidence-only commits

Bootstrap and review evidence commits change only `.loom/evidence/**`, preserving final implementation subject tree `75774ce0aedc48b653fc181454e1d3c9a774124c`. Independent review history is recorded under `.loom/evidence/reviews/` with concrete PR and round numbers once the task PR is opened; round 1 record is `.loom/evidence/reviews/pr-6-r1.md`.
