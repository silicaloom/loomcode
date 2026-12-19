# Independent Review: PR #3, Round 2

- Pull request: #3 (`task/plan-001-v0.1.0-planning` -> `release/v0.1.0`)
- Artifacts: `.loom/design/design.md`, `.loom/releases/v0.1.0/plan.md`, `.loom/releases/v0.1.0/backlog.md` revision 2
- Reviewed commit: `56ad782`
- Reviewer session: `ses_d7285b4fdffeVUjIdYicxp2egv` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. High: Task ownership/ordering contradictions (design §12 agent/shell tests in task-008 vs adapter task-009; design §13 sandbox owned by task-005 vs task-004).
2. High: Signing domains inconsistent with architecture revision 7 (new `plugin-tdd-green/v1`, unsigned-domain proof signature, merged-tree evidence domain).
3. High: `DeveloperAuthorizationProof`/approval binding gaps (no proofId/nonce/digest in approval/acceptance payloads; loom-* denylist instead of verified interactive session identity; approver identity/key fingerprint not bound into signed payload/signer).
4. Medium: CHANGELOG ordering (descending semver rule, inclusion/order tests) missing.
5. Medium: Tag signing payload circular (`signature` inside signed payload) and Git-tracked tag evidence flow incomplete (annotation authoritative, evidence only via follow-up PR).
6. Medium: Merged-tree verification evidence persistence/signing path/schema/domain/tests undefined.

## Non-blocking suggestions

1. Align US-09 hook names with `ctx.tool.hook("execute.before")`/`ctx.shell.hook("create.before")`.
2. Merge duplicate `changelog` bullets in design §12.
3. Restore structured review findings/verdict schema.
4. Clarify ReviewSubmissionService order: post/reconcile GitHub first for IDs, then sign/persist evidence; partial-failure reconciliation.
5. Add missing GitHub token prefixes (`gho_`, `ghu_`, `ghs_`, `ghr_`) to redaction patterns/tests.
6. Allow shared test helper paths in test commits.
7. Include GitHub/Git adapter contract tests in smoke check description.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in revisions 3:

- Design §12 now places agent/shell isolation tests in task-009 and §13 assigns sandbox/process runner to task-004; design/plan/backlog ownership is consistent.
- Domains now exactly match the eight architecture-approved prefixes; TDD green and merged-tree verification use `loomcode/plugin-verification/v1`; proof signature uses decision-purpose domain with plugin signer; tag uses non-circular `plugin-tag/v1` preimage; signer kind/fingerprint bound into envelope preimage; domain/signature tests added.
- Approval/acceptance payloads bind approver `{id,keyFingerprint}`, `proofId`/`proofNonce`/`proofDigest`; proof validation uses explicit interactive agent allowlist + adapter-verified session metadata + orchestration registry + purpose-bound proof signature; replay/agent/tool/fingerprint rejection tests added.
- CHANGELOG descending semver newest-first ordering, inclusion rule, and multi-release/ordering/drift tests specified in design/plan/backlog.
- Tag annotation schema non-circular signature preimage defined; annotated tag authoritative at release time, local durable record outside cache, `.loom/evidence/tags/<version>.json` only via follow-up PR.
- Merged-tree verification evidence path/schema/domain/signature validation/tests added to design/plan/backlog.
- Non-blocking items: hook names aligned, duplicate changelog bullet merged, structured review schema restored, ReviewSubmissionService order/partial-failure reconciliation specified, redaction token prefixes expanded, shared helper test paths allowed and tested, smoke includes adapter contract tests.

Re-review requested on revisions 3.
