# LoomCode Architecture

- Document ID: `architecture`
- Revision: `7`
- Status: `pending-developer-approval`
- Target release: `v0.1.0`
- Requirements: `.loom/requirements/requirements.md` revision 5
- Vision source: [`docs/idea.md`](../../docs/idea.md)

This document defines the system boundaries, module responsibilities, interfaces, and major technical tradeoffs for LoomCode `v0.1.0`. Detailed design, release planning, and backlog are separate documents owned by the planning workflow.

## Architectural Goals and Constraints

1. **Deterministic workflow gates**: approvals, TDD ordering, verification currency, independent review, serial tasks, merge eligibility, acceptance, and release tags are enforced in code, not only in prompts.
2. **Git and GitHub as the durable source of truth**: workflow content lives under `.loom/`, evidence under `.loom/evidence/`, and runtime caches in OpenCode `ctx.storage` are always rebuildable. Trust anchors and keys live only in local, non-repository configuration/credential storage.
3. **OpenCode V2 public interfaces only**: the plugin uses `@opencode/plugin` (`Plugin.define`, commands, tools, agents, skills, sessions, permissions, hooks, storage, integration) and keeps workflow logic independent of OpenCode. The package declares compatibility with `@opencode/plugin` `>=2.6.4 <3` (pinned dev dependency `2.6.4`) and smoke-tests against the installed OpenCode V2 version. The plugin requires no background shared service: it works both when loaded by the default shared OpenCode service and when run with `opencode --standalone` (private server); smoke tests use `--standalone` so they do not depend on or mutate the developer's shared service state.
4. **Fresh-context AI roles**: requirements, architecture, planning, change analysis, implementation, and review run in plugin-created sessions with role-specific agents, isolated worktrees/locations, and minimal context.
5. **Deep modules, low coupling**: small public interfaces hide substantial behavior (Git tree hashing, evidence signing/binding, GitHub reconciliation, session orchestration); avoid pass-through wrappers and speculative abstractions.
6. **No overengineering for `v0.1.0`**: one project per plugin instance, serial tasks, GitHub only, OpenCode V2 only; extension seams exist only where requirements demand future hosts or testability.
7. **Observability and portability**: structured, redacted transition logs; status categories completed/pending/blocked/stale/failed; errors include exact artifact revision, commit SHA, and PR; Git/shell/keychain platform differences are isolated and tested on macOS and Linux.

## System Context

```text
Developer (OpenCode TUI)
        |
        v
OpenCode V2 Server
  - commands / tools / agents / skills
  - sessions (developer + plugin-created roles)
  - permissions / hooks / storage / integrations
        |
        v
LoomCode plugin (server part, TypeScript ESM)
  - OpenCode adapter (thin)
  - Application services (use cases, tool service, developer decision service)
  - Workflow core (pure rules, gates, evidence binding)
  - Ports + adapters:
      Git CLI adapter (local + remote fetch/push/refs)
      GitHub gateway (REST/token or gh CLI) + auth resolver
      Process runner (argv-only verification)
      Workspace/file store (worktrees + .loom)
      Key provider (local trust anchors; developer key + plugin evidence key)
        |
        +--> local Git repo / external worktrees / .loom artifacts & evidence
        +--> GitHub API / gh CLI (branches, PRs, reviews, checks, merges, tags)
        +--> local trust/key storage outside the repository
```

External boundaries:

- **OpenCode V2** owns sessions, agents, skills, commands, tools, permissions, and storage. LoomCode never uses OpenCode private internals.
- **Local Git** owns branches, worktrees, commits, subject trees, release tags, and ancestry checks.
- **GitHub** owns PR state, reviews/comments, checks/statuses, mergeability, merged state/commit, and remote tags.
- **Filesystem** owns `.loom/` workflow content/evidence, external worktrees, and local-only trust/key configuration.
- **AI model providers** are reached only through OpenCode sessions; LoomCode does not call models directly.

## Trust Anchors and Secret Isolation

Trust roots are never stored in `.loom/config.json` or any repository file. `.loom/config.json` is treated as untrusted until reviewed/merged and may contain only non-secret project settings: repository owner/name, base/release/task branch patterns, non-authoritative developer identity display label, verification argv commands with `requiredFor`, coverage floors, and declared red-failure parser settings for checks. It contains no key references, key labels, trust anchors, public keys, fingerprints, key paths, worktree root, or authority to alter trust/signature policy or local enforcement requirements. Any attempt to add trust/key/worktree-root/trust-policy fields through repository config is rejected. All key references, authoritative developer identity, and trust configuration are read exclusively from local-only config or OS credential storage.

