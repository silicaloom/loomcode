# Independent Review: PR #2, Round 3

- Pull request: #2 (`task/arch-001-architecture` -> `release/v0.1.0`)
- Artifact: `.loom/architecture/architecture.md` revision 3
- Reviewed commit: `27020d9`
- Reviewer session: `ses_d72befdbcffe0MYiv9fcjPhwD1` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. High: authoritative developer identity missing from local trust config and DeveloperDecisionService signed payload.
2. High: sandbox did not deny credential-store IPC/CLI access; broker key source unspecified; read-tool symlink validation missing.
3. High: stale-guard recovery, renewal/release races, check-then-act fencing, and atomic fencing counter update gaps.

## Non-blocking suggestions

1. Add base-sync divergence check to release readiness, acceptance, release PR creation, and merge gates.
2. Use `release/v(X+1).0.0` notation.
3. Define TDD red parser contract in config.
4. Add key-provider/key-isolation suites to acceptance traceability rows 4/5.
5. Clarify config wording around trust/signature policy and verification declaration.

## Author resolution

All blocking findings and non-blocking suggestions were addressed in architecture revision 4:

- Local trust config now stores authoritative developer identity bound to pinned key fingerprint; DeveloperDecisionService binds it into signed payload/evidence; repository label is display-only; traceability/tests added.
- Sandbox now denies keychain/credential-store IPC and credential CLI tools in addition to files/network; broker loads keys only from OS credential storage/keychain into memory with no export; read tools realpath/symlink validated; IPC/CLI/symlink isolation tests added.
- Replaced guard with crash-released OS advisory lock (`GuardPort`/fcntl/flock); all lock ops/local mutations under guard; atomic temp+fsync+rename fencing counter and lock writes; release/takeover atomic under guard; external actions validate under guard/reconcile; tests for guard crash, races, delayed stale owner.
- Added base-sync checks at all release gates, corrected major branch notation, defined red-failure parser contract, updated traceability rows and config wording.

Re-review requested on revision 4.
