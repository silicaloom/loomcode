# LoomCode Architecture

- Document ID: `architecture`
- Revision: `1`
- Status: `pending-developer-approval`
- Target release: `v0.1.0`
- Requirements: `.loom/requirements/requirements.md` revision 5
- Vision source: [`docs/idea.md`](../../docs/idea.md)

This document defines the system boundaries, module responsibilities, interfaces, and major technical tradeoffs for LoomCode `v0.1.0`. Detailed design, release planning, and backlog are separate documents owned by the planning workflow.

## Architectural Goals and Constraints

1. **Deterministic workflow gates**: approvals, TDD ordering, verification currency, independent review, serial tasks, merge eligibility, acceptance, and release tags are enforced in code, not only in prompts.
2. **Git and GitHub as the durable source of truth**: workflow content lives under `.loom/`, evidence under `.loom/evidence/`, and runtime caches in OpenCode `ctx.storage` are always rebuildable.
3. **OpenCode V2 public interfaces only**: the plugin uses `@opencode/plugin` (`Plugin.define`, commands, tools, agents, skills, sessions, permissions, storage, integration) and keeps workflow logic independent of OpenCode.
4. **Fresh-context AI roles**: requirements, architecture, planning, change analysis, implementation, and review run in plugin-created sessions with role-specific agents and minimal context.
5. **Deep modules, low coupling**: small public interfaces hide substantial behavior (Git tree hashing, evidence signing/binding, GitHub reconciliation, session orchestration); avoid pass-through wrappers and speculative abstractions.
6. **No overengineering for `v0.1.0`**: one project per plugin instance, serial tasks, GitHub only, OpenCode V2 only; extension seams exist only where the requirements demand future hosts or testability.

## System Context

```text
Developer (OpenCode TUI)
        |
        v
OpenCode V2 Server
  - commands / tools / agents / skills
  - sessions (developer + plugin-created roles)
  - permissions / storage / integrations
        |
        v
LoomCode plugin (server part, TypeScript ESM)
  - OpenCode adapter (thin)
  - Application/use-case orchestration
  - Workflow core (pure rules, gates, evidence binding)
  - Ports + adapters:
      Git CLI adapter
      GitHub gateway (REST/token or gh CLI) + auth resolver
      Process runner (verification)
      Workspace/file store
      Key provider (developer key + plugin evidence key)
        |
        +--> local Git repo / worktrees / .loom artifacts & evidence
        +--> GitHub API / gh CLI (branches, PRs, reviews, checks, merges, tags)
```

External boundaries:

- **OpenCode V2** owns sessions, agents, skills, commands, tools, permissions, and storage. LoomCode never uses OpenCode private internals.
- **Local Git** owns branches, worktrees, commits, subject trees, release tags, and ancestry checks.
- **GitHub** owns PR state, reviews/comments, checks/statuses, mergeability, merged state/commit, and remote tags.
- **Filesystem** owns `.loom/` workflow content and evidence and worktree directories outside the project tree.
- **AI model providers** are only reached through OpenCode sessions; LoomCode does not call models directly.

## Layering and Module Boundaries

### 1. OpenCode adapter (`src/opencode/`)

Thin translation layer. Registers LoomCode with `Plugin.define({ id: "loomcode", setup(ctx) })` and translates OpenCode APIs into port calls. No workflow rules live here.

Responsibilities:

- **Registration**: register `/loom-*` commands, `loom_*` tools, role agents, and skills using `ctx.command.transform`, `ctx.tool.transform`, `ctx.agent.transform`, and `ctx.skill.transform`.
- **Command handlers**: parse developer commands, resolve location/project, invoke the `Loom` facade, and render clear status/errors.
- **Tool handlers**: expose agent-callable workflow tools that enforce role/session authorization and gate checks. Approval/acceptance recording is never a tool.
- **Session adapter**: implement `AgentRuntime` with `ctx.session.create` (with `agent`, `model`, `permissions`, `title`, metadata), `ctx.session.prompt`, `ctx.session.wait`, `ctx.session.context`, `ctx.session.interrupt`, and `ctx.agent`/`ctx.skill` access.
- **Integration adapter**: resolve active OpenCode GitHub integration credentials through `ctx.integration.connection.active/resolve`.
- **Storage adapter**: implement runtime cache/locks over `ctx.storage`.
- **Lifecycle**: start plugin setup, register transforms/hooks, attach event subscription only if needed for status notifications, and return cleanup that stops background work and releases resources.