- **Local trust config**: `~/.config/opencode/loomcode/trust.json` (or OS credential store) holds pinned developer/plugin public keys, fingerprints, key references, authoritative developer identity (bound to the pinned developer key fingerprint; used in signed approval/acceptance payloads), worktree root, and rotation/revocation state. It is loaded only by `KeyProvider`/`DeveloperDecisionService`; agent sessions and repository content cannot modify or override it. The repository config developer identity label is display-only for FR-1.1 and is never trusted as the approver identity.
- **Private key storage**: private keys (developer and plugin evidence) are never materialized in plaintext files readable by same-user subprocesses. Production stores them in the OS credential store/keychain with access control bound to the OpenCode plugin runtime, or in an in-process signing broker (`KeyProvider`) that loads keys only from OS credential storage/keychain into plugin-process memory and exposes only domain-separated sign/verify operations with no export. The plugin process does not expose key paths or key material to agent sessions, tools, logs, or child processes.
- **Plugin evidence key**: Ed25519 key generated on first plugin initialization, stored via the OS credential store/keychain or in-process signing broker, outside `ctx.storage` and the repository. Public key/fingerprint is pinned in local trust config. Missing/invalid/mismatched key blocks all evidence-signed gates with an actionable error.
- **Key lifecycle**: keys have IDs/fingerprints, creation/rotation/revocation records in local trust config, and retired public keys for verifying historical evidence. Revoking a key invalidates future signatures and marks evidence signed by it as requiring re-verification/re-approval per policy. Developer key backup/recovery is external; plugin evidence key backup is local, and regeneration invalidates old evidence (requiring re-verification) rather than silently trusting it.
- **Domain-separated signing payloads**: signatures use versioned domain prefixes so records cannot be replayed across purposes: `loomcode/developer-approval/v1`, `loomcode/developer-acceptance/v1`, `loomcode/plugin-review/v1`, `loomcode/plugin-verification/v1`, `loomcode/plugin-tdd-red/v1`, `loomcode/plugin-tdd-gate/v1`, `loomcode/plugin-version-validation/v1`, `loomcode/plugin-tag/v1`.
- **Agent session isolation**: plugin-created role sessions (requirements, architecture, planner, change analyst, author, reviewer) are created with OpenCode permission rules that deny shell/bash tool execution entirely, deny access to local trust/config paths, `ctx.storage` internals, and resources outside their assigned worktree, and restrict file read/edit/write tools to realpath-resolved (symlink-safe) paths inside their worktree. `ctx.tool.hook("execute.before")` rejects any tool call from plugin-created sessions referencing protected paths, credential variables, trust config, shell execution, or symlink escapes. Roles that need verification/TDD test runs request them through `loom_tdd_phase`/`loom_verify`, which execute in the plugin process via the sandboxed runner.
- **Verification subprocess sandbox**: verification/TDD commands run through `SandboxPort`/`SandboxedProcessRunner`: macOS uses `sandbox-exec` with a profile denying file reads of local trust/key/credential paths, denying `mach-lookup` of credential-store/keychain services (securityd/SecurityServer), denying execution of credential CLI tools (`security` and similar), and denying network access; Linux uses `bwrap`/mount-namespace isolation denying D-Bus/Secret Service sockets (`/run/user/*/bus`, `/run/dbus/system_bus_socket`), denying execution of credential CLI tools (`secret-tool`, `gpg`, `pass`, and similar), and denying network access. The runner uses an explicit environment allowlist with no `GITHUB_TOKEN`, integration credentials, model provider secrets, or key/trust paths. If the OS sandbox is unavailable or fails to initialize, the runner fails closed and blocks verification rather than running unsandboxed. Tests attempt direct filesystem, keychain IPC/CLI, and symlink-escape reads from verification subprocesses and agent sessions/shell/tools and prove failure or denial.
- **Reviewer least privilege**: reviewer sessions run in their own read-only worktree/checkout of the reviewed head (detached HEAD, no push access), have read-only repository permissions, no merge/approval capability, and can write only through `loom_submit_review`. PR content is untrusted data; prompt-injection attempts in diffs/comments do not override review instructions.

## Layering and Module Boundaries

### 1. OpenCode adapter (`src/opencode/`)

Thin translation layer. Registers LoomCode with `Plugin.define({ id: "loomcode", setup(ctx) })` and translates OpenCode APIs into port calls. No workflow rules live here.

Responsibilities:

- **Registration**: register `/loom-*` commands, `loom_*` tools, role agents, and skills via `ctx.command.transform`, `ctx.tool.transform`, `ctx.agent.transform`, and `ctx.skill.transform`. Transform callbacks are synchronous and replay-safe; registrations are disposed on plugin cleanup.
- **Command handlers**: parse developer commands, resolve location/project, invoke application services, and render clear status/errors. `/loom-init --check` (or `initialize({ validateOnly: true })`) inspects/validates config without mutating the repository (FR-1.4).
- **Tool handlers**: translate tool calls with caller context `{ sessionID, agent, toolCallID }` into `WorkflowToolService`; enforce role/session/path authorization. Approval/acceptance recording is never a tool.
- **Session adapter**: implement `AgentRuntime` with `ctx.session.create` including `agent`, `model`, `permissions`, `title`, metadata, and explicit `location: { directory: worktreePath }`; `ctx.session.prompt`, `ctx.session.wait` (experimental public API, wrapped with timeout/abort and `ctx.session.interrupt` cleanup; event-based idle subscription via `ctx.event.subscribe` as fallback), `ctx.session.context`, `ctx.session.interrupt`, and `ctx.agent`/`ctx.skill` access.
- **Integration adapter**: resolve active OpenCode GitHub integration credentials through `ctx.integration.connection.active/resolve`, handling all `Credential.Value` variants.
- **Storage adapter**: runtime cache/locks over `ctx.storage`, mirrored to durable lock state outside cache.
- **Lifecycle**: setup registers transforms/hooks, attaches any needed event subscription, and returns cleanup stopping background work and disposing resources.

Commands registered (developer-facing):

- `/loom-init`, `/loom-requirements`, `/loom-architecture`, `/loom-plan`, `/loom-task`, `/loom-review`, `/loom-release`, `/loom-sync`, `/loom-change`, `/loom-bug`, `/loom-status`, `/loom-resume`
- `/loom-approve` and `/loom-accept`: developer-only interactive decisions. They require explicit confirmation via OpenCode permission assertion or form, reject plugin-created/orchestrated/agent sessions, obtain a developer authorization proof, and sign records through `DeveloperDecisionService`; they are never registered as tools.

Agent-callable tools under the `loom` namespace (all implemented through `WorkflowToolService` with role/session/path checks):

