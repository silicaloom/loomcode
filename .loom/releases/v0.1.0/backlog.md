# Backlog: v0.1.0

- Document ID: `backlog`
- Revision: `6`
- Status: `draft`
- Release: `v0.1.0`
- Design: `.loom/design/design.md` revision 6
- Release plan: `.loom/releases/v0.1.0/plan.md` revision 6

Each user story delivers an end-to-end testable developer scenario and maps one-to-one to one implementation task. Every behavioral task must produce both e2e and unit TDD red/green evidence (tests committed on a clean test-only commit, genuine parsed red failures, implementation, green, full verification, signed TDD gate). Docs-only rationale is allowed only for genuinely non-behavioral tasks and must be validated by the reviewer.

**Bootstrap/adoption policy**: tasks 001-009 build LoomCode itself before the plugin adapter/commands/tools and signing/verification automation are complete. In bootstrap mode they carry out the same substantive gates manually (test-first e2e+unit red/green, full local verification, serial branch/worktree and PR into `release/v0.1.0`, fresh-context independent review) and record unsigned bootstrap evidence at `.loom/evidence/tdd/<task>-bootstrap.md`, `.loom/evidence/verification/<task>-bootstrap.md`, `.loom/evidence/reviews/pr-<n>-r<round>.md`, and `.loom/evidence/approvals/<artifact>-r<revision>.md` (commit/tree SHAs, commands, exit codes, reviewer verdict). Plugin-signed TDD, verification, and review evidence gates are not required for tasks 001-009; the unsigned bootstrap records under `.loom/evidence/{tdd,verification,reviews}/...md` satisfy those evidence gates for tasks 001-009, and unsigned Markdown approval records satisfy bootstrap developer-approval gates for the approved artifact revisions (requirements r5, architecture r7). After task-009 merges and the standalone smoke passes, signed plugin gates are adopted for the v0.1.0 release flow and all subsequent work. Where "TDD e2e + unit evidence recorded" appears in US-01..US-09, tasks 001-009 satisfy it with these bootstrap records; later work satisfies it with signed plugin evidence.

## US-01 — Project baseline and verification entrypoint

- Task: `task-001` (branch `task/task-001-project-baseline`)
- Scenario: As a developer, I can clone the repository, inspect standard files (README, MIT LICENSE, CHANGELOG, AGENTS.md, docs guides), run `npm run verify`, and validate `.loom/config.json` so that every later task has a working local verification and documentation baseline.
- Acceptance:
  1. `package.json`, TypeScript/Prettier/ESLint configs, Node test runner setup exist and run on Node 26; `npm run verify` runs configured checks.
  2. `.loom/config.json` declares argv-only checks (`format`, `lint`, `typecheck`, `unit`, `e2e`, `coverage`, `smoke`, `changelog`) with the required `requiredFor` matrix, coverage floors >= 90/90, configured `testPaths` (unit, e2e, shared helpers), and red-failure parsers for `unit`/`e2e`; config validation rejects unknown/trust/sandbox/env/worktree fields and invalid branch patterns.
  3. README, LICENSE (MIT), CHANGELOG, AGENTS.md, and docs/{development,setup,workflow,troubleshooting}.md exist; docs link to `.loom/` source-of-truth artifacts without duplicating them; `docs/setup.md` covers key provisioning/rotation/backup, auth precedence, and worktree root, and workflow/troubleshooting topics are covered.
  4. Shared deterministic changelog renderer (`src/core/changelog.ts`) and `scripts/changelog.mjs --write/--check` aggregate `.loom/releases/*/release-notes.md` in descending semver order (newest first, numeric major/minor/patch, tie-break full version string), with task-001 owning unit tests for multiple releases, ordering, inclusion/exclusion, and drift detection; baseline smoke test exists for task-001.
  5. E2E discoverability/config/verify tests and unit tests cover root files, AGENTS.md topics/links, docs links, no duplicated workflow content (except derived CHANGELOG), config defaults, and branch/version naming; TDD e2e + unit evidence recorded.

## US-02 — Trusted keys, signed evidence, and developer authorization