Commands registered (developer-facing):

- `/loom-init`, `/loom-requirements`, `/loom-architecture`, `/loom-plan`, `/loom-task`, `/loom-review`, `/loom-release`, `/loom-change`, `/loom-bug`, `/loom-status`, `/loom-resume`
- `/loom-approve` and `/loom-accept`: developer-only interactive decisions. They require explicit developer confirmation, reject calls from plugin-created/orchestrated sessions, sign records with the developer key, and are never registered as tools.

Agent-callable tools registered under the `loom` namespace:

- `loom_status`: read reconciled workflow state and next allowed action.
- `loom_read_artifact`: read allowed `.loom/` artifacts.
- `loom_write_artifact`: write allowed workflow content paths with path validation and role/session checks.
- `loom_advance`: request a gate-checked transition; rejects skipped gates with a structured reason.
- `loom_tdd_phase`: run configured end-to-end/unit tests in the active task worktree at `red` or `green` phase and record signed evidence; the plugin runs the commands, not the agent.
- `loom_verify`: run the full configured verification suite for the active PR type and record signed evidence.
- `loom_submit_review`: only accepted from the tracked reviewer session; submits structured findings/verdict to the plugin.

Role agents and skills:

- Agents: `loom-requirements`, `loom-architecture`, `loom-planner`, `loom-change-analyst`, `loom-author`, `loom-reviewer`.
- Skills: `loom-grill-requirements` (context-first questioning, prerequisite ordering, recommendation per decision), `loom-architecture-principles` (layer/module boundaries, coupling/cohesion, deep modules, anti-overengineering checklist), `loom-tdd` (red/green discipline and evidence expectations), `loom-review-checklist` (correctness, tests, requirements traceability, security, maintainability).

### 2. Application services (`src/app/`)

Use-case orchestration with no OpenCode or GitHub SDK imports. Depends on ports and the workflow core.

- **`Loom` facade** (deep module): the single public interface used by the OpenCode adapter. Hides multi-step workflows behind intent-level methods:
  - `initialize(input)`
  - `startRequirements(input)`, `recordDeveloperApproval(input)`
  - `startArchitecture(input)`
  - `createPlan(input)`
  - `startTask(input)`, `recordTddPhase(input)`, `runVerification(input)`, `openTaskPullRequest(input)`, `reviewPullRequest(input)`, `mergePullRequest(input)`
  - `checkReleaseReadiness(input)`, `recordDeveloperAcceptance(input)`, `prepareRelease(input)`, `finishRelease(input)`
  - `submitChange(input)`, `submitBug(input)`
  - `status()`, `resume()`
- **`RoleOrchestrator`**: creates fresh sessions for roles, injects only minimal context (artifact revisions, diffs, docs, evidence summaries, instructions), tracks session IDs in evidence/cache, waits with timeout/interruption, captures structured results, and enforces reviewer least privilege (read-only permissions, no push/merge/approval, only `loom_submit_review` write path).
- **`TaskManager`**: enforces one active task per project across release branches, creates/removes worktrees under a worktree root outside the project tree, manages `task/<id>-<slug>` branches, target release branch selection, base-sync merge updates (no rebase for TDD branches), TDD sequencing, implementation notes, PR creation, review-fix loops, and auto-merge.
- **`ReleaseManager`**: checks release readiness, validates versions (including initial `v0.1.0`, next feature, hotfix, major), manages release notes, acceptance, release PR review/merge, merged-tree verification, annotated tag creation, and tag evidence.
- **`Verifier`**: executes configured checks in the correct worktree/commit, applies timeouts and bounded output capture, redacts secrets, writes signed verification evidence bound to subject tree/release candidate tree, and exposes current/stale status.
- **`Reconciler`**: reconstructs workflow state from Git, GitHub, and verified evidence; reconciles approvals, PR/review/check/merge/tag state; detects stale evidence; recovers stale locks and interrupted operations; ensures idempotent external actions.
- **`ChangeRouter`**: classifies change/bug analysis against approved requirements/architecture, routes to approval or task workflow, and enforces review rules for analysis-only PRs.

### 3. Workflow core (`src/core/`)

Pure, deterministic domain logic with no I/O. This is the main unit-test target and the host-independent seam.