- `loom_status`: read reconciled workflow state and next allowed action.
- `loom_read_artifact`: read allowed `.loom/` artifacts.
- `loom_write_artifact`: write allowed workflow content paths per role-to-path policy.
- `loom_advance`: request a gate-checked transition; rejects skipped gates with structured reason.
- `loom_tdd_phase`: request `red`/`green` phase test execution in the active task worktree; plugin executes configured tests, validates state machine/ordering, and records signed evidence.
- `loom_verify`: run full configured verification suite for active PR type and record signed evidence.
- `loom_submit_review`: accepted only from the tracked reviewer session; submits structured findings/verdict to `ReviewSubmissionService`.

Role agents and skills:

- Agents: `loom-requirements`, `loom-architecture`, `loom-planner`, `loom-change-analyst`, `loom-author`, `loom-reviewer`.
- Skills: `loom-grill-requirements` (context-first questioning, prerequisite ordering, recommendation per decision), `loom-architecture-principles` (layer/module boundaries, coupling/cohesion, deep modules, anti-overengineering checklist), `loom-tdd` (red/green discipline and evidence expectations), `loom-review-checklist` (correctness, tests, requirements traceability, security, maintainability).

### 2. Application services (`src/app/`)

Use-case orchestration with no OpenCode or GitHub SDK imports. Depends on ports and the workflow core.

- **`Loom` facade** (deep module): single public interface for developer-facing workflows:
  - `initialize(input, { validateOnly })`
  - `startRequirements(input)`, `startArchitecture(input)`, `createPlan(input)`
  - `startRelease(input)`, `syncReleaseBranch(input)`, `checkReleaseReadiness(input)`, `prepareRelease(input)`, `finishRelease(input)`
  - `startTask(input)`, `openTaskPullRequest(input)`, `reviewPullRequest(input)`, `mergePullRequest(input)`
  - `submitChange(input)`, `submitBug(input)`
  - `status()`, `resume()`
- **`DeveloperDecisionService`** (separate from `Loom`/tool API): the only path to developer approvals/acceptance. Methods `recordApproval(input, proof)` and `recordAcceptance(input, proof)` validate a `DeveloperAuthorizationProof` obtained only from the verified interactive command path: session ID not in orchestration-session registry, interactive developer session metadata/agent identity, no tool-call origin, fresh nonce/timestamp, and explicit confirmation result. It resolves the authoritative developer identity and key fingerprint from local trust config, binds them into the signed payload and evidence record, and rejects repository display-label identity. Only this service can call `DeveloperSigner`; signing is unreachable from tools, agents, or unverified callers.
- **`WorkflowToolService`**: typed application API backing all `loom_*` tools, with caller context and role-to-path policy:
  - requirements/architecture/planning/change roles write only their owned `.loom/` artifact paths on their staged task branch;
  - author writes code/tests in its worktree plus `.loom/tasks/<id>/implementation-notes.md`;
  - reviewer can only call `submitReview`; no artifact/code writes;
  - `tddPhase`/`verify` only valid for the active task author session/worktree; `advance` validates gates.
- **`ReviewSubmissionService`**: maps `sessionID` to the active `ReviewRun` (PR, round, base commit, reviewed subject tree), validates structured findings/verdict, signs evidence with plugin key, posts/reconciles deterministic GitHub review/comment marker + body digest, persists the record, and resolves the waiting `RoleOrchestrator` run. Only the tracked reviewer session is accepted; duplicate submissions per session/round are rejected/idempotent.
- **`RoleOrchestrator`**: creates fresh sessions per role in an explicit location/worktree, injects only minimal context (artifact revisions, diffs, docs, evidence summaries, instructions), tracks session IDs in evidence/cache, waits with timeout/interruption, captures structured results, and enforces reviewer least privilege.
- **`TaskManager`**: enforces one active task per project across release branches and sync work via atomic lock/durable active-task derivation; creates/removes worktrees outside the project tree; owns branch commits/pushes; manages target release branch selection, base-sync merge updates (no rebase for TDD branches), TDD state machine, implementation notes, PR creation, review-fix loops, and auto-merge.
- **`ReleaseManager`**: manages release branch creation (`release/v0.1.0`, next feature, hotfix, major), version validation evidence, readiness checks, release notes, acceptance, release PR review/merge, release branch base-sync PR flow, merged-tree verification, annotated tag creation, and tag evidence.
- **`Verifier`**: executes configured argv-only checks in the correct worktree/commit with sanitized environment, timeouts, bounded output, redaction; writes signed verification evidence bound to subject tree/release candidate tree; reports current/stale status.
- **`Reconciler`**: reconstructs state from Git, GitHub, and verified evidence; fetches remote refs before computing trees/gates; reconciles approvals, PR/review/check/merge/tag state; detects stale evidence; recovers stale locks/interrupted operations; ensures idempotent external actions.
- **`ChangeRouter`**: classifies change/bug analysis against approved requirements/architecture, routes to approval or task workflow, and enforces review rules for analysis-only PRs.
- **`WorkspaceManager`**: creates/cleans isolated worktrees for every PR-producing role (document artifacts and tasks), keeps canonical checkout clean, commits/pushes staged changes, and binds role sessions to worktree locations.

### 3. Workflow core (`src/core/`)

Pure, deterministic domain logic with no I/O. Main unit-test target and host-independent seam.