- Task: `task-002` (branch `task/task-002-evidence-keys`)
- Scenario: As a developer, I can provision local trust config and OS credential-store keys, have the plugin sign and verify domain-separated evidence, and rely on the plugin rejecting tampered, forged, replayed, revoked-key, or self-approved records so evidence-only commits cannot forge gates.
- Acceptance:
  1. First initialization generates and pins the Ed25519 plugin evidence key through the credential store/broker; developer key/identity provisioning binds authoritative identity to fingerprint in local trust config; trust config records key references, creation/rotation/retirement/revocation; retired keys still verify historical evidence and revoked keys fail gates.
  2. `ProtectedKeyProvider` loads public keys/trust config only from local trust config/OS credential store and private keys only into plugin memory/broker (no plaintext files, no export); missing/invalid/mismatched/revoked keys fail closed with actionable `KeyError.nextAction`; key material never appears in logs or serialized records.
  3. Persistence tests prove a fresh provider after plugin reload/process restart/cache deletion verifies previously signed evidence and fails closed when the plugin key is missing/invalid; repository config trust overrides are rejected.
  4. Canonical JSON and Ed25519 domain-separated signing/verification cover approval, acceptance, review, verification (including TDD green and merged-tree verification), TDD red/gate, version-validation, and tag records using exactly the eight architecture-approved domains; all schemas include applicable commit/base SHAs and timestamps (including TDD gate `finalCommitSha`); proof and tag signatures use the standard `{signer, payload}` envelope preimage through `KeyProvider.signPlugin`/`verifyPlugin` with signature excluded from payload; tamper/substitution/wrong-domain/wrong-key/signer-fingerprint detection is tested.
  5. `DeveloperAuthorizationProof` schema/validation rejects tool-origin, non-allowlisted/agent-role sessions, orchestrated sessions, self-approval, wrong-purpose/target, expired/target-mismatched confirmation, and replayed nonces; proof signature uses the decision-purpose domain (`loomcode/developer-approval/v1` or `loomcode/developer-acceptance/v1`) with plugin signer and standard envelope preimage; interactive session allowlist/metadata is verified; nonces are single-use and durably recorded; `proofDigest = SHA-256(canonicalJson(proofWithoutSignature))` and `targetDigest` are verified; authoritative developer identity+key fingerprint from local trust config are bound into signed approval/acceptance payloads together with `proofId`/`nonce`/`proofDigest`, and signing is unreachable without proof.
  6. E2E tamper/forgery/self-approval/key-lifecycle scenario tests and unit tests cover all rules/branches/error paths; TDD e2e + unit evidence recorded.

## US-03 — Isolated Git worktrees and workspace operations

- Task: `task-003` (branch `task/task-003-git-workspace`)
- Scenario: As a developer, I can let the plugin prepare isolated worktrees from a release branch, commit/fetch/push non-force through real Git, compute subject and candidate tree hashes, merge base advances preserving ancestry, and clean up without touching my canonical checkout.
- Acceptance:
  1. `GitCliAdapter` uses argv-only `execFile` (no shell) and supports branch/commit/worktree add/remove/list/merge-base/ancestry/fetch/push non-force/ls-remote/tag/status/diff.
  2. `subjectTreeSha` excludes `.loom/evidence/**`; `candidateTreeSha` additionally excludes `.loom/releases/<version>/release-notes.md`; evidence-only commits keep subject tree stable and release-notes-only commits keep candidate tree stable.
  3. Worktrees are created under the local worktree root, document roles get `task/<id>-<slug>` from the release branch, reviewers get read-only detached checkouts, cleanup is safe, canonical checkout is untouched, and realpath/symlink escape attempts are rejected.
  4. `WorkspaceStore` writes `.loom` files atomically (temp+fsync+rename) within allowed path policies and rejects traversal/absolute/symlink escapes.
  5. Real temporary Git repo/remote tests cover fetch/push retry/idempotency and base-advance merge preserving test commit ancestry; e2e + unit tests cover all paths; TDD e2e + unit evidence recorded.

## US-04 — Sandboxed verification with signed evidence