- **`config`**: `.loom/config.json` schema, defaults, validation (repo, branches, developer identity, verification checks with `requiredFor`, coverage floors >= 90% line/branch, worktree/key references).
- **`artifacts`**: artifact IDs, revisions, path conventions, content SHA-256 hashing, `.loom/` path validation, evidence path detection, release notes path detection.
- **`binding`**: subject tree and release candidate tree definitions; evidence currency rules; approval content binding; historical merged-task and TDD red attestation exemptions; release candidate acceptance binding.
- **`gates`**: pure gate evaluators for requirements approval, architecture approval, planning review, task start/serial lock, PR creation, review verdict currency, merge eligibility, release readiness, acceptance, release PR, and sync PR.
- **`mergeMatrix`**: maps PR type to required developer decision, independent review, verification set, and merge rule; computes combined requirements for mixed PRs.
- **`tdd`**: validates e2e + unit red/green evidence presence, test-commit ancestry/ordering, merge-based base updates preserving ancestry, and documentation-only rationale.
- **`versions`**: semver `vMAJOR.MINOR.PATCH` validation, release type rules, initial `v0.1.0` bootstrap, branch naming (`release/vX.Y.Z`, `task/<id>-<slug>`, sync PR branch).
- **`evidence`**: evidence record schemas, canonical serialization, signature payloads, tamper detection rules, review verdict reconciliation matching rules.
- **`changes`**: change/bug impact classification and routing rules.

Deep-module rule: core exposes cohesive intent-level functions (for example `evaluateMergeEligibility(state, prType)`) rather than exposing internal helpers; adapters never reimplement core rules.

### 4. Ports (`src/ports/`)

Interfaces implemented by adapters and fakes:

- **`GitPort`**: branch/worktree operations, commit/file writes, log/ancestry/merge-base, subject tree hashing (exclude evidence paths and optional release notes), content hash, status, merge/tag creation, atomic worktree cleanup.
- **`GitHubGateway`**: authenticated identity/permission validation; repository/branch reads; PR create/read/update; PR reviews/comments read/post; commit status/check-run reads; required checks/branch rules; mergeability/merge; PR merge state/merged commit SHA; tags read/create. All methods return normalized domain errors without secrets.
- **`GitHubAuthResolver`**: deterministic credential precedence (`GITHUB_TOKEN` -> active OpenCode integration credential -> `gh` CLI), presence/validity/permission checks, fail-closed behavior for invalid configured credentials.
- **`AgentRuntime`**: run a role in a fresh session with permissions/agent/model/title, prompt, wait, read result, interrupt, track session ID; no approval/acceptance capability.
- **`ProcessRunner`**: execute verification commands as argv arrays (or trusted config commands) with cwd, timeout, abort signal, bounded output, env redaction; never interpolate untrusted data into shell strings.
- **`WorkspaceStore`**: read/write/delete `.loom/` files atomically, list evidence, path containment validation, and Git commit staging helpers.
- **`KeyProvider`**: verify developer public key; sign developer records only for developer-authorized interactive operations; sign/verify plugin evidence records; store keys outside repo and `ctx.storage`; fail closed with actionable errors. Test implementation uses generated key pairs.
- **`Clock`/`IdGenerator`**: deterministic time and IDs for tests.

### 5. Adapters (`src/adapters/`)

- **`GitCliAdapter`**: wraps `git` via `execFile` (no shell). Computes subject tree/release candidate tree using a temporary index (`GIT_INDEX_FILE`) populated from `git ls-tree`/`git update-index` and `git write-tree`, excluding `.loom/evidence/**` and optional release notes. Handles worktree creation under the configured external worktree root and ancestry/merge-base checks.
- **`GitHubRestGateway`** and **`GhCliGateway`**: REST via `fetch` for token/OpenCode integration credentials; `gh` CLI fallback. Both implement the same normalized gateway contract and are covered by shared contract tests plus fakes.
- **`OpenCodeAgentRuntime`**: wraps OpenCode sessions; enforces fresh session per review/role run, read-only permissions for reviewer, session tracking, and structured result capture. Reviewer writes only through `loom_submit_review`.
- **`ShellProcessRunner`**: `spawn`/`execFile` with argv arrays, timeout, output caps, secret redaction.
- **`FsWorkspaceStore`**: atomic temp-write + rename, safe path join, evidence directory handling.
- **`ProtectedKeyProvider`**: reads developer private key from OS keychain or protected file outside repo (configured local reference); reads plugin evidence key from OS keychain or protected file under `~/.config/opencode/loomcode/`; public keys configured in `.loom/config.json` or local config; never logs key material.
- **`OpenCodeStorageCache`**: locks, active session mappings, transient progress in `ctx.storage`; never the only copy of decisions/evidence.

