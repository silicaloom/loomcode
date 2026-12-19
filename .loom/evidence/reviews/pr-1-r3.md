# Independent Review: PR #1, Round 3

- Pull request: #1 (`task/req-001-requirements` -> `release/v0.1.0`)
- Artifact: `.loom/requirements/requirements.md` revision 3
- Reviewed commit: `5903db1`
- Reviewer session: `ses_d72fd7657ffe02ZSIHUEROJdvP` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. Analysis-only change/bug PR was incorrectly exempted from independent review, conflicting with `docs/idea.md` section 4.
2. Base-advance updates conflicted with TDD red attestation ancestry when rebasing task branches.
3. Glossary Approval definition still bound approvals to a commit, conflicting with artifact-content binding.
4. Next-release branch base sync PR lacked a defined branch path, PR type, and merge-matrix rule.

## Non-blocking findings

1. Add authenticated identity/permission validation to the gateway contract operation list and clarify active-but-invalid integration behavior.
2. Define plugin evidence key lifecycle/storage, signing scope for TDD records, fail-closed behavior, and key isolation acceptance tests.
3. Define initial-release `v0.1.0` bootstrap version validation.
4. Clarify unverifiable squash/rebase task merges block release readiness and define the merged-tree reference in FR-8.1.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in requirements revision 4:

- Removed analysis-only exemption; added explicit analysis-only, approval-only, and combined change/bug rows plus FR-9.5/6 and acceptance test.
- Required task base updates to merge the updated base branch rather than rebase, preserving TDD commit ancestry, with acceptance test.
- Updated glossary Approval definition to artifact identifier/revision/content hash with informational commit/PR context.
- Added release branch base sync PR path (`task/<id>-sync-main` -> `release/vX.Y.Z`), merge-matrix row, review/verification rules, and handoff acceptance test.
- Added gateway identity/permission validation operation and active-but-invalid integration fail-closed behavior.
- Defined plugin evidence key storage/lifecycle/fail-closed/signing scope and key isolation tests.
- Added initial `v0.1.0` bootstrap validation and clarified squash/rebase release-readiness blocking.

Re-review requested on revision 4.
