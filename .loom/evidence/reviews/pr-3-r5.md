# Independent Review: PR #3, Round 5

- Pull request: #3 (`task/plan-001-v0.1.0-planning` -> `release/v0.1.0`)
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 5
- Reviewed commit: `f8823de`
- Reviewer session: `ses_d7277342fffer4t1e8D2W2elAz` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. Medium: Plan bootstrap passages still exempted only plugin-signed TDD gates, not verification and review evidence gates, contradicting design §14/backlog and the resolution claim.

## Non-blocking suggestions

1. Clarify `finalCommitSha` versus evidence-only commits and add gate validation for `finalSubjectTreeSha`/`baseCommitSha`.
2. Clarify whether unsigned Markdown bootstrap approval records satisfy approval gates during bootstrap.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in revisions 6:

- Both plan bootstrap passages now explicitly state tasks 001-009 do not require plugin-signed TDD, verification, or review evidence gates and that unsigned Git-tracked bootstrap records under `.loom/evidence/{tdd,verification,reviews}/...md` satisfy them; bootstrap approval records under `.loom/evidence/approvals/<artifact>-r<revision>.md` satisfy developer approval gates for approved revisions (requirements r5, architecture r7).
- Design §4/§6 and backlog US-08 #1 specify `finalCommitSha` is the final implementation/subject-tree commit at gate creation; later evidence-only commits under `.loom/evidence/**` are allowed and do not invalidate the gate; `loom_verify` validates `finalSubjectTreeSha` against recomputed subject tree and `baseCommitSha` against expected release base head.
- Design §14 and plan/backlog clarify unsigned Markdown bootstrap approval records are authoritative bootstrap approval evidence for those revisions during bootstrap; after signed automation adoption new approvals/acceptance require signed evidence while historical bootstrap approvals remain valid inputs.

Re-review requested on revisions 6.
