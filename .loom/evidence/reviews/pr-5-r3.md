# Independent Review: PR #5, Round 3

- Pull request: #5 (`task/task-002-evidence-keys` -> `release/v0.1.0`)
- Base commit: `02566a0a26f8a175997823770f729983c88c8724` (subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)
- Reviewed head: `fb6ee4cce9c423478450b8969c2c4da9d097f94d`
- Reviewed subject tree: `94234afeb2c5b4086b8e91732be8fd3875c484b4` (excluding `.loom/evidence/**`)
- Reviewed full tree: `e7ec7f125b94cee4c7fe6016f7b64a393fae15ae`
- Reviewer session: `ses_d723cf383ffeEutU6VRPydsDoG` (fresh context)
- Verdict: `APPROVED`
- Blocking findings: 0

## Round-1 / Round-2 findings status

| Round | Finding | Status |
| --- | --- | --- |
| R1-1 | Ed25519-only key enforcement / private PEM as public key | Resolved; covered by tests |
| R1-2 | `signDeveloper` nonce consumption / replay / fail-closed wiring | Resolved; covered by tests |
| R1-3 | Cross-instance/process nonce single-use | Resolved; normal path single-winner, held/stale locks fail closed |
| R1-4 | TDD red-phase wording | Resolved; re-verified against independent runs |
| R2-1 | `FileNonceStore` stale-lock race / unsafe recovery / unconditional release | Resolved: stale recovery removed, acquisition never steals, token-checked release, timeout fails closed |
| R2-2 | Red-phase evidence inaccuracies / placeholder review paths | Resolved: baseline counts, 19 e2e passing test, `Promise.all` behavior, 13+20 assertion counts, concrete `pr-5-r1.md`/`pr-5-r2.md` references verified |

## Independent verification

- `npm run verify` at HEAD `fb6ee4c`: exit 0, all 8 checks passed:
  - format/lint/typecheck: pass
  - unit: 52 tests, 52 pass, 0 fail
  - e2e: 25 tests, 25 pass, 0 fail
  - coverage: 77 tests, 77 pass; `src/core/evidence.ts`, `errors.ts`, `config.ts`, `changelog.ts` all 100% lines / 100% branches / 100% functions
  - smoke: 1/1; changelog: up to date
- Baseline archive `02566a0`: unit 21/21, e2e 18/18.
- Red archive `825b265`: unit 48 tests (21 pass, 27 fail); e2e 25 tests (19 pass, 6 fail); assertion counts 13x `src/core/evidence.ts must exist` + 20x `src/adapters/credential-store.ts must exist`; the new task-002 config-override e2e test passes at red.
- Red archive `88bbea1` (against pre-fix implementation `89b9b9c`): unit 50 tests (44 pass, 6 fail); e2e 25 tests (23 pass, 2 fail).
- Red archive `67c0cb4` (against pre-fix implementation `4441e9a`): unit 52 tests (51 pass, 1 fail); e2e 25/25 pass, matching evidence.
- Independent lock race reproduction:
  - 40 trials x 12 concurrent instances against a live-PID lock: 0 winners, 0 rejected-count mismatches, 0 lock modifications, no nonce file written.
  - 40 trials x 12 concurrent child processes against a dead-PID stale lock: 0 winners, all `EVIDENCE_INVALID`, 0 lock modifications, no nonce file written.
  - 30 trials x 12 concurrent instances unlocked: exactly 1 winner every trial, no lock leftover.
  - 10 trials x 8 concurrent child processes unlocked: exactly 1 winner every trial, no lock leftover.
  - 5 trials x 8 distinct-nonce child processes: all 8 succeeded and all 8 records persisted.
- All commit/tree SHAs in evidence independently recomputed and matched; evidence-only commits preserve expected subject trees; no placeholders remain in task-002 TDD/verification evidence.
- Full diff from `02566a0` contains only task-002 implementation, tests/helpers, task notes, and evidence; commit structure is test-only commits (`825b265`, `88bbea1`, `67c0cb4`), implementation/fixup commits (`89b9b9c`, `4441e9a`, `0545ce5`), and evidence-only commits (`7ea5c08`, `2f6f7c4`, `2460a24`, `ca6bd6f`, `fb6ee4c`).

## Non-blocking findings / suggestions

- `writeTrustConfig` and `FileNonceStore.#write` may leave temp files on `rename` failure; consider cleanup around rename.
- If lock creation succeeds but `writeFile`/`sync` fails, an incomplete `.lock` can remain (fail-closed); consider best-effort cleanup and clearer timeout guidance.
- `#releaseLock` has a theoretical TOCTOU between `readFile` and `unlink` only if the lock is externally removed/replaced; normal store paths cannot trigger it.
- Evidence documents describe evidence-only commits generically; optional documentation improvement.
- Previously accepted deferrals remain: schema gate refinements owned by task-007/008; production OS keychain/credential-store adapter deferred behind `CredentialStorePort`.