- **`config`**: `.loom/config.json` schema/defaults/validation (repo owner/name, branch patterns, non-authoritative developer identity display label, verification argv checks with `requiredFor`, declared red-failure parsers, coverage floors >= 90% line/branch); rejects any trust/key/worktree-root/trust-anchor/trust-policy fields. Worktree root, authoritative developer identity, and all key references come only from local trust config/plugin options.
- **`artifacts`**: artifact IDs, revisions, path conventions, content SHA-256 hashing, `.loom/` path validation, evidence path detection, release notes path detection.
- **`binding`**: subject tree/release candidate tree definitions; evidence currency rules; approval content binding; historical merged-task and TDD red attestation exemptions; release candidate acceptance binding.
- **`gates`**: pure gate evaluators for requirements/architecture approval, planning review, task start/serial lock, PR creation, review verdict currency, merge eligibility, release readiness, acceptance, release PR, and sync PR.
- **`mergeMatrix`**: maps PR type to required developer decision, independent review, verification set, and merge rule; computes combined requirements for mixed PRs.
- **`tdd`**: TDD state machine (`tests_required -> red_recorded -> implementation -> green_recorded -> verified -> pr_open`), e2e + unit red/green evidence validation, test-commit ancestry/ordering, merge-based base updates, docs-only rationale path.
- **`versions`**: semver `vMAJOR.MINOR.PATCH` validation, release type rules, initial `v0.1.0` bootstrap, next-feature/hotfix/major branch naming (`release/vX.Y.Z`, `task/<id>-<slug>`, `task/<id>-sync-main`).
- **`evidence`**: evidence record schemas, canonical serialization, domain-separated signature payloads, tamper detection rules, review verdict reconciliation matching rules, idempotency marker/body digest generation.
- **`changes`**: change/bug impact classification and routing rules.
- **`logging`**: structured redacted transition/event models and status categories.

Deep-module rule: core exposes cohesive intent-level functions (e.g. `evaluateMergeEligibility(state, prType)`) rather than exposing internals; adapters never reimplement core rules.

### 4. Ports (`src/ports/`)

Interfaces implemented by adapters and fakes:

- **`GitPort`**: local branch/worktree operations, commit/file writes, log/ancestry/merge-base, subject tree hashing (exclude evidence paths and optional release notes), content hash, status, merge/tag creation; remote `fetch(refspecs)`, non-force `push(ref, { force: false })`, remote-ref inspection (`lsRemote` branches/tags/PR refs), remote branch update helpers. Contract tests cover remote operations with fake Git repos/remotes.
- **`GitHubGateway`**: authenticated identity/permission validation; repository/branch reads; PR create/read/update; PR reviews/comments read/post; commit status/check-run reads; required checks/branch rules; mergeability/merge; PR merge state/merged commit SHA; tags read/create. Normalized errors never include secrets.
- **`GitHubAuthResolver`**: deterministic precedence (`GITHUB_TOKEN` -> active OpenCode integration credential -> `gh` CLI), presence/validity/permission checks, fail-closed for invalid configured credentials. `Credential.External` variants with no secret cannot authenticate REST and route to an appropriate authenticated CLI or fail closed.
- **`AgentRuntime`**: run a role in a fresh session with explicit `location.directory` (worktree), agent/model/permissions/title, prompt, wait/interrupt, read result, track session ID; no approval/acceptance capability.
- **`ProcessRunner`/`SandboxPort`**: execute verification commands as validated argv arrays only (no shell-string mode) inside an OS sandbox denying access to local trust/key/credential paths, credential-store/keychain IPC and credential CLI tools, and network, with cwd, timeout, abort signal, bounded output, sanitized environment allowlist, exit-code capture, and redaction; fail closed when sandbox unavailable; never interpolates untrusted data.
- **`GuardPort`**: OS advisory exclusive lock (`fcntl`/`flock`) on persistent guard file, crash-released by OS; used for all lock/fencing/local state mutations.
- **`WorkspaceStore`**: atomic read/write/delete of `.loom/` files, evidence listing, symlink/realpath-resolved path containment validation, Git staging helpers.
- **`KeyProvider`**: reads all key references/trust anchors exclusively from local-only trust config/OS credential store; verify developer/plugin public keys against pinned fingerprints; `DeveloperSigner` signs developer records only with `DeveloperAuthorizationProof`; sign/verify plugin evidence records via in-process broker with no key export; keys outside repo/`ctx.storage`/subprocess-readable files; fail closed. Test implementation uses generated key pairs.
- **`Clock`/`IdGenerator`**: deterministic time/IDs for tests.
- **`Logger`**: structured redacted logs with transition/status fields.

### 5. Adapters (`src/adapters/`)

- **`GitCliAdapter`**: wraps `git` via `execFile` (no shell). Computes subject tree/release candidate tree with a temporary index (`GIT_INDEX_FILE`) from `git ls-tree`/`git update-index` + `git write-tree`, excluding `.loom/evidence/**` and optional release notes. Handles external worktree root, ancestry/merge-base, fetch/push (non-force), remote refs, retry/reconcile partial push failures (success if remote already at expected SHA).
- **`GitHubRestGateway`** and **`GhCliGateway`**: REST via `fetch` for token/OpenCode integration credentials; `gh` CLI fallback. Identity/permission validation per source: `GITHUB_TOKEN` -> `GET /user` + repo permissions/required checks; OpenCode integration credential -> REST validation; `Credential.External` -> CLI identity validation or fail closed; `gh` -> `gh auth status` + `gh api user` + repo permissions. Shared contract tests plus fakes.
- **`OpenCodeAgentRuntime`**: wraps OpenCode sessions with explicit worktree `location`; enforces fresh session per role/review, read-only permissions for reviewer, session tracking, structured result capture; reviewer writes only via `loom_submit_review`.
- **`SandboxedProcessRunner`**: platform sandbox adapter (macOS `sandbox-exec`, Linux `bwrap`/namespaces) executing argv-only commands with timeout, output caps, sanitized env allowlist, secret redaction, and fail-closed behavior when sandboxing is unavailable.
- **`FsWorkspaceStore`**: atomic temp-write + rename, realpath containment checks, evidence directory handling.
- **`ProtectedKeyProvider`**: loads local trust config/public keys/fingerprints/worktree root only from local-only config or OS credential store; private keys loaded from OS keychain/credential store with runtime access control or in-process signing broker into plugin-process memory only, never written as same-user-readable plaintext files, never exported; never logs key material; fail closed on missing/invalid/mismatch.
- **`OpenCodeStorageCache`**: locks/session mappings/progress in `ctx.storage` mirrored with durable lock file; never the only copy of decisions/evidence/active-task state.

