# Independent Review: PR #1, Round 2

- Pull request: #1 (`task/req-001-requirements` -> `release/v0.1.0`)
- Artifact: `.loom/requirements/requirements.md` revision 2
- Reviewed commit: `217ab85`
- Reviewer session: `ses_d73013e58ffeNpmIGfk4H2UrIO` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. TDD red evidence is invalidated by the subject-tree binding model.
2. Release readiness conflicts with per-task evidence invalidation across multiple serial task merges.
3. Evidence-only commits can forge or alter review and verification records.
4. Requirements/architecture approval currency is contradictory regarding subject tree and base advance.
5. Breaking-change major release flow is missing.
6. GitHub gateway contract lacks explicit merge-state and credential-validation reads.

## Non-blocking findings

1. Clarify hotfix-to-next-release handoff (incorporation path, acceptance invalidation, release-PR review scope).
2. Make task target release branch explicit when multiple release branches coexist.
3. Clarify change/bug merge-matrix row when approval and planning/task docs share a PR.
4. Specify developer key storage, asymmetric signing, missing/invalid key behavior, and isolation tests.
5. Specify tag evidence persistence through the PR path or tag payload.
6. Clarify verification of reviewed head/tree for squash and rebase merges.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in requirements revision 3:

- Added historical TDD red attestation semantics validated by commit ancestry/ordering, with a final TDD gate record preserving red attestations and binding current green evidence.
- Defined fresh release verification bound to the release candidate tree, while historical merged-task evidence remains valid for its own merged PR.
- Required plugin-evidence-key signatures for review/verification records and reconciliation of review verdicts against authoritative GitHub records, with tamper tests.
- Bound requirements/architecture approval solely to artifact identifier/revision/content hash; base rebases and non-artifact changes do not require re-approval.
- Added `release/v(X+1).0.0` major release flow and acceptance coverage.
- Extended gateway contract with merge-state/merged-commit reads and credential identity/permission validation.
- Added plugin evidence key definitions, reviewer key isolation criteria, annotated tag payload evidence, squash/rebase tree verification, explicit task target branch, clarified change/bug matrix row, and hotfix-to-next-release handoff rules.

Re-review requested on revision 3.
