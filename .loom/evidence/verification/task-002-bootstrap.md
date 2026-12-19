# Bootstrap Verification Evidence: task-002

- Task: `task-002` (US-02 trusted keys, signed evidence, and developer authorization)
- Branch: `task/task-002-evidence-keys`
- Release base: `release/v0.1.0` at `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Verified commit: `89b9b9c` (full commit `89b9b9c` tree `f3be0520967e5d5b02562796599b49acbc600f34`)
- Subject tree: `2116a9aebaa014e17f7394b73ea6763fd43fed9c` (excluding `.loom/evidence/**`)
- Test commit: `825b265` (tree `4a394a96cb2f82467496243f5b3a11857a4a37ab`; subject tree `e88b03cc2e5cd9a6ca16018e46ce87eecf14d6e4`)
- Release base subject tree: `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`
- Environment: Node v26.12.0, npm 11.20.0, macOS
- Mode: bootstrap manual verification per design revision 9 §14

## Full local verification

Command: `npm run verify` (run from task worktree)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-002-verify-5.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 48 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 25 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include=src/core/** --test-coverage-include=src/app/** test/unit test/e2e` | 0 | 73 tests passed, 0 failed; 100% lines, 100% branches, 100% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

## Coverage detail

- `src/core/evidence.ts`: 100% lines, 100% branches, 100% functions
- `src/core/errors.ts`: 100% lines, 100% branches, 100% functions
- `src/core/config.ts`: 100% lines, 100% branches, 100% functions
- `src/core/changelog.ts`: 100% lines, 100% branches, 100% functions
- All included files: 100% lines, 100% branches, 100% functions

Adapters under `src/adapters/` and ports under `src/ports/` are outside the configured core/app coverage include but are exercised behaviorally by the unit and e2e suites (trust-config validation, signing/verification, key lifecycle, proof validation, nonce durability/concurrency, and key-isolation scenarios).

## Notes

- `ProtectedKeyProvider.signDeveloper` re-validates the developer authorization proof and fails closed unless both `adapterSessionMetadata` and `orchestrationSessionIds` callbacks are wired, so interactive-session metadata and orchestration-registry checks cannot be bypassed by omitting provider wiring.
- Verification payload validation binds `boundTreeSha` to `subjectTreeSha` for `treeKind: "subject"` and to `candidateTreeSha` for `treeKind: "candidate"` while retaining both tree SHAs for release-candidate currency checks.
- Independent review records are added under `.loom/evidence/reviews/pr-<n>-r<round>.md` as evidence-only commits preserving subject tree `2116a9aebaa014e17f7394b73ea6763fd43fed9c`.