## Durable Data Layout

```text
.loom/
  config.json                         # non-secret project config only
  requirements/requirements.md
  architecture/architecture.md
  design/design.md
  releases/<version>/plan.md
  releases/<version>/backlog.md
  releases/<version>/release-notes.md
  tasks/<task-id>/task.md
  tasks/<task-id>/implementation-notes.md
  changes/<id>.md
  evidence/
    approvals/<artifact>-r<revision>.json
    reviews/<pr>-r<round>.json
    verification/<subject>-<run>.json
    tdd/<task>-<phase>-<kind>.json
    tdd/<task>-gate.json
    acceptance/<version>.json
    versions/<version>.json
    tags/<version>.json
    sessions/<run>.json
```

Evidence JSON records are canonicalized and signed with the plugin evidence key (or developer key for approvals/acceptance), include bound subject tree/release candidate tree or artifact revision/hash, commit/base SHAs, session IDs, timestamps, and structured results. Git-tracked tag evidence may be added later only through a PR; annotated tag payload is authoritative at release time.

Runtime cache in `ctx.storage`:

- `sessions/<run-id>`: orchestration run to session IDs/status for resume.
- `cache/state`: optional derived snapshot, always invalidated/reconciled on resume.

Durable task lock lives outside `ctx.storage` and outside the repository at `~/.local/share/opencode/loomcode/locks/<project-id>.lock` (mirrored in cache): JSON with owner run ID, task ID, PID/host, heartbeat, monotonic fencing token. All lock coordination uses `GuardPort`, an OS advisory lock (`fcntl`/`flock`) on a persistent `<project-id>.guard` file; the OS releases the guard automatically on process exit or crash, so a crashed holder cannot leave the guard stuck. Acquire, renew, release, stale takeover, fencing-counter updates, and local state/evidence mutations all run while holding the guard. Stale takeover under guard: re-read lock, validate heartbeat expiry and verified owner inactivity, increment the fencing counter atomically via temp+fsync+rename, write the new lock via temp+fsync+rename, then release guard; only one recoverer can win. Release under guard verifies the fencing token matches and removes/replaces the lock atomically, preventing check-then-unlink races with a takeover. Before acquiring, `TaskManager` derives durable active task state from `.loom/` task evidence, branches/worktrees, and open/merged PRs; if an active task exists, it refuses a second task and resumes/reconciles the existing run. Every state-mutating or external action (commits, pushes, PR create/merge/review posts, evidence writes, verification start/complete, worktree cleanup, tag creation) validates the held fencing token under the guard immediately before acting, records the token, and holds the guard through short local/GitHub mutation calls (or revalidates and reconciles remote state before completing longer operations, discarding results if the token changed); mismatch fails closed. Concurrent starts, concurrent stale takeover with single winner, crash while holding guard, renewal/release racing takeover, stale owner delayed between validation and mutation, stale-owner mutation rejection, plugin reload, and cache deletion during an active task are tested.

Worktrees live outside the project tree (default `~/.local/share/opencode/loomcode/worktrees/<project-id>/<task-id>`, configurable in local trust config), with validated task IDs/slugs (`[a-z0-9][a-z0-9-]*`) and realpath containment checks. Every PR-producing role runs in its own worktree/branch; the reviewer runs in its own read-only detached-HEAD worktree/checkout of the reviewed head; canonical checkout stays clean.

## Key Data Flows

### Requirements and architecture approval

1. Command invokes role session (`loom-requirements` or `loom-architecture`) in an isolated worktree/branch created by `WorkspaceManager`; role drafts/updates the artifact with skill guidance via `loom_write_artifact`.
2. Plugin commits/pushes artifact revision to `task/*` branch and opens PR into `release/vX.Y.Z` via GitHub gateway (base/head recorded).
3. Developer runs `/loom-approve`; adapter obtains explicit interactive confirmation, constructs `DeveloperAuthorizationProof`, and calls `DeveloperDecisionService.recordApproval`. `DeveloperSigner` signs approval bound to artifact ID/revision/content SHA-256; evidence-only commit is pushed.
4. Gate checks approval currency, configured approval-PR verification checks (refreshed after any base advance), and PR mergeability; plugin merges developer-gated PR when conditions hold (or reconciles a developer manual merge). Architecture gate additionally requires merged requirements approval; planning/task gates require merged architecture approval. Worktree is cleaned after merge.

### Planning docs and change/bug analysis

Planning/change role creates design/release plan/backlog or analysis in isolated worktree/branch; plugin opens PR; independent reviewer session runs with minimal context; verdict signed, posted to GitHub, reconciled; plugin auto-merges when subject tree is reviewed/verified and GitHub permits. Analysis-only PRs always require independent review.

### Task execution and merge

