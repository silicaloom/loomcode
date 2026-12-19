# Independent Review: PR #5, Round 2

- Pull request: #5 (`task/task-002-evidence-keys` -> `release/v0.1.0`)
- Base commit: `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Reviewed head: `2460a24968f170c2fda0fd7a975ca7bb65153f5f`
- Reviewed subject tree: `dab2387a6496e6210208d3cf768a8e87c70bf572` (excluding `.loom/evidence/**`)
- Reviewer session: `ses_d7243d192ffezthcnuqrXPCeLS` (fresh context)
- Verdict: `CHANGES_REQUESTED`
- Blocking findings: 2

## Round-1 findings status

1. Ed25519 enforcement: resolved (negative tests cover RSA/EC private imports, RSA public key, and private PEM as public key).
2. `signDeveloper` nonce consumption/replay/fail-closed: resolved (requires adapter metadata, orchestration, and nonce store wiring; consumes nonce after validation; replay rejected on same/fresh provider).
3. `FileNonceStore` cross-instance/process single-use: not resolved. Normal-path lock works, but stale-lock recovery is race-prone and can double-consume a nonce.
4. Bootstrap TDD red-phase wording: not fully resolved. Missing-module wording improved, but baseline passing-test count and `Promise.all` behavior are inaccurate, and placeholder review path patterns remain.

## Blocking findings

1. `FileNonceStore` stale-lock recovery is not atomic (`src/adapters/nonce-store.ts` `#withFileLock`/`#clearStaleLock`). `#clearStaleLock` reads/stats then unlinks without ownership verification, so two instances observing a stale lock can race and unlink each other's fresh locks; age-based stealing can also remove a live holder's lock, and unconditional `finally` unlink can delete another holder's lock. Reviewer reproduced 2 winners in 3 of 40 trials with 12 concurrent instances and a dead-PID stale lock. Required: ownership-safe acquisition/recovery/release or fail closed (including mandatory `withGuard` option), add stale-lock concurrency tests proving exactly one winner or fail-closed behavior, ensure live locks are not stolen, and update evidence/implementation notes that overstated the guarantee.
2. Red-phase evidence inaccuracies (`.loom/evidence/tdd/task-002-bootstrap.md`): baseline task-001 has 21 unit and 18 e2e tests; at red commit `825b265` 19 e2e tests pass because one new task-002 config-override test passes using pre-existing `src/core/config.ts`. `loadKeyModules` uses `Promise.all` and surfaces one missing-module rejection rather than stopping sequentially; observed logs show 13 `src/core/evidence.ts must exist` and 20 `src/adapters/credential-store.ts must exist`. Placeholder review path patterns `.loom/evidence/reviews/pr-<n>-r<round>.md` remain in TDD and verification evidence. Required: correct wording and replace placeholders in evidence-only commits preserving subject tree `dab2387a6496e6210208d3cf768a8e87c70bf572` (updated after lock fix).

## Non-blocking findings

- Add base commit SHA to review records (round 1 lacked it; round 2 records it).
- Fresh-provider replay test reuses same `FileNonceStore` instance; use a new store over the same file path to prove durable cross-restart replay rejection end-to-end.
- Add negative tests for self-referential `rotatedFrom`, duplicate `keyStorage` references, and EC public key as `publicKeyPem`.
- Add explicit tag payload signing/verification test via `signPlugin` + `validateTagAnnotation` with signature excluded from payload.
- Temp files may remain on `close`/`rename` failure in trust config/nonce store writes.
- Previously accepted schema deferrals remain for task-007/008 gates; production OS credential-store adapter remains deferred.

## Reviewer verification

- Recomputed base/test/implementation/fixup/head trees and subject trees; all matched evidence labels and evidence-only commits preserved subject tree `dab2387a6496e6210208d3cf768a8e87c70bf572`.
- Ran `npm run verify` at `2460a24`: exit 0, all 8 checks passed, 75 coverage tests, 100% line/branch/function coverage for included core files.
- Independently reproduced red/green counts for `825b265`, `88bbea1`, `89b9b9c`, and baseline `02566a0` (21 unit, 18 e2e).
- Reproduced stale-lock race with 12 concurrent `FileNonceStore` instances against a dead-PID lock (3/40 trials with 2 winners).

Re-review requested after lock fix, evidence corrections, and updated evidence-only commit preserving the new subject tree.