## Durable Data Layout

```text
.loom/
  config.json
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
    acceptance/<version>.json
    tags/<version>.json
    sessions/<run>.json
```

Evidence JSON records are canonicalized and signed with the plugin evidence key (or developer key for approvals/acceptance), include bound subject tree/release candidate tree or artifact revision/hash, commit/base SHAs, session IDs, timestamps, and structured results. Git-tracked tag evidence may be added later only through a PR; the annotated tag payload is authoritative at release time.

Runtime cache in `ctx.storage`:

- `lock/task`: active task lock with run ID, task ID, PID/host, heartbeat, worktree path; stale-lock detection and recovery.
- `sessions/<run-id>`: mapping of orchestration run to session IDs/status for resume.
- `cache/state`: optional derived snapshot, always invalidated/reconciled on resume.

Worktrees live outside the project tree (default `~/.local/share/opencode/loomcode/worktrees/<project-id>/<task-id>`, configurable), so project status stays clean and branch/worktree cleanup is explicit.

## Key Data Flows

### Requirements and architecture approval

1. Command invokes role session (`loom-requirements` or `loom-architecture`), which drafts/updates the artifact with the skill guidance.
2. Plugin writes artifact revision to a `task/*` branch and opens a PR into `release/vX.Y.Z` (using GitHub gateway; base/head recorded).
3. Developer runs `/loom-approve`; adapter verifies interactive developer context, `KeyProvider` signs an approval record bound to artifact ID/revision/content SHA-256, evidence is committed as an evidence-only commit.
4. Gate checks approval currency and PR mergeability; plugin merges developer-gated PR when conditions hold (or reconciles a developer manual merge). Architecture gate additionally requires merged requirements approval; planning/task gates require merged architecture approval.

### Planning docs

Planning role creates design/release plan/backlog on a task branch; plugin opens PR; independent reviewer session runs with minimal context; verdict is signed, posted to GitHub, and reconciled; plugin auto-merges when subject tree is reviewed/verified and GitHub permits.

### Task execution and merge

1. `TaskManager` acquires serial lock (across all release branches), verifies target release branch and task PR predecessor merged, creates worktree/branch from target release branch.
2. Author session runs in worktree. For behavior changes, plugin executes e2e and unit tests at red phase (recorded signed red attestations with pre-implementation tree/commit) before implementation; then author implements; green phase runs tests and records current green evidence bound to subject tree; implementation notes are written.
3. Full verification runs; failures block PR creation with output summary.
4. Task PR opens `task/*` -> `release/vX.Y.Z`; fresh reviewer session reviews diff/docs/evidence with read-only permissions and submits structured verdict via `loom_submit_review`.
5. Any change outside `.loom/evidence/**` changes subject tree: invalidates review/verification and requires re-run/re-review. Base advance updates merge base into task branch (no rebase) to preserve TDD ancestry; green evidence and review refresh.
6. Plugin auto-merges only when review approved, verification current, base head matches recorded base, and GitHub mergeable; then records merged state/tree, cleans worktree, releases lock.

### Release

1. Release readiness requires all release tasks merged with valid merged-PR evidence and a fresh full verification run bound to the release candidate tree; unverifiable squash/rebase merge blocks readiness.
2. Developer runs `/loom-accept` (interactive, signed acceptance bound to candidate tree/version/scenarios). Release notes are drafted, release PR opens `release/vX.Y.Z` -> `main`, independent review runs, plugin merges when acceptance + review + verification + GitHub rules permit.
3. Plugin verifies merged state/tree per binding rules, creates annotated tag `vX.Y.Z` with evidence payload, records tag in durable evidence (Git-tracked tag record only via follow-up PR), and idempotently handles existing tags.

### Resume and reconciliation

`Reconciler` loads config, Git branches/worktrees/commits, GitHub PR/review/comment/check/merge/tag state, and signed evidence; verifies signatures and review reconciliation; drops stale evidence (except historical merged-task evidence and TDD red attestations); recovers stale locks; resumes or avoids completed external actions.