- Task: `task-004` (branch `task/task-004-sandbox-verify`)
- Scenario: As a developer, I can run configured verification commands inside an OS sandbox with a sanitized environment and receive signed verification evidence bound to the current subject or release-candidate tree and base commit, while secrets/keys remain inaccessible and unsandboxed execution fails closed.
- Acceptance:
  1. `SandboxedProcessRunner` executes validated argv arrays only with a fixed environment allowlist (no config-defined env extension), timeout/process-group kill, bounded output, exit/signal capture, and built-in redaction patterns.
  2. macOS `sandbox-exec` profile and Linux `bwrap` profile deny reads/writes of local trust/key/credential paths, keychain/credential-store IPC (mach services, D-Bus/Secret Service sockets), credential CLI tools, and network; Linux ordered mounts preserve the default worktree root under `/home` while hiding trust/key paths and sockets; unavailable/failed sandbox initialization fails closed.
  3. Real sandbox integration tests (macOS locally; Linux when `bwrap` exists) prove direct file, keychain IPC/CLI, symlink-escape, and network attempts fail; default worktree root remains accessible; unit tests cover missing-sandbox fail-closed and profile content.
  4. Verification evidence schema (owned by task-002) includes `treeKind: "subject" | "candidate"`, `boundTreeSha`, `subjectTreeSha`, `candidateTreeSha`, `commitSha`, `baseCommitSha`, check result, command, output summary, and run ID; task-004 produces signed verification evidence bound to the requested tree kind/base, while currency evaluation (`isVerificationCurrent` for release-notes-only commits/evidence-only base advances) and required-check selection per PR types are owned and tested by task-007.
  5. E2E verification scenario tests and unit tests cover all rules/error paths; TDD e2e + unit evidence recorded.

## US-05 — GitHub gateway, auth precedence, and idempotent external actions

- Task: `task-005` (branch `task/task-005-github-gateway`)
- Scenario: As a developer, I can rely on the plugin to authenticate to GitHub with deterministic precedence, create/update/review/merge PRs and read checks/merge state/tags through one normalized gateway, and reconcile idempotently without duplicate posts or secret leaks.
- Acceptance:
  1. `GitHubGateway` contract is implemented by REST, `gh` CLI, and fake adapters: `validateAuth`, repo/branch/PR get/create/update/list, reviews/comments with returned `githubReviewId`/`githubCommentId`/marker/bodyDigest, commit statuses/check runs/required checks/branch rules, mergeability/merge state with merged commit, merge PR, tags.
  2. Auth resolver precedence is `GITHUB_TOKEN` -> active OpenCode GitHub integration credential (non-external; External routes to CLI or fails closed) -> authenticated `gh`; invalid configured credential fails closed; identity/permissions validated before use; errors/logs redact tokens.
  3. Local contract tests use a local HTTP server for REST and a shim `gh` executable for CLI; fake gateway implements the full contract with failure/race injection.
  4. Idempotency tests reconcile marker + review/comment ID + commit SHA + body digest and prevent duplicate reviews/comments; missing/mismatched IDs are rejected.
  5. E2E gateway/auth scenario tests and unit tests cover precedence/fail-closed/redaction; TDD e2e + unit evidence recorded.

## US-06 — Single active task lock, verifier, and resume reconciliation

- Task: `task-006` (branch `task/task-006-lock-resume`)
- Scenario: As a developer, I can start or resume a task safely knowing only one task is active, crashes release the guard without deadlock, stale owners cannot mutate state, and resume reconciles Git/GitHub state without repeating completed actions or trusting stale evidence.
- Acceptance:
  1. `FileLockManager` uses `GuardPort` (fs-ext `flock` on persistent guard file, OS-released on crash); acquire/renew/release/stale takeover/fencing-counter updates all run under guard with atomic temp+fsync+rename writes for lock and counter.
  2. Stale takeover re-reads/validates heartbeat expiry and owner inactivity under guard and has a single winner; renewal/release racing takeover cannot remove a new owner's lock; a stale owner delayed between token validation and mutation is rejected; tests cover crash while holding guard, concurrent acquire, concurrent takeover, plugin reload, and cache deletion during active task.
  3. Durable active-task derivation from `.loom` evidence/branches/worktrees/open/merged PRs prevents concurrent tasks even after `ctx.storage` deletion and resumes the existing run.
  4. `Verifier` runs configured checks through the sandbox and delegates bound verification-evidence production to task-004's producer (using task-002 schemas) for the requested check set (currency/current-stale evaluation is owned by task-007 gates).
  5. `Reconciler` fetches remote refs, verifies evidence signatures, matches authoritative GitHub review/comment ID + commit SHA + body digest + merge/tag state, recovers stale locks/worktrees, and avoids duplicate PRs/reviews/comments/merges/tags.
  6. E2E lock/resume scenario tests with real filesystem/temp Git/fake GitHub and unit race tests cover all paths; TDD e2e + unit evidence recorded.

