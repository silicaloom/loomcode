# Implementation Notes: task-002

- Task: `task-002` (US-02)
- Branch: `task/task-002-evidence-keys`

## Summary

- Added `src/core/evidence.ts` with canonical JSON serialization, SHA-256 digests, the standard `{ signer, payload }` envelope preimage, exactly the eight approved signing domains, strict validators for approval, acceptance, review, verification (subject and candidate tree binding), TDD green/red/gate, merged-tree verification, version-validation, and tag payloads, plus `DeveloperAuthorizationProof` validation.
- Added `EvidenceError` and `KeyError` with actionable `nextAction` fields in `src/core/errors.ts`.
- Added `src/ports/keys.ts` and `src/ports/credential-store.ts` interfaces.
- Added `InMemoryCredentialStore` and `publicKeyFingerprint` in `src/adapters/credential-store.ts`; private keys stay in the credential-store/broker and are never written to trust config or evidence. Public/private PEM parsing enforces Ed25519 keys only and rejects private-key PEM supplied as a public key.
- Added `ProtectedKeyProvider` and trust-config validation/atomic writes in `src/adapters/protected-keys.ts`: first initialization pins Ed25519 plugin and developer keys, provisioning binds authoritative developer identity to fingerprint, rotation retires old keys while preserving historical verification, revocation fails gates, missing/invalid/mismatched/revoked active keys fail closed with actionable `KeyError`, and `signDeveloper` fails closed unless adapter session-metadata, orchestration-registry, and durable nonce-store wiring are present. `signDeveloper` consumes the proof nonce after proof/payload validation and rejects replayed proofs. Rotated/revoked private key objects are removed from provider memory, and trust config rejects self-referential `rotatedFrom`, duplicate credential references, private-key PEM public keys, and non-Ed25519 keys.
- Added `FileNonceStore` and `validateAndConsumeDeveloperProof` in `src/adapters/nonce-store.ts` with atomic durable nonce recording and replay rejection. `FileNonceStore` uses an optional external guard or an internal lock file with a unique owner token; acquisition never steals held or stale locks (it fails closed after the lock timeout), and release only removes the lock when the token still matches, so concurrent instances/processes cannot consume the same nonce twice and a stale lock requires explicit manual removal.
- Added unit tests for evidence schemas/signing/proof validation, key provider lifecycle/fail-closed behavior/trust validation, and nonce storage, plus e2e tamper/forgery/self-approval/key-lifecycle/key-isolation scenarios.

## Verification

See `.loom/evidence/verification/task-002-bootstrap.md` and `.loom/evidence/tdd/task-002-bootstrap.md`.

## Known limits carried to later tasks

- `DeveloperDecisionService` and `ReviewSubmissionService` consuming these primitives are implemented in task-007.
- `FileNonceStore` accepts task-006's `FileLockManager` through the optional `withGuard` hook; its internal token-checked lock provides cross-instance/process single-use semantics until then and fails closed on held or stale locks rather than stealing them.
- OS keychain/credential-store adapter implementation for production persistence is isolated behind `CredentialStorePort`; tests use the in-process signing broker adapter.
- Acceptance `scenarios` non-empty enforcement and TDD red `exitCode`/`failingTestCount`/parser-shape gate checks are owned by task-007/task-008 gate services; the task-002 schemas keep the validated fields for those gates.
