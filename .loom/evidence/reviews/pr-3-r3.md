# Independent Review: PR #3, Round 3

- Pull request: #3 (`task/plan-001-v0.1.0-planning` -> `release/v0.1.0`)
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 3
- Reviewed commit: `0cb829c`
- Reviewer session: `ses_d727fc4f7ffebuSKyAI52Um3bM` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. High: Signing preimages not expressible through `KeyProvider` (proof/tag preimages differed from `{signer, payload}` envelope and no key-provider methods existed).
2. Medium: Verification ownership/ordering conflict across task-002/004/007 (task-004 required currency/requiredFor rules owned by task-007).
3. Medium: Merged-tree verification schema omitted `baseCommitSha` and undefined `<subject>` filename placeholder; apply base/timestamp rule to other evidence schemas.
4. Medium: Bootstrap task ordering contradicted required signed TDD/review evidence before automation exists; no bootstrap/adoption policy.

## Non-blocking suggestions

1. Define schema/location of local durable tag record and follow-up-PR `.loom/evidence/tags/<version>.json`.
2. Specify exact canonical proof fields for `proofDigest`, align `proofNonce`/nonce naming, validate `confirmedAt` range, bind decision target into proof/confirmation.
3. Add `reviewedAt` to ReviewPayload and clarify timestamps on TDD/version-validation records.
4. Clarify configured test paths include `testPaths.shared`; task-008 adds release-flow/integration changelog tests without duplicating task-001 unit tests.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in revisions 4:

- Proof and tag signatures now use the standard `{signer, payload}` envelope preimage via `KeyProvider.signPlugin`/`verifyPlugin` with signature excluded from payload, preserving the eight approved domains and non-circularity; tests specified in US-02/US-08.
- Ownership clarified: task-002 owns all evidence schemas including verification schema; task-004 owns sandbox/process runner and bound verification evidence production only; task-007 owns PR type sets/`requiredFor`/binding/gates including `isVerificationCurrent`/required-check/currency; task-006 Verifier records evidence without currency ownership.
- Merged-tree verification schema includes `baseCommitSha` with mismatch rejection and filename uses full `reviewedSubjectTreeSha`; TDD red/green/gate and version-validation records include commit/base SHAs and timestamps.
- Added Bootstrap and Adoption Policy in design §14, plan, and backlog preamble: tasks 001-009 use manual substantive gates with unsigned Git-tracked bootstrap evidence (`.loom/evidence/tdd/<task>-bootstrap.md`, verification bootstrap, review records); after task-009 merges and standalone smoke passes, signed plugin gates are adopted for v0.1.0 release flow and subsequent work; task-001 bootstraps config/tests/docs.
- Non-blocking: local durable tag record schema/path and follow-up-PR SignedEnvelope schema defined; proofDigest exact canonical fields and target/targetDigest/confirmedAt validation added with `nonce` naming aligned; `reviewedAt`/`recordedAt` timestamps added; testPaths.shared and task-008 changelog integration-test ownership clarified.

Re-review requested on revisions 4.
