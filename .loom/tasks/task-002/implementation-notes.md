# Implementation Notes: task-002

- Task: `task-002` (US-02)
- Branch: `task/task-002-evidence-keys`

## Summary

- Added `src/core/evidence.ts` with canonical JSON serialization, SHA-256 digests, the standard `{ signer, payload }` envelope preimage, exactly the eight approved signing domains, strict validators for approval, acceptance, review, verification (subject and candidate tree binding), TDD green/red/gate, merged-tree verification, version-validation, and tag payloads, plus `DeveloperAuthorizationProof` validation.
- Added `EvidenceError` and `KeyError` with actionable `nextAction` fields in `src/core/errors.ts`.
- Added `src/ports/keys.ts` and `src/ports/credential-store.ts` interfaces.
- Added `InMemoryCredentialStore` and `publicKeyFingerprint` in `src/adapters/credential-store.ts`; private keys stay in the credential-store/broker and are never written to trust config or evidence.
- Added `ProtectedKeyProvider` and trust-config validation/atomic writes in `src/adapters/protected-keys.ts`: first initialization pins Ed25519 plugin and developer keys, provisioning binds authoritative developer identity to fingerprint, rotation retires old keys while preserving historical verification, revocation fails gates, missing/invalid/mismatched/revoked active keys fail closed with actionable `KeyError`, and `signDeveloper` fails closed unless adapter session-metadata and orchestration-registry callbacks are wired.
- Added `FileNonceStore` and `validateAndConsumeDeveloperProof` in `src/adapters/nonce-store.ts` with atomic durable nonce recording and replay rejection.
- Added unit tests for evidence schemas/signing/proof validation, key provider lifecycle/fail-closed behavior/trust validation, and nonce storage, plus e2e tamper/forgery/self-approval/key-lifecycle/key-isolation scenarios.

## Verification

See `.loom/evidence/verification/task-002-bootstrap.md` and `.loom/evidence/tdd/task-002-bootstrap.md`.

## Known limits carried to later tasks

- `DeveloperDecisionService` and `ReviewSubmissionService` consuming these primitives are implemented in task-007.
- Lock guard integration for nonce writes is wired through the optional `withGuard` hook and completed with task-006's `FileLockManager`.
- OS keychain/credential-store adapter implementation for production persistence is isolated behind `CredentialStorePort`; tests use the in-process signing broker adapter.
