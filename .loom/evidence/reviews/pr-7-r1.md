# Independent Review: PR #7, Round 1

- Pull request: #7 (`task/plan-002-v0.1.0-planning` -> `release/v0.1.0`)
- Base: `7b963bae6120bbc85356e66598441c8daa578cdd`
- Reviewed commit: `40fd70f9bfb85acf46ada014afc66ee0dd44e1ae`
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 10
- Reviewer session: `ses_d720f3c49ffeNVsgg1msiQj922` (fresh context, read-only)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. High: Allowing release branches from an explicitly selected previous release tag conflicts with approved requirements r5 FR-8.7/FR-8.8/FR-8.9 and architecture r7 `ReleaseManager`, which require creating release branches from updated `main`; remove the previous-tag base option or obtain an approved requirements/architecture revision first.
2. High: Version-validation evidence schema in design §4 lacks an explicit `baseRef` field, while design/plan/backlog require recording the chosen base ref/commit; add `baseRef` and clarify `baseCommitSha` resolution and `previousTag` semantics.
3. High: Release-branch deletion lacks safe handling for checked-out branches (canonical checkout untouched), squash/rebase merges (safe `-d` fails), and coexisting active `release/*` branches; specify exact-branch targeting, force-delete conditions, checked-out resolution/cleanup-pending, and tests.
4. High: Task branch ownership/association and cleanup-pending resolution are not operationally defined; specify persisted ownership metadata, merged-PR/head matching, refusal to delete unowned/advanced branches, and an actionable manual resolution path for dirty/unregistered/unsafe worktrees.
5. High: Derived artifact status rules omit the pinned historical bootstrap exceptions for requirements r5/architecture r7 approvals and tasks 001-009 records; state projections and `Reconciler` must honor the same exceptions as gates and test historical derived status.

## Non-blocking suggestions

1. Clarify that artifact plus keyed JSON state record constitutes the FR-2.3 identifier/revision/status record.
2. Clarify release tag verification means annotated tag verification/local durable record, not the follow-up `.loom/evidence/tags/<version>.json` PR; align plan wording with required deletion/cleanup-pending.
3. Define `.loom/evidence/state/**` persistence/commit semantics so status updates do not dirty the canonical checkout.
4. Clarify cleanup applicability to non-task `task/*` PRs and define merge-verification scope for those PRs.
5. Add negative tests for unowned/advanced branches, deletion of protected refs, checked-out release branches, coexisting active release branches, and release cleanup not waiting on follow-up tag evidence.
6. Clarify "latest main head" as fetched authoritative remote `main`/GitHub SHA, not a stale local ref.

## Verification summary

- Changed files were exactly the three planning documents; requirements r5 and architecture r7 content hashes matched pinned approval hashes.
- Planning revision cross-references were consistently bumped to revision 10.
- Prettier check passed for the changed documents.
- Full `npm run verify` could not be independently completed because the reviewer environment's `node_modules` lacked `@eslint/js`; the docs-only diff does not affect code/tests and reported counts matched the prior verified baseline.
