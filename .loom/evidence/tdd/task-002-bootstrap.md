# Bootstrap TDD Evidence: task-002

- Task: `task-002` (US-02 trusted keys, signed evidence, and developer authorization)
- Branch: `task/task-002-evidence-keys`
- Release base: `release/v0.1.0` at `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Bootstrap mode: unsigned manual evidence per design revision 9 §14
- Initial test commit: `825b265` (full commit `825b265` tree `4a394a96cb2f82467496243f5b3a11857a4a37ab`; subject tree excluding `.loom/evidence/**` `e88b03cc2e5cd9a6ca16018e46ce87eecf14d6e4`)
- Initial implementation commit: `89b9b9c` (full commit `89b9b9c` tree `f3be0520967e5d5b02562796599b49acbc600f34`; subject tree excluding `.loom/evidence/**` `2116a9aebaa014e17f7394b73ea6763fd43fed9c`)
- Review round 1 fix test commit: `88bbea1` (full commit `88bbea1` tree `269be6fa4d5c7653e3d08ec2f3b7fa268010cdec`; subject tree excluding `.loom/evidence/**` `e9a2d31afc3b1d96e7a75ea9137eefe0b0ec223d`)
- Review round 1 fix implementation commit: `4441e9a` (full commit `4441e9a` tree `06cc87427591c4053adc7355fdfda0cdfbec43ff`; subject tree excluding `.loom/evidence/**` `dab2387a6496e6210208d3cf768a8e87c70bf572`)
- Review round 2 fix test commit: `67c0cb4` (full commit `67c0cb4` tree `3beb83841633d2650e2062be9c7cafe20736eb04`; subject tree excluding `.loom/evidence/**` `020a63632fb90227fd4631cc0e09d3484fbf6f11`)
- Review round 2 fix implementation commit: `0545ce5` (full commit `0545ce5` tree `8cd890f5c180ddda611e025c2953142d60ca1be2`; subject tree excluding `.loom/evidence/**` `94234afeb2c5b4086b8e91732be8fd3875c484b4`)

## Tests written first

Test-only commit `825b265` contains only files under configured test paths:

- `test/unit/evidence.test.ts`: canonical JSON, SHA-256, eight signing domains, envelope preimage and digest helpers, signed-envelope validation/verification, strict payload validators for approval, acceptance, review, verification (subject and candidate tree binding), TDD green/red/gate, merged-tree verification, version validation, and tag payload/annotation, plus `DeveloperAuthorizationProof` validation error paths.
- `test/unit/key-provider.test.ts`: first initialization, trust-config validation and repository override rejection, Ed25519 signing/verification, developer proof re-check and fail-closed callback wiring, key rotation/retirement/revocation, fresh-provider persistence and missing/invalid/mismatched key failures, developer provisioning/import.
- `test/unit/nonce-store.test.ts`: durable single-use nonce consumption across fresh instances, concurrent single-winner behavior and guard hook, corrupt/invalid store fail-closed behavior, replay and invalid-proof nonce non-consumption.
- `test/e2e/developer-authorization.test.ts`: interactive approval/acceptance proofs bound to authoritative identity, proof rejection for self-approval, wrong purpose/target, timing, confirmation, identity, orchestrated/tool sessions, and non-allowlisted agents.
- `test/e2e/evidence-tamper.test.ts`: tampered, forged, wrong-domain, wrong-key, signer-fingerprint, revoked-key, and lifecycle persistence scenarios.
- `test/e2e/key-isolation.test.ts`: private key material never appears in trust config, evidence, errors, or logs; missing/mismatched/revoked key failures are actionable.
- `test/helpers/keys.ts`: shared key/provider/proof fixtures and constants.

## Red phase

Red run executed from a clean checkout of test-only commit `825b265` (`git archive 825b265`) containing task-001 baseline files and no task-002 implementation files.

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 48`, `pass 21`, `fail 27`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `1`
  - Result: `tests 25`, `pass 19`, `fail 6`

Failure nature: genuine missing-module failures for the task-002 implementation contract. Observed missing-module assertions were `AssertionError [ERR_ASSERTION]: src/core/evidence.ts must exist` (13 failures from direct `loadEvidence` calls) and `AssertionError [ERR_ASSERTION]: src/adapters/credential-store.ts must exist` (20 failures surfaced through `loadKeyModules`). `loadKeyModules` uses `Promise.all` across the four task-002 modules and reports one missing-module rejection per call (here `credential-store.ts`), rather than sequentially stopping at the first module. The 21 passing unit tests are the task-001 baseline unit tests; the 19 passing e2e tests comprise the 18 task-001 baseline e2e tests plus one new task-002 test, `repository config trust overrides are rejected independently of local trust config` in `test/e2e/evidence-tamper.test.ts`, which passes at red because it only exercises the pre-existing `src/core/config.ts`.

Red logs captured locally during bootstrap:

- `/private/tmp/opencode/task-002-red-unit.log`
- `/private/tmp/opencode/task-002-red-e2e.log`

## Green phase

After initial implementation commit `89b9b9c`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 48`, `pass 48`, `fail 0`
- E2E: `tests 25`, `pass 25`, `fail 0`
- Coverage run: `tests 73`, `pass 73`, `fail 0`
- Coverage: `src/core/evidence.ts` 100% lines / 100% branches / 100% functions; `src/core/errors.ts` 100/100/100; `src/core/config.ts` 100/100/100; `src/core/changelog.ts` 100/100/100; all included files 100% lines / 100% branches / 100% functions
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Green verification log captured locally at `/private/tmp/opencode/task-002-verify-5.log`.

## Review round 1 fixup TDD cycle

Independent review round 1 (`.loom/evidence/reviews/pr-5-r1.md`) requested changes for Ed25519 key enforcement, single-use nonce consumption in `signDeveloper`, cross-instance/process nonce locking, and evidence wording.

Test-only review-fix commit `88bbea1` added tests for RSA/EC/private-PEM rejection, fail-closed provider wiring (adapter metadata, orchestration registry, nonce store), `signDeveloper` replay rejection across fresh providers, and cross-instance/process `FileNonceStore` consumption.

Red run on test-only commit `88bbea1` against pre-fix implementation `89b9b9c`:

- `npm run unit`: exit code `1`; `tests 50`, `pass 44`, `fail 6` (new Ed25519, wiring, replay, and nonce-lock tests failed)
- `npm run e2e`: exit code `1`; `tests 25`, `pass 23`, `fail 2` (signing-path nonce consumption assertions failed)
- Logs: `/private/tmp/opencode/task-002-fix-red-unit.log`, `/private/tmp/opencode/task-002-fix-red-e2e.log`

Green run after review-fix implementation commit `4441e9a`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 50`, `pass 50`, `fail 0`
- E2E: `tests 25`, `pass 25`, `fail 0`
- Coverage run: `tests 75`, `pass 75`, `fail 0`
- Coverage: all included core files 100% lines / 100% branches / 100% functions
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)
- Log: `/private/tmp/opencode/task-002-verify-6.log`

## Review round 2 fixup TDD cycle

Independent review round 2 (`.loom/evidence/reviews/pr-5-r2.md`) requested changes for ownership-safe nonce locking (or fail-closed behavior) and evidence wording corrections.

Test-only review-fix commit `67c0cb4` added tests for fail-closed held/stale nonce locks (concurrent instances and child processes, live lock untouched, stale dead-PID lock never stolen), a fresh `FileNonceStore` instance for durable cross-restart replay rejection, self-referential `rotatedFrom`, duplicate `keyStorage` references, EC public keys as `publicKeyPem`, and explicit tag payload signing via `signPlugin` with signature excluded from the signed payload.

Red run on test-only commit `67c0cb4` against pre-fix implementation `4441e9a`:

- `npm run unit`: exit code `1`; `tests 52`, `pass 51`, `fail 1` (fail-closed nonce lock test failed)
- `npm run e2e`: exit code `0`; `tests 25`, `pass 25`, `fail 0`
- Logs: `/private/tmp/opencode/task-002-fix2-red-unit.log`, `/private/tmp/opencode/task-002-fix2-red-e2e.log`

Green run after review-fix implementation commit `0545ce5`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 52`, `pass 52`, `fail 0`
- E2E: `tests 25`, `pass 25`, `fail 0`
- Coverage run: `tests 77`, `pass 77`, `fail 0`
- Coverage: all included core files 100% lines / 100% branches / 100% functions
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)
- Log: `/private/tmp/opencode/task-002-verify-7.log`

## Evidence-only commits

Bootstrap and review evidence commits change only `.loom/evidence/**`, preserving final implementation subject tree `94234afeb2c5b4086b8e91732be8fd3875c484b4`. Independent review history is recorded under `.loom/evidence/reviews/` with concrete PR and round numbers, including `pr-5-r1.md` and `pr-5-r2.md`, as evidence-only commits.