1. `TaskManager` acquires atomic task lock after deriving no active task across release branches/sync work; verifies target release branch and previous task PR merged; creates worktree/branch from target release branch.
2. **TDD state machine**:
   - `tests_required`: author session (in task worktree) writes both end-to-end and unit tests and requests `loom_tdd_phase("red")`; plugin commits test files (test commit) and records test paths.
   - `red_recorded`: plugin requires a clean worktree at the test commit (rejects dirty/uncommitted implementation changes), then executes both configured e2e and unit test commands in the sandbox at that commit. Red requires genuine expected test failures: each check declares a red-failure parser in `.loom/config.json` (supported built-in TAP/JSON/pattern parsers validated by config schema; missing/invalid parser blocks red); plugin requires non-zero exit plus parsed failing-test count > 0, and rejects infrastructure/config/command-not-found/syntax/compile errors as red evidence; passing-at-red is rejected. Signed red attestations (domain `plugin-tdd-red/v1`) bind test commit SHA, pre-implementation subject tree, test paths, commands, failing output, session/run IDs.
   - `implementation`: author implements changes and commits via plugin at phase boundary; commits descend from test commit.
   - `green_recorded`: plugin runs both e2e and unit suites; requires passing exit; records current green evidence bound to current subject tree.
   - `verified`: plugin runs full configured verification suite; writes signed final TDD gate record referencing preserved red attestation IDs/hashes and current green evidence. Passing-only, out-of-order, or missing-kind evidence fails the gate. Docs-only tasks may skip TDD only with a recorded rationale in task artifact and reviewer validation.
   - Base-advance updates merge the updated base branch into the task branch (no rebase) so test-commit ancestry and red attestations remain valid; green evidence, full verification, and independent review refresh because subject tree changed.
3. Task PR opens `task/*` -> `release/vX.Y.Z`; fresh reviewer session reviews diff/docs/evidence with read-only permissions and submits structured verdict via `loom_submit_review` -> `ReviewSubmissionService`.
4. Any change outside `.loom/evidence/**` changes subject tree: invalidates review/verification; requires re-run/re-review.
5. Plugin auto-merges only when review approved, verification current, base head matches recorded base, and GitHub mergeable; records merged state/tree per binding rules, cleans worktree, releases lock.

### Release lifecycle and base sync

- `ReleaseManager.startRelease({ version, type })` validates the release plan artifact's declared release type/version (binding validation to the plan artifact, not only command input): initial release must be `v0.1.0`; next feature `release/vX.(Y+1).0`; hotfix `release/vX.Y.(Z+1)`; major `release/v(X+1).0.0`; validates increment against latest tag and writes signed version-validation evidence `.loom/evidence/versions/<version>.json` referencing the plan revision/content hash. Creates release branch from updated `main` (or records existing branch).
- Release readiness requires all release tasks merged with valid merged-PR evidence (unverifiable squash/rebase merge blocks readiness), release notes drafted, and `CHANGELOG.md` generated/consistent with `.loom/releases/*/release-notes.md`. Release preparation commits release notes and `CHANGELOG.md` through a release-prep docs PR (`task/<id>-release-prep` -> `release/vX.Y.Z`) requiring independent review and docs/changelog checks, before acceptance. Because `CHANGELOG.md` is part of the release candidate tree, it must be merged before fresh release verification and developer acceptance; adding or changing `CHANGELOG.md` after acceptance changes the candidate tree and requires new verification and acceptance.
- After release prep merges, a fresh full configured release verification run executes bound to the updated release candidate tree. Developer runs `/loom-accept` (interactive, signed acceptance bound to that candidate tree/version/scenarios). Release PR opens `release/vX.Y.Z` -> `main`; release notes remain excluded from the candidate tree so release-notes-only updates after acceptance keep acceptance current, while any other change (including `CHANGELOG.md`) invalidates acceptance. Independent review runs on the release PR; plugin merges when acceptance + review + verification + GitHub rules permit, verifies merged state/tree, creates annotated tag `vX.Y.Z` with evidence payload, records tag in durable evidence (Git-tracked tag record only via follow-up PR), idempotently handles existing tags.
- **Release branch base sync**: whenever `main` advances such that an active release branch must incorporate `main` (any release, including hotfix/major while a next-release branch exists), `ReleaseManager` detects divergence during status/resume and also at release readiness, acceptance, release PR creation, and merge gates (so direct `/loom-release` cannot bypass sync), requiring `syncReleaseBranch`: acquires the same task lock (sync is task-like for serialization), creates `task/<id>-sync-main` from release branch, merges `main` into a worktree (author role resolves conflicts if needed), runs full verification, opens sync PR `task/<id>-sync-main` -> `release/vX.Y.Z` with independent review, auto-merges when ready. The sync changes candidate tree, invalidating acceptance; next release PR requires new developer acceptance and a separate new independent review of the release PR. Already-merged task PRs are not re-reviewed.

### Resume and reconciliation

`Reconciler` loads local trust/config, fetches remote branches/tags/PR heads via `GitPort`, reads GitHub PR/review/comment/check/merge/tag state, and verifies signed evidence. It drops stale evidence (except historical merged-task evidence and TDD red attestations validated by ancestry), verifies review verdicts against GitHub markers/records, recovers stale locks via fencing, resumes or avoids completed external actions (deterministic GitHub markers/body digests; tag idempotency), and reports resumed/reconciled/blocked items.

## Key Technical Tradeoffs