## Key Technical Tradeoffs

| Decision | Choice | Rationale / Alternatives rejected |
| --- | --- | --- |
| Plugin API | Promise `@opencode/plugin` `Plugin.define` | Simpler than Effect API for I/O-heavy Git/GitHub orchestration; both are public V2 APIs. Effect API would add complexity without v0.1.0 benefit. |
| State model | Git-derived state + signed evidence; `ctx.storage` cache only | Satisfies single source of truth and cache-deletion resume. Rejected mutable local DB as primary state. |
| Evidence binding | Subject tree hash excluding `.loom/evidence/**`; release candidate tree excludes release notes | Solves evidence self-invalidation while detecting any real code/doc change. Rejected raw commit SHA binding. |
| Signing | Ed25519 developer key + plugin evidence key outside repo; review verdicts reconciled with GitHub | Prevents evidence-only forgery and agent self-approval; rejected unsigned JSON. |
| GitHub access | Gateway port with REST token adapter + `gh` fallback and auth resolver | Supports token/integration/gh precedence and test fakes; rejected direct `gh` calls scattered in use cases. |
| Git worktrees | External worktree root; merge-based base updates for TDD branches | Keeps project clean, preserves red attestation ancestry; rejected rebase for TDD branches. |
| Reviewer isolation | Plugin-created fresh session + `loom-reviewer` agent + read-only permissions + submit tool | Deterministic, tracked, resumable; rejected parent-session subagent scheduling. |
| Testing/tooling | Node 26 built-in test runner + coverage thresholds, TypeScript, Prettier, ESLint | Zero heavy test framework dependency, native TS type stripping, coverage thresholds 90/90 supported locally; rejected Bun-only or external SaaS CI requirement. |
| Workflow core | Pure TypeScript modules with ports/adapters | High testability and future host seam; rejected embedding rules in command handlers. |

## Testing and Verification Architecture

Local verification commands declared in `.loom/config.json` (argv-based):

1. `format`: Prettier check.
2. `lint`: ESLint.
3. `typecheck`: `tsc --noEmit`.
4. `unit`: Node test runner over core/application modules with fake ports and generated key pairs.
5. `e2e`: Node test runner with real temporary Git repositories/worktrees, fake GitHub gateway, deterministic AI-session fixtures, and full workflow scenarios (requirements, architecture, planning, multi-task release, next release, major, hotfix, sync PR, changes/bugs, resume, tamper/authorization/TDD negative cases).
6. `coverage`: enforced 90% line and 90% branch coverage for core workflow modules; all business rules/gates/error paths covered, residual uncovered code justified.
7. `smoke`: OpenCode V2 plugin smoke test (load plugin in a temporary project/server, verify registration of commands/tools/agents/skills, unload cleanly) plus adapter contract tests.

Unit tests cover pure core and application services with in-memory fakes; e2e tests cover real Git behavior and integration across modules; fake GitHub gateway implements the full contract including reviews/comments/checks/merge state/credential validation.

## Security Model

- All secrets/tokens/keys stay outside `.loom/`, logs, PR bodies, and evidence payloads; output redaction is applied in process runner and gateway errors.
- Developer decisions require interactive developer commands, reject plugin-created/orchestrated sessions, and are signed; approval/acceptance are not agent tools.
- Reviewer sessions have read-only repository permissions and can only submit through `loom_submit_review`; PR content is treated as untrusted data.
- Git/process execution uses argv arrays and path containment checks; no shell interpolation of task titles, branch names, model output, or config paths.
- Plugin never force-merges or bypasses GitHub rules; merge and tag operations are idempotent and reconciled.

## Documentation Plan

- `README.md`: concise overview, install/usage, links to source-of-truth docs.
- `docs/development.md`: local setup, verification commands, testing strategy, contribution workflow.
- `AGENTS.md`: fresh-context entry point pointing to idea, requirements, architecture, design/backlog, and conventions.
- `.loom/` artifacts remain the workflow source of truth; docs avoid duplicating them.

## Out of Scope for v0.1.0

Team workflows, parallel tasks, Claude Code/Codex adapters, non-GitHub hosts, dedicated GUI/TUI beyond OpenCode commands/tools/prompts/status, and automatic bypass of GitHub protections.
