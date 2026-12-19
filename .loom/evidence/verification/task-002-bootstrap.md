# Bootstrap Verification Evidence: task-002

- Task: `task-002` (US-02 trusted keys, signed evidence, and developer authorization)
- Branch: `task/task-002-evidence-keys`
- Release base: `release/v0.1.0` at `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Verified commit: `0545ce5` (full commit `0545ce5` tree `8cd890f5c180ddda611e025c2953142d60ca1be2`)
- Subject tree: `94234afeb2c5b4086b8e91732be8fd3875c484b4` (excluding `.loom/evidence/**`)
- Initial test commit: `825b265` (tree `4a394a96cb2f82467496243f5b3a11857a4a37ab`; subject tree `e88b03cc2e5cd9a6ca16018e46ce87eecf14d6e4`)
- Review round 1 fix test commit: `88bbea1` (tree `269be6fa4d5c7653e3d08ec2f3b7fa268010cdec`; subject tree `e9a2d31afc3b1d96e7a75ea9137eefe0b0ec223d`)
- Review round 2 fix test commit: `67c0cb4` (tree `3beb83841633d2650e2062be9c7cafe20736eb04`; subject tree `020a63632fb90227fd4631cc0e09d3484fbf6f11`)
- Release base subject tree: `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`
- Environment: Node v26.12.0, npm 11.20.0, macOS
- Mode: bootstrap manual verification per design revision 9 §14

## Full local verification

Command: `npm run verify` (run from task worktree after review-fix implementation commit `0545ce5`)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-002-verify-7.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 52 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 25 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include=src/core/** --test-coverage-include=src/app/** test/unit test/e2e` | 0 | 77 tests passed, 0 failed; 100% lines, 100% branches, 100% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

## Coverage detail

- `src/core/evidence.ts`: 100% lines, 100% branches, 100% functions
- `src/core/errors.ts`: 100% lines, 100% branches, 100% functions
- `src/core/config.ts`: 100% lines, 100% branches, 100% functions
- `src/core/changelog.ts`: 100% lines, 100% branches, 100% functions
- All included files: 100% lines, 100% branches, 100% functions

Adapters under `src/adapters/` and ports under `src/ports/` are outside the configured core/app coverage include but are exercised behaviorally by the unit and e2e suites (trust-config validation, Ed25519 key enforcement, signing/verification, key lifecycle, proof validation, nonce durability/replay/concurrency/fail-closed locking, and key-isolation scenarios).

## Notes

- `ProtectedKeyProvider.signDeveloper` re-validates the developer authorization proof, fails closed unless `adapterSessionMetadata`, `orchestrationSessionIds`, and `nonceStore` wiring are present, and consumes the proof nonce only after proof/payload validation so replayed proofs cannot sign evidence twice.
- Public/private key parsing enforces Ed25519 keys only and rejects private-key PEM supplied as a public key; trust config rejects non-Ed25519 keys, private-key PEM public keys, self-referential `rotatedFrom`, and duplicate credential references.
- `FileNonceStore` uses an internal lock file with a unique owner token (or the optional task-006 `withGuard` hook). Acquisition never steals a held or stale lock and fails closed after the lock timeout; release only removes the lock when its owner token still matches. Concurrent instances and processes therefore cannot consume the same nonce twice, and a stale lock requires explicit manual removal.
- Verification payload validation binds `boundTreeSha` to `subjectTreeSha` for `treeKind: "subject"` and to `candidateTreeSha` for `treeKind: "candidate"` while retaining both tree SHAs for release-candidate currency checks.
- Independent review records are stored under `.loom/evidence/reviews/` as evidence-only commits preserving subject tree `94234afeb2c5b4086b8e91732be8fd3875c484b4`; concrete records for PR #5 are `pr-5-r1.md` and `pr-5-r2.md`. Round 1 was CHANGES_REQUESTED and resolved by `88bbea1`/`4441e9a`; round 2 was CHANGES_REQUESTED and resolved by `67c0cb4`/`0545ce5`; round 3 (`pr-5-r3.md`) was APPROVED at head `fb6ee4c` with subject tree `94234afeb2c5b4086b8e91732be8fd3875c484b4`.
