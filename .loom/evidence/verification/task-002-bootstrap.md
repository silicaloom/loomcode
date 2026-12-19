# Bootstrap Verification Evidence: task-002

- Task: `task-002` (US-02 trusted keys, signed evidence, and developer authorization)
- Branch: `task/task-002-evidence-keys`
- Release base: `release/v0.1.0` at `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Verified commit: `4441e9a` (full commit `4441e9a` tree `06cc87427591c4053adc7355fdfda0cdfbec43ff`)
- Subject tree: `dab2387a6496e6210208d3cf768a8e87c70bf572` (excluding `.loom/evidence/**`)
- Initial test commit: `825b265` (tree `4a394a96cb2f82467496243f5b3a11857a4a37ab`; subject tree `e88b03cc2e5cd9a6ca16018e46ce87eecf14d6e4`)
- Review-fix test commit: `88bbea1` (tree `269be6fa4d5c7653e3d08ec2f3b7fa268010cdec`; subject tree `e9a2d31afc3b1d96e7a75ea9137eefe0b0ec223d`)
- Release base subject tree: `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`
- Environment: Node v26.12.0, npm 11.20.0, macOS
- Mode: bootstrap manual verification per design revision 9 §14

## Full local verification

Command: `npm run verify` (run from task worktree after review-fix commit `4441e9a`)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-002-verify-6.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 50 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 25 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include=src/core/** --test-coverage-include=src/app/** test/unit test/e2e` | 0 | 75 tests passed, 0 failed; 100% lines, 100% branches, 100% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

## Coverage detail

- `src/core/evidence.ts`: 100% lines, 100% branches, 100% functions
- `src/core/errors.ts`: 100% lines, 100% branches, 100% functions
- `src/core/config.ts`: 100% lines, 100% branches, 100% functions
- `src/core/changelog.ts`: 100% lines, 100% branches, 100% functions
- All included files: 100% lines, 100% branches, 100% functions

Adapters under `src/adapters/` and ports under `src/ports/` are outside the configured core/app coverage include but are exercised behaviorally by the unit and e2e suites (trust-config validation, Ed25519 key enforcement, signing/verification, key lifecycle, proof validation, nonce durability/replay/concurrency, and key-isolation scenarios).

## Notes

- `ProtectedKeyProvider.signDeveloper` re-validates the developer authorization proof, fails closed unless `adapterSessionMetadata`, `orchestrationSessionIds`, and `nonceStore` wiring are present, and consumes the proof nonce only after proof/payload validation so replayed proofs cannot sign evidence twice.
- Public/private key parsing enforces Ed25519 keys only and rejects private-key PEM supplied as a public key; trust config rejects non-Ed25519 keys, private-key PEM public keys, self-referential `rotatedFrom`, and duplicate credential references.
- `FileNonceStore` uses an internal lock file with stale-lock recovery (or the optional task-006 `withGuard` hook) so concurrent instances and processes cannot consume the same nonce twice.
- Verification payload validation binds `boundTreeSha` to `subjectTreeSha` for `treeKind: "subject"` and to `candidateTreeSha` for `treeKind: "candidate"` while retaining both tree SHAs for release-candidate currency checks.
- Independent review records are added under `.loom/evidence/reviews/pr-<n>-r<round>.md` as evidence-only commits preserving subject tree `dab2387a6496e6210208d3cf768a8e87c70bf572`; round 1 (`pr-5-r1.md`) was CHANGES_REQUESTED and is resolved by test commit `88bbea1` and implementation commit `4441e9a`.
