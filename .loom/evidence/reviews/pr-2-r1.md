# Independent Review: PR #2, Round 1

- Pull request: #2 (`task/arch-001-architecture` -> `release/v0.1.0`)
- Artifact: `.loom/architecture/architecture.md` revision 1
- Reviewed commit: `002f26c`
- Reviewer session: `ses_d72c8e85dffeCh5VrK2TabxMcN` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. Critical: trust anchors/key references allowed in Git-tracked `.loom/config.json`.
2. Critical: no enforceable isolation of keys, tokens, and environment from agent sessions and verification subprocesses.
3. High: TDD flow omits ordered test-writing/commit/evidence protocol and state machine.
4. High: role sessions lack location/worktree binding and document artifact branch workspace strategy.
5. High: developer decision authorization lacks enforceable application/KeyProvider boundary.
6. High: missing tool-facing and review-submission application interfaces.
7. High: release-branch lifecycle and release-branch base-sync workflow missing from flows/interfaces.
8. High: `GitPort` omits remote fetch/push/ref operations required for PR publishing and resume.
9. Medium: serial-task lock lacks atomic acquisition and durable active-task recovery.

## Non-blocking suggestions

1. Include approval-PR verification checks in requirements/architecture flow.
2. Add explicit traceability for NFR-1/6/7/9 and FR-1.4.
3. Require argv-only ProcessRunner commands and define timeout/output/redaction semantics.
4. Handle all OpenCode integration Credential.Value variants and auth identity/permission checks.
5. Specify key lifecycle (provisioning, rotation/revocation, backup, domain separation).
6. Clarify external write idempotency markers/digests, tag annotation payload schema, evidence-only push/mergeability.
7. Note experimental `ctx.session.wait`, timeout/interruption cleanup, transform replay safety/cleanup.
8. Expand fresh-context documentation plan for local setup, workflow map, troubleshooting.
9. Harden path handling with realpath/symlink resolution and task ID/slug validation.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in architecture revision 2:

- Moved trust anchors/public keys/fingerprints/key references to local-only trust config/OS credential store; rejected trust fields in repository config; added tamper tests requirement.
- Added concrete agent/subprocess isolation via permissions, tool/shell hooks, sanitized environment allowlists, reviewer least privilege, and key-isolation tests.
- Defined TDD state machine, test commit ownership, signed red/green/gate evidence, ancestry checks, docs-only rationale, merge-based base updates.
- Added worktree/location binding for all PR-producing roles, WorkspaceManager, commit/push ownership, and canonical checkout cleanliness.
- Added DeveloperDecisionService with DeveloperAuthorizationProof and DeveloperSigner boundary plus negative tests.
- Added WorkflowToolService role/path policy and ReviewSubmissionService with session mapping, signing, GitHub posting/reconciliation, duplicate prevention.
- Added release lifecycle methods, version-validation evidence, release branch base-sync flow/lock/review/acceptance rules, and e2e scenarios.
- Added remote Git fetch/push/ref operations and reconcile/retry rules.
- Added atomic durable external lock with fencing token, durable active-task derivation, stale takeover, and concurrency/cache-deletion tests.
- Incorporated all non-blocking suggestions into traceability, security, tooling, idempotency, and documentation sections.

Re-review requested on revision 2.
