# Independent Review: PR #2, Round 2

- Pull request: #2 (`task/arch-001-architecture` -> `release/v0.1.0`)
- Artifact: `.loom/architecture/architecture.md` revision 2
- Reviewed commit: `f68375e`
- Reviewer session: `ses_d72c2ed90ffe4XdRyOVbL6EuuC` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. High: repository config still allowed local key reference labels, contradicting local-only trust anchors.
2. Critical: key isolation from verification subprocesses/agent shells was not enforceable as specified (same-user-readable key files, string-layer hooks only).
3. Medium: stale-lock takeover not atomic and fencing did not cover all mutations.

## Non-blocking suggestions

1. Specify reviewer location/read-only checkout binding.
2. Map release acceptance criteria 1-9 (and full criteria) explicitly to test suites.
3. Generalize base-sync trigger to any main advance requiring release branch incorporation.
4. Specify clean-tree red execution and distinguish genuine test failures from infra/syntax failures.
5. Architecture reviewer uses same principles checklist; bind release version/type validation to plan artifact.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in architecture revision 3:

- Removed all key reference labels/trust/worktree-root fields from `.loom/config.json`; key references and worktree root come only from local trust config/options.
- Replaced file-based private keys with OS credential store/access-controlled in-process signing broker, denied shell for plugin-created sessions, added OS sandbox (`SandboxPort`/`SandboxedProcessRunner`, fail closed) for verification subprocesses, and direct-read isolation tests.
- Added exclusive guard-based atomic stale takeover with durable fencing counter and fencing validation before every state-mutating/external action, plus concurrency/stale-owner tests.
- Added reviewer read-only detached worktree, release acceptance criteria test traceability table, generalized base-sync trigger, clean-tree red execution with failure classification, architecture checklist and plan-bound version validation.

Re-review requested on revision 3.