## US-07 — Document workflows, independent review, and developer decisions

- Task: `task-007` (branch `task/task-007-document-workflows`)
- Scenario: As a developer, I can run requirements, architecture, planning, change, and bug workflows that use isolated worktrees and fresh role sessions, collect independent reviews, record signed developer approvals/acceptance only through interactive confirmation, and enforce combined PR gates and evidence currency.
- Acceptance:
  1. Pure workflow core covers artifacts/path policy/content hashes, version rules (initial v0.1.0, next minor, patch, major, plan-bound validation), PR type sets (`approval`, `planning`, `analysis`, `task`, `release-prep`, `release`, `sync`) with unioned gates for combined PRs, concrete `requiredFor` matrix, change/bug classification/routing, status categories/next actions.
  2. Binding/gate rules own and test `isVerificationCurrent`/required-check selection/currency (release-notes-only commits, evidence-only base advances), evidence-only commits, subject/candidate trees, release-notes exclusion, historical merged-task evidence, TDD red exemptions, artifact content approval currency, verification base-advance refresh, release readiness, acceptance, and sync checks.
  3. `Loom` facade implements initialize/status/resume/requirements/architecture/planning/change/bug workflows; `DeveloperDecisionService` is the only path to signed approvals/acceptance, validates proof target/targetDigest/confirmation timing/standard-envelope proof signature and authoritative identity from local trust config, binds `proofId`/`nonce`/`proofDigest` and approver identity+key fingerprint into payloads, and rejects unauthorized callers.
  4. `WorkspaceManager` creates document-role worktrees and reviewer read-only detached checkouts; `RoleOrchestrator` creates fresh sessions with agent/model/location/permissions, records registry entries, waits with timeout/interrupt cleanup; `WorkflowToolService` enforces role/session/path policies; `ReviewSubmissionService` maps reviewer session to review run, validates structured findings/verdict, posts/reconciles to GitHub first to obtain `githubReviewId`/`githubCommentId`, then signs/persists evidence, handles partial-failure reconciliation without duplicates, and rejects duplicates.
  5. Fake-port e2e tests cover approval gate, planning/analysis review, combined approval+analysis PR, change routing, base-advance approval currency, and review/verification staleness; unit tests cover all rules/branches/error paths; TDD e2e + unit evidence recorded.

## US-08 — TDD task workflow, release lifecycle, and full end-to-end workflow