| Decision | Choice | Rationale / Alternatives rejected |
| --- | --- | --- |
| Plugin API | Promise `@opencode/plugin` `Plugin.define` | Simpler than Effect API for I/O-heavy Git/GitHub orchestration; both are public V2 APIs. Effect API adds complexity without v0.1.0 benefit. |
| State model | Git-derived state + signed evidence; `ctx.storage` cache only; durable external lock | Satisfies single source of truth and cache-deletion resume. Rejected mutable local DB as primary state. |
| Trust anchors | Local-only trust config/OS credential store; pinned fingerprints; domain-separated signatures | Prevents repository-config key substitution and evidence forgery. Rejected public keys/key refs in `.loom/config.json`. |
| Evidence binding | Subject tree excluding `.loom/evidence/**`; release candidate tree excludes release notes | Solves evidence self-invalidation while detecting any real code/doc change. Rejected raw commit SHA binding. |
| Agent isolation | Plugin-created sessions bound to worktrees with permissions/hooks; sanitized subprocess env | Keeps canonical checkout clean and limits secret exposure. Rejected running roles in canonical checkout or inheriting env. |
| GitHub access | Gateway port with REST token adapter + `gh` fallback + auth resolver | Supports token/integration/gh precedence and test fakes; rejected scattered `gh` calls. |
| Git worktrees | External worktree root; merge-based base updates for TDD branches | Preserves red attestation ancestry; rejected rebase for TDD branches. |
| Reviewer isolation | Plugin-created fresh session + `loom-reviewer` agent + read-only permissions + submit service | Deterministic, tracked, resumable; rejected parent-session subagent scheduling. |
| Testing/tooling | Node 26 built-in test runner + coverage thresholds, TypeScript, Prettier, ESLint | Zero heavy test framework dependency, native TS type stripping, local coverage thresholds 90/90; rejected Bun-only or external CI requirement. |
| Workflow core | Pure TypeScript modules with ports/adapters | High testability and future host seam; rejected embedding rules in command handlers. |

## Traceability for Cross-Cutting Requirements

- **FR-1.4**: `/loom-init --check` / `initialize({ validateOnly: true })` validates config without writes.
- **NFR-1**: package declares `@opencode/plugin` compatibility range, pins dev version `2.6.4`, and smoke-tests against installed OpenCode V2 version.
- **NFR-6/7**: structured redacted transition logs; status categories completed/pending/blocked/stale/failed; errors include exact artifact revision, commit SHA, and PR; approval prompts show revision/consequences.
- **NFR-9**: platform-specific Git/shell/keychain/key-storage/sandbox behavior isolated behind adapters and tested on macOS and Linux; task IDs/slugs/branch names validated; realpath containment for workspace paths.
- **FR-4.4**: architecture role and architecture reviewer both use the `loom-architecture-principles` skill checklist (layer/module boundaries, coupling/cohesion, deep modules, anti-overengineering) to guide and evaluate designs.
- **FR-8.6**: release plan artifact declares release type/version; `ReleaseManager` validates the plan artifact revision/content hash and writes version-validation evidence bound to it.
- **FR-3.6 / FR-8.2 developer identity binding**: authoritative developer identity and key fingerprint come only from local trust config, bound into signed approval/acceptance payloads; repository config developer label is display-only (FR-1.1). Covered by `e2e/developer-authorization.test.ts` and `unit/developer-decision.test.ts`.
- **Idempotency**: GitHub review/comment writes use deterministic markers (`<!-- loomcode:review:<pr>:<round>:<subjectTree> -->`) and body digests; reconciliation matches marker + commit SHA + body digest before writing. Tag annotation payload schema: `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature }`. Evidence-only pushes are non-force and mergeability is rechecked afterward.

### Release v0.1.0 Acceptance Criteria Test Traceability

| Requirements acceptance criterion | Primary test suites |
| --- | --- |
| 1. Full workflow e2e, next/major/hotfix, version validation, initial `v0.1.0` bootstrap, sync PR handoff | `e2e/workflow-release.test.ts`, `e2e/release-lifecycle.test.ts`, `unit/versions.test.ts` |
| 2. Negative gates (approval, serial task, verification, stale review/acceptance) | `e2e/gates-negative.test.ts`, `unit/gates.test.ts` |
| 3. Evidence binding (evidence-only, artifact/base-advance/non-artifact, release notes, multi-task fresh release verification, squash/rebase) | `e2e/evidence-binding.test.ts`, `unit/binding.test.ts` |
| 4. Evidence tamper, plugin key persistence/fail-closed, GitHub review reconciliation | `e2e/evidence-tamper.test.ts`, `unit/evidence.test.ts`, `unit/key-provider.test.ts`, `e2e/key-isolation.test.ts`, `e2e/resume.test.ts` |
| 5. Developer authorization, key isolation/actionability, no key leaks, authoritative developer identity binding | `e2e/developer-authorization.test.ts`, `unit/developer-decision.test.ts`, `e2e/key-isolation.test.ts`, `unit/key-provider.test.ts` |
| 6. TDD red/green both kinds, ancestry, base-advance merge update, passing-only/out-of-order rejection | `e2e/tdd.test.ts`, `unit/tdd.test.ts` |
| 7. Resume/cache deletion, stale rejection, no duplicate PR/review/merge/tag | `e2e/resume.test.ts`, `e2e/lock.test.ts` |
| 8. Reviewer fresh/minimal/read-only context, blocking findings loop, analysis-only PR review | `e2e/review.test.ts`, `e2e/changes.test.ts`, `unit/merge-matrix.test.ts` |
| 9. GitHub auth precedence, identity/permission validation, invalid/External fail-closed, secret redaction, merge/check reconciliation | `e2e/github-gateway.test.ts`, `unit/github-auth.test.ts` |
| 10. OpenCode V2 plugin load/register/unload smoke (including `opencode --standalone`) | `smoke/opencode-plugin.test.ts` |
| 11. Local verification format/lint/typecheck/unit/e2e/coverage 90-90/smoke/changelog | `.loom/config.json` checks; `unit/coverage-policy.test.ts` validates config thresholds; `unit/changelog.test.ts` validates generation/consistency |
| 12. Fresh-context documentation discoverability (README, LICENSE MIT, CHANGELOG, AGENTS.md, docs links to `.loom/`, no duplicated workflow source content except derived CHANGELOG) | `e2e/docs-discoverability.test.ts` checking root standard files, `AGENTS.md` links/topics, docs links to `.loom/`, and no-duplication assertions |

