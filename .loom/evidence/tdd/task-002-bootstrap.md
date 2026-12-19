# Bootstrap TDD Evidence: task-002

- Task: `task-002` (US-02 trusted keys, signed evidence, and developer authorization)
- Branch: `task/task-002-evidence-keys`
- Release base: `release/v0.1.0` at `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Bootstrap mode: unsigned manual evidence per design revision 9 §14
- Test commit: `825b265` (full commit `825b265` tree `4a394a96cb2f82467496243f5b3a11857a4a37ab`; subject tree excluding `.loom/evidence/**` `e88b03cc2e5cd9a6ca16018e46ce87eecf14d6e4`)
- Implementation commit: `89b9b9c` (full commit `89b9b9c` tree `f3be0520967e5d5b02562796599b49acbc600f34`; subject tree excluding `.loom/evidence/**` `2116a9aebaa014e17f7394b73ea6763fd43fed9c`)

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

Red run executed from a clean checkout of test-only commit `825b265` (`git archive 825b265`) with no implementation files present.

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 48`, `pass 21`, `fail 27`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `1`
  - Result: `tests 25`, `pass 19`, `fail 6`

Failure nature: genuine missing-module failures for the implementation contract, including `AssertionError [ERR_ASSERTION]: src/core/evidence.ts must exist`, `src/adapters/credential-store.ts must exist`, `src/adapters/protected-keys.ts must exist`, and `src/adapters/nonce-store.ts must exist`. The 21 unit and 19 e2e passing tests are pre-existing task-001 baseline tests.

Red logs captured locally during bootstrap:

- `/private/tmp/opencode/task-002-red-unit.log`
- `/private/tmp/opencode/task-002-red-e2e.log`

## Green phase

After implementation commit `89b9b9c`:

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 48`, `pass 48`, `fail 0`
- E2E: `tests 25`, `pass 25`, `fail 0`
- Coverage run: `tests 73`, `pass 73`, `fail 0`
- Coverage: `src/core/evidence.ts` 100% lines / 100% branches / 100% functions; `src/core/errors.ts` 100/100/100; `src/core/config.ts` 100/100/100; `src/core/changelog.ts` 100/100/100; all included files 100% lines / 100% branches / 100% functions
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Green verification log captured locally at `/private/tmp/opencode/task-002-verify-5.log`.

## Evidence-only commits

Bootstrap evidence commits change only `.loom/evidence/**`, preserving implementation subject tree `2116a9aebaa014e17f7394b73ea6763fd43fed9c`. Independent review history is recorded in `.loom/evidence/reviews/pr-<n>-r<round>.md` as evidence-only commits.