- Task: `task-008` (branch `task/task-008-task-release`)
- Scenario: As a developer, I can complete a full release workflow from requirements to tag with TDD tasks, serial lock, independent review/auto-merge, release prep/changelog, fresh candidate verification, acceptance, release PR/tag, next/major/hotfix releases, and base sync using real Git repositories and fakes.
- Acceptance:
  1. `TaskManager` enforces serial task lock, TDD state machine with test-path policy (configured unit/e2e paths plus shared helper paths allowed; `src/` implementation paths rejected before red) and clean test commit, genuine parsed red failures rejecting infra/syntax/compile/passing-only, signed red attestations with session/run IDs, green evidence schema/path under `loomcode/plugin-verification/v1`, full verification including `coverage`, TDD gate `finalCommitSha`/`finalSubjectTreeSha`/`baseCommitSha`/signature/ancestry/test-path validation binding final implementation head, recomputed subject tree, expected base head, and green `commitSha` (later evidence-only commits under `.loom/evidence/**` allowed), docs-only rationale, PR/review/fix loop, merge eligibility, cleanup/unlock.
  2. `ReleaseManager` validates plan-artifact-bound version/type (`initial v0.1.0`, next minor, hotfix patch, major `v(X+1).0.0`) with signed version-validation evidence (including commit/base SHAs and timestamp); runs release prep PR (notes + CHANGELOG via shared renderer in descending semver newest-first order, with task-008 adding release-flow/integration changelog tests without duplicating task-001 unit tests or reimplementing the renderer, independent review, `format`/`lint`/`changelog`), then fresh candidate verification, then readiness, then developer acceptance, then release PR review/merge, then merged-tree verification, then annotated signed tag with standard-envelope `signerFingerprint`/`signature` payload under `loomcode/plugin-tag/v1`, local durable record at `~/.local/share/opencode/loomcode/tags/<project-id>/<version>.json`, follow-up-PR-only Git-tracked `SignedEnvelope` evidence at `.loom/evidence/tags/<version>.json` with payload `tagPayloadWithoutSignature`, and idempotent existing-tag reconciliation/blocker; any base advance/sync invalidates acceptance/review and requires new verification/acceptance; release-notes-only updates keep candidate verification/acceptance current while `CHANGELOG.md` changes invalidate them.
  3. Merged-tree verification algorithm signs and persists evidence at `.loom/evidence/verification/<reviewedSubjectTreeSha>-merged-<run>.json` under `loomcode/plugin-verification/v1` with payload including `baseCommitSha`, rejecting base mismatch against the reviewed PR/merge; merge commits require reviewed head ancestry and subject-tree equality; squash/rebase require subject-tree equivalence; unverifiable merges block readiness/tagging; tests cover signing/validation/base-mismatch/blocker.
  4. Full e2e workflow tests with real temporary Git and fake GitHub/agents cover requirements release acceptance criteria 1-9; negative tests cover stale review/verification/acceptance, evidence tamper, self-approval, TDD ordering, unverifiable merge, multi-task fresh verification, release-prep ordering, and base sync.
  5. Tests cover cache deletion/resume without duplicate PR/review/merge/tag; unit tests cover all rules/branches/error paths; TDD e2e + unit evidence recorded.

## US-09 — OpenCode V2 adapter, standalone smoke, and final documentation

- Task: `task-009` (branch `task/task-009-opencode-adapter`)
- Scenario: As a developer using OpenCode V2 (shared service or `opencode --standalone`), I can load LoomCode, discover its commands/tools/agents/skills, invoke workflows, and unload cleanly while smoke tests never touch my shared service state and agent/shell tooling cannot reach keys/trust.
- Acceptance:
  1. Plugin id `loomcode` registers all commands (`/loom-init`, `/loom-requirements`, `/loom-architecture`, `/loom-plan`, `/loom-task`, `/loom-review`, `/loom-release`, `/loom-sync`, `/loom-change`, `/loom-bug`, `/loom-status`, `/loom-resume`, `/loom-approve`, `/loom-accept`), namespaced tools, role agents, skills, hooks (`ctx.tool.hook("execute.before")`/`ctx.shell.hook("create.before")`), permissions, session runtime, storage cache, and integration adapter; cleanup disposes registrations/subscriptions/timers.
  2. Developer approve/accept commands require explicit confirmation, construct proofs, reject orchestrated/tool sessions, and use authoritative identity from local trust config; tool service enforces role/session/path checks; agent/shell/symlink-escape isolation tests prove keys/trust/credential stores are inaccessible and logs are redacted.
  3. `.loom/config.json` switches `smoke` to full `opencode --standalone` test with isolated temporary `HOME`/XDG/`OPENCODE_DB` and project-local config, verifying load/command/tool/agent/skill registration and cleanup without mutating developer shared state, plus GitHub/Git adapter contract tests.
  4. Final docs complete (README, LICENSE MIT, CHANGELOG, AGENTS.md, docs/{development,setup,workflow,troubleshooting}.md with required topics) and discoverability/no-duplication tests pass.
  5. Full local verification passes with >=90% line/branch coverage for core/app modules, all acceptance criteria evidence recorded, bootstrap TDD e2e + unit evidence recorded for task-009 itself, and automated signed plugin gates adopted for the v0.1.0 release flow after task-009 merges and standalone smoke passes.