## Testing and Verification Architecture

Local verification commands declared in `.loom/config.json` as argv arrays (no shell-string mode; schema validated; branch config treated as untrusted until reviewed/merged):

1. `format`: Prettier check.
2. `lint`: ESLint.
3. `typecheck`: `tsc --noEmit`.
4. `unit`: Node test runner over core/application modules with fake ports, generated key pairs, and deterministic clocks/IDs.
5. `e2e`: Node test runner with real temporary Git repositories/worktrees and remotes, fake GitHub gateway, deterministic AI-session fixtures; scenarios cover requirements, architecture, planning, multi-task release, next-feature/major/hotfix releases, version validation, release sync PR handoff, changes/bugs, resume/cache deletion, tamper/authorization/TDD negatives, worktree/location binding, concurrent lock/crash recovery, and key isolation.
6. `coverage`: enforced >=90% line and >=90% branch coverage for core workflow modules; all business rules/gates/state transitions/error paths covered; residual uncovered defensive/unreachable/platform code justified in review.
7. `smoke`: OpenCode V2 plugin smoke test using `opencode --standalone` in a temporary project with isolated temporary `HOME`/XDG directories and `OPENCODE_DB` (no dependency on or mutation of the developer's shared service/config/database; verify command/tool/agent/skill registration and cleanup) plus GitHub/Git adapter contract tests.
8. `changelog`: deterministic check that `CHANGELOG.md` matches the generated aggregation of `.loom/releases/*/release-notes.md` (required for release-prep/release PRs).

Unit tests cover pure core and application services with in-memory fakes; e2e tests cover real Git behavior and cross-module integration; fake GitHub gateway implements full contract including reviews/comments/checks/merge state/credential validation. Timeout/output-cap/exit-code/redaction semantics of `ProcessRunner` are unit-tested. Key isolation tests prove agent sessions, tools, shell, verification subprocesses, keychain/credential-store IPC/CLI, and symlink-escape attempts cannot read/leak keys or forge records, and config/key substitution is rejected. Lock tests cover crash while holding guard, renewal/release racing takeover, concurrent stale takeover with one winner, and stale-owner delayed mutations.

## Security Model

- All secrets/tokens/keys/trust anchors stay outside `.loom/`, project files, logs, PR bodies, and evidence payloads; redaction is applied in process runner, gateway errors, and logs.
- Developer decisions require interactive developer commands, reject plugin-created/orchestrated/agent sessions, use explicit confirmation, and are signed through `DeveloperDecisionService`/`DeveloperSigner`; approval/acceptance are not agent tools.
- Reviewer sessions have read-only repository permissions and can only submit through `loom_submit_review`; PR content is untrusted.
- Git/process execution uses argv arrays and path containment checks (realpath); no shell interpolation of task titles, branch names, model output, or config paths. Verification subprocesses use sanitized environment allowlists.
- Plugin never force-merges or bypasses GitHub rules; merge/tag operations are idempotent and reconciled.

## Documentation Plan

Documentation is split by audience, with one source of truth per fact:

- **AI/workflow source of truth (`.loom/`)**: requirements, architecture, design, release plans/backlog/release notes, tasks, changes, and evidence live under `.loom/` per FR-2. The LoomCode architecture document remains `.loom/architecture/architecture.md`; `docs/` links to it rather than duplicating it.
- **Vision source**: `docs/idea.md` is the human-facing product vision/idea document (not a `.loom/` workflow artifact); `AGENTS.md` and `docs/` link to it.
- **Human-facing docs (`docs/`)**: `docs/development.md` (local setup, verification commands, testing strategy, contribution workflow), `docs/setup.md` (local-only key/trust setup, provisioning/rotation/backup, OpenCode integration/GitHub auth precedence, worktree root), `docs/workflow.md` (command/artifact map and status/resume behavior, linking to `.loom/`), `docs/troubleshooting.md` (resume, stale locks, failed verification/review/merge recovery). They link to `.loom/` artifacts without restating their content.
- **Root standard files**:
  - `README.md`: concise overview, install/usage, links to `docs/` and `.loom/` source-of-truth artifacts.
  - `LICENSE`: MIT license.
  - `CHANGELOG.md`: human-facing release rollup deterministically generated from released `.loom/releases/<version>/release-notes.md` entries in semver order by a project script (`scripts/changelog.mjs`), with a consistency check used by verification; per-release release notes remain the source of truth and the changelog is never hand-edited independently.
  - `AGENTS.md`: fresh-context entry point pointing to `docs/idea.md`, `.loom/config.json`, `.loom/requirements/`, `.loom/architecture/`, design/backlog, `docs/development.md`, `docs/setup.md`, `docs/workflow.md`, `docs/troubleshooting.md`, verification commands, and conventions.
- Documentation discoverability is tested by `e2e/docs-discoverability.test.ts`: required root files exist, `AGENTS.md` links resolve and cover config/workflow/troubleshooting/verification topics, `docs/` links to `.loom/` resolve, and no workflow source-of-truth content is duplicated (except the intentional derived `CHANGELOG.md` aggregation).

## Out of Scope for v0.1.0

Team workflows, parallel tasks, Claude Code/Codex adapters, non-GitHub hosts, dedicated GUI/TUI beyond OpenCode commands/tools/prompts/status, and automatic bypass of GitHub protections.
