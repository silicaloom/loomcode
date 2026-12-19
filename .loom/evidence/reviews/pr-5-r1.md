# Independent Review: PR #5, Round 1

- Pull request: #5 (`task/task-002-evidence-keys` -> `release/v0.1.0`)
- Base commit: `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Reviewed head: `7ea5c08a20d1d49f5f0f689c626387d2e6fcec13`
- Reviewed subject tree: `2116a9aebaa014e17f7394b73ea6763fd43fed9c` (excluding `.loom/evidence/**`)
- Reviewer session: `ses_d724c781cffeBXUgEssa1hfH3u` (fresh context)
- Verdict: `CHANGES_REQUESTED`
- Blocking findings: 4

## Blocking findings

1. Trust config and key provisioning accept non-Ed25519 keys and private-key PEM as `publicKeyPem` (`src/adapters/credential-store.ts`, `src/adapters/protected-keys.ts`). `publicKeyFingerprint` accepts PKCS8 private PEM and RSA keys; `importPrivateKey`/`provisionDeveloperKey` accept RSA/EC private keys while recording `algorithm: "ed25519"`. Required: enforce `asymmetricKeyType === "ed25519"`, reject private-key PEM for public keys, reject non-Ed25519 imports, and add negative tests for RSA/EC keys and private PEM in trust config.
2. `signDeveloper` does not enforce nonce single-use/replay rejection (`src/adapters/protected-keys.ts`). A valid proof can sign twice because `validateDeveloperAuthorizationProof` is stateless and no nonce store is consulted. Required: wire nonce consumption into the signing path (fail closed if missing) and add a test proving a consumed/replayed proof cannot sign evidence twice.
3. `FileNonceStore` is not single-use across concurrent instances/processes when `withGuard` is omitted (`src/adapters/nonce-store.ts`). Two instances can both consume the same nonce. Required: make the guard mandatory/fail-closed or implement durable cross-instance atomic consumption, and add a cross-instance/process concurrency test.
4. Bootstrap TDD evidence red-phase wording is inaccurate (`.loom/evidence/tdd/task-002-bootstrap.md`). It claims `protected-keys.ts` and `nonce-store.ts` missing-module messages appeared, but observed failures are `src/core/evidence.ts must exist` and `src/adapters/credential-store.ts must exist`; it also says no implementation files present though task-001 baseline files exist. Required: correct wording in an evidence-only commit preserving subject tree `2116a9aebaa014e17f7394b73ea6763fd43fed9c`.

## Non-blocking findings

- Acceptance payload validator allows `scenarios: []`; task-007/008 gates should enforce FR-8.2 scenario evidence.
- TDD red schema allows `exitCode: 0`, `failingTestCount: 0`, and string `failureParser`; task-008 gate validation should enforce nonzero exit/count and parser shape.
- Missing-orchestration-callback branch is untested separately from missing adapter metadata callback; adapters/ports are outside the configured coverage include.
- Key lifecycle hygiene: old private `KeyObject`s remain in provider memory after rotation/revocation; `writeTrustConfig` does not unlink temp file on write failure; trust config does not reject identical `keyStorage` references or self-referential `rotatedFrom`.
- Production OS credential-store adapter remains deferred per implementation notes; verify a later task covers it.
- Direct provider signature verification uses lenient base64 decoding; strict validation happens in `validateSignedEnvelope`.

## Reviewer verification

- Recomputed base/test/implementation/head trees and subject trees; all matched evidence labels and evidence-only commit preserved subject tree `2116a9aebaa014e17f7394b73ea6763fd43fed9c`.
- Ran `npm run verify`: exit 0, all 8 checks passed, 73 coverage tests, 100% line/branch/function coverage for included core files.
- Independent red run from `git archive 825b265`: unit exit 1 (48 tests, 21 pass, 27 fail); e2e exit 1 (25 tests, 19 pass, 6 fail); failure messages were 13x `src/core/evidence.ts must exist` and 20x `src/adapters/credential-store.ts must exist`.
- Scope, commit structure, key-material isolation scan, and test assertion substance checked.

Re-review requested after fixes are pushed.
