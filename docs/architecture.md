# LoomCode v0.1.0 Thin Architecture

This document fixes only hard-to-reverse global constraints: the runtime and
stack, the layered design and module skeleton (module names and boundaries),
the boundary between agent-tool-independent code and the Claude Code adapter,
state and packaging. Module internals are designed just in time in
`docs/design/<module>.md`.

## 1. Runtime and stack (LoomCode's own code)

- **Runtime:** Node.js >= 24, running TypeScript directly with native type
  stripping. No build step, no emitted `dist/`; the shipped source *is* the
  runtime code.
- **Constraints:** TypeScript limited to erasable syntax
  (`erasableSyntaxOnly`): no enums, namespaces, parameter properties or
  decorators. Relative imports use explicit `.ts` extensions.
- **Dependencies:** zero runtime dependencies by default. Development
  dependencies only: `typescript`, `@types/node`, `eslint`, `prettier` and
  their config plugins.
  - *Why zero runtime dependencies:* the plugin ships as source that must run
    as installed (marketplace install or `--plugin-dir`) with no build or
    install step, keeping CLI verification commands and hooks reliable out of
    the box. It also keeps the supply chain to this repository and keeps the
    audited surface small for a plugin that enforces secret scanning and
    approval gates.
  - *What it costs:* small utilities Node does not provide are written in
    `src/core` — secret-scan patterns, `vX.Y.Z` semver comparison, small
    template substitution — keeping the core concise and self-contained.
  - *When the default may be broken:* a need that Node built-ins do not cover
    and that cannot be met with a few hundred lines of owned, tested code
    (for example YAML parsing). Introducing a runtime
    dependency is then an architecture-level decision: record the reason,
    the alternative rejected, how it ships with the plugin, and how it keeps
    hooks able to start; add it to this document before the story that needs
    it.
  - *Allowed without the above:* Node built-ins (`node:crypto`, `node:util`,
    `node:child_process`, `node:fs`, `node:path`, `node:test`, `node:assert`);
    invoking `git` and `gh` CLIs; dev-only dependencies.
- **Tests, lint, format, typecheck (LoomCode's own code, not the target
  project's):** `node:test` + `node:assert/strict`, run against `.ts` files
  directly; ESLint for lint; Prettier for format; `tsc --noEmit` for
  typecheck. Coverage via `node --test --experimental-test-coverage`. These
  are development tools only and never ship in the plugin.
- **Toolchain entry points:** `npm run typecheck`, `lint`, `format`, `test`,
  `coverage`, `verify` (all of the above).
- **Target projects are language-agnostic:** nothing in `src/` assumes the
  target project uses Node.js or TypeScript. Target-project checks are opaque
  named shell commands (R2.2); the plugin only runs them and records exit
  codes and output digests. For a repository that already contains code or a
  toolchain, `/loomcode:init` discovers project checks through agent inspection
  and developer confirmation and records them via the CLI `--check` flags. For
  an empty/greenfield repository, `/loomcode:init` records the layout with
  `checks: []` and never fabricates non-working commands; the first Walking
  Skeleton story scaffolds the minimal toolchain with developer confirmation
  and records the confirmed checks through the same CLI `--check` flags before
  its red-test step. Checks are recorded as uniquely named kind-tagged shell
  commands, requiring at least one `test` check whenever checks are recorded or
  populated. There is no hardcoded language recipe table or toolchain
  dependency in `src/`.

## 2. Layered design and module skeleton

LoomCode keeps agent-tool-independent code separate from Claude Code specifics
at one boundary: the entrypoints and host-boundary helpers. Dependencies point
inward only. The inner layers do not mention Claude Code runtime mechanics
(hook event names, hook JSON payload schemas, or `.claude/settings.json`
scaffolding/merging); recognized repository path constants (such as
`.claude/CLAUDE.md` and `.claude/settings*.json`) may still be referenced by
path guards and allowlists.

```
Claude Code hooks (v0.1.0)        CLI (agent-invoked commands)
  src/hooks/claude-code/            src/cli.ts
      |         \                   /         |
      |          +------> App <----+          |
      |                  /   \                |
      |                 v     v               |
      |              Ports   Core             |
      |                 ^     ^               |
      |                  \   /                |
      +----------------> Adapters <-----------+
              (git, gh, fs, clock, process)
```

### 2.1 Layers

| Layer | Path | Responsibility | May depend on |
| --- | --- | --- | --- |
| Core | `src/core/` | Pure domain rules: hashes, config model, gate decisions, state derivation, evidence schemas, secret-scan matching, SHA matching. No I/O, no `node:fs`/`node:child_process`/`process` reads (pure non-I/O built-ins such as `node:crypto` are allowed). | core only |
| Ports | `src/ports/` | Narrow interfaces for the external effects app use cases call: Git, GitHub, filesystem, clock, process. | core types only |
| Adapters | `src/adapters/` | Concrete implementations of the ports: `git-cli`, `gh-cli`, `fs-node`, `process-node`, `clock-system`. | ports, core |
| App | `src/app/` | Use cases orchestrating ports and core: init, approve, story lifecycle, verify, push, pr, review, merge, release, and recording review verdicts from hooks. Inputs and outputs are plain data, never Claude Code hook JSON or event names. | app, ports, core |
| Hosts | `src/hosts/claude-code/` | Claude Code host-boundary support modules (such as idempotent `.claude/settings.json` scaffolding and merging). Importable only by Entrypoints, never by `core`, `ports`, `adapters`, or `app`. | ports, core (and Node built-ins) |
| Entrypoints | `src/cli.ts`, `src/hooks/claude-code/` | `src/cli.ts` is the single CLI for agent-invoked commands. `src/hooks/claude-code/` holds the Claude Code hook handlers: parse Claude's stdin, call app, format Claude's hook output and exit codes. | app, adapters, hosts, ports, core |

Rules:

- `src/core/` imports nothing outside `src/core/` and uses no Node I/O (pure
  non-I/O Node built-ins such as `node:crypto` for SHA-256 are allowed;
  `node:fs`, `node:child_process`, and `process` reads are forbidden).
- `src/ports/` imports only types from `src/core/`.
- Nothing imports `src/adapters/`, `src/app/` or entrypoints from core/ports.
- Only `src/cli.ts` and `src/hooks/claude-code/` touch process stdio, argv, env
  and exit codes; app use cases are testable with in-memory fakes.
- Claude Code runtime mechanics (`PreToolUse`, `SubagentStop`, hook payload
  schemas, `.claude/settings.json` scaffolding and merging,
  `${CLAUDE_PLUGIN_ROOT}`) live only in `src/hooks/claude-code/`,
  `src/hosts/claude-code/` (importable only by entrypoints, never by
  `src/core/`, `src/ports/`, `src/adapters/`, or `src/app/`), `src/cli.ts`,
  `hooks/hooks.json`, `.claude-plugin/`, `.claude/CLAUDE.md`, `commands/`,
  `skills/` and `agents/`.
- The dependency rule is mechanically enforced by a test that scans imports.

### 2.2 Module skeleton (naming and boundaries only)

Only the cross-cutting module seams are fixed here, because many stories
depend on them: the core/ports/app split and the breadth-level module names.
Inside each module, decomposition is designed just in time per story in
`docs/design/<module>.md`. File layout, function names and any module not
listed are chosen by the story that first needs them.

| Module | Layer | Responsibility |
| --- | --- | --- |
| `core/config` | Core | Parse and validate `loomcode.config.json`; compute config hash. |
| `core/approval` | Core | Approval record model for the three locked files (`docs/requirements.md`, `docs/architecture.md`, `loomcode.config.json`); compare content hashes; decide validity. |
| `core/state` | Core | Derive story/release state from backlog, Git refs/tags, merged GitHub PR metadata, and evidence; next-story selection. |
| `core/evidence` | Core | Evidence record schemas (TDD, verification, review verdict), SHA/config binding and validation. |
| `core/secret-scan` | Core | Pattern matching on added diff lines with safe reporting. |
| `core/version` | Core | `vX.Y.Z` parsing, comparison and release-branch naming. |
| `ports/git` | Ports | Branch, status, commit, merge, tag, push, ref queries. |
| `ports/github` | Ports | PR open/update, complete paginated merged PR queries, review comment posting, merge confirmation, release, branch deletion. |
| `ports/fs` | Ports | Read/write/exists/remove files. |
| `ports/process` | Ports | Run configured check commands and external CLIs; capture exit code and output. |
| `ports/clock` | Ports | Timestamps for evidence and records. |
| `adapters/git-cli` | Adapters | `GitPort` via `git`. |
| `adapters/gh-cli` | Adapters | `GitHubPort` via `gh`. |
| `adapters/fs-node` | Adapters | `FsPort` via `node:fs`. |
| `adapters/process-node` | Adapters | `ProcessPort` via `node:child_process`. |
| `adapters/clock-system` | Adapters | `ClockPort`. |
| `app/init` | App | Initialize layout, validate and record confirmed checks and defaults. |
| `app/approve` | App | One-step approval: compute content hashes, bundle allowlisted local planning/config/init changes (when present) together with `loomcode.approvals.json` on `loomcode/approval`, and open/merge a single approval pull request into the active base branch. |
| `app/story` | App | Start a story: gates, clean-tree check, branch, state, shared merged-PR completion derivation reused by merge and release; cleanly abort an active story (`loomcode story --abort`). |
| `app/verify` | App | Run checks on a clean working tree and record SHA-bound verification and red-test (TDD) evidence. |
| `app/push` | App | Run pre-push secret scan and push active `task/*` story branches and `docs/*` branches via `GitPort`. |
| `app/pr` | App | Idempotent story PR open/update with inlined evidence summaries (enforcing the shared `task/*` protected-path diff guard), and `docs/*` PR open/update via `loomcode pr --docs`. |
| `app/review` | App | Enforce the shared `task/*` protected-path diff guard, materialize/snapshot `docs/backlog.md`, `docs/requirements.md`, and `docs/architecture.md` from `refs/remotes/<remote>/<releaseBranch>` into `.loomcode/evidence/<story-id>/review/round-<round>/` for `packetFiles`, build the fixed review packet, open a review round bound to the reviewed commit SHA; record, validate, and post a reviewer verdict to the story PR. |
| `app/merge` | App | Verify the shared `task/*` protected-path diff guard, exact-SHA merge, verify the verdict and zero blocking findings, sync release branch, confirm merged PR metadata, cleanup, per-story stop. |
| `app/release` | App | Readiness via the shared merged-PR completion derivation, changelog, merge to `main`, tag, delete release branch, idempotent retry. |
| `hosts/claude-code` | Hosts | Claude Code host-boundary helpers (such as idempotent `.claude/settings.json` creation and merging), importable only by entrypoints. |
| `hooks/claude-code` | Entrypoint | Claude Code hook stdin/stdout mapping, simple path-based `PreToolUse` guard against AI tool writes to approval/state/evidence and Claude settings paths (no shell parsing), and verdict capture at `SubagentStop`. |
| `cli` | Entrypoint | `loomcode <command>` dispatch (invoking `hosts/claude-code` for `.claude/settings.json` scaffolding during `init`). |

- A module may be merged, split or renamed by the story that touches it if a
  simpler shape satisfies the same boundary (one module owns one rule) and the
  layer rules hold; record the change in `docs/design/<module>.md`.
- An unlisted module (for example a shared utility) is added by the story that
  needs it, not in advance.

## 3. Plugin surface (public extension points only)

```
.claude-plugin/plugin.json      plugin manifest
.claude-plugin/marketplace.json marketplace manifest (repository is the market)
commands/{init,plan,approve,story,release}.md   human-facing commands
skills/<name>/SKILL.md + references            AI judgment procedures
agents/reviewer.md              independent read-only reviewer subagent
hooks/hooks.json                Claude Code hook registrations
src/                            TypeScript source (layers above)
test/                           unit + integration tests
docs/                           requirements, architecture, backlog, design/
```

- Deterministic verification, gating, state, evidence, scanning, and Git/GitHub
  operations live in `src/` invoked through the CLI; `SubagentStop` captures
  structured reviewer verdicts into the app layer, and the simple `PreToolUse`
  path guard blocks AI file-tool writes to protected approval/state/evidence
  and Claude settings paths without inspecting shell commands.
- Commands and skills hold judgment and instruction only; deterministic work
  (hashing, gating, state, evidence, verification, scanning, Git/GitHub
  operations) is done by `src/` code invoked from them through the CLI.
- One CLI executable is the single entrypoint for agent-invoked commands:
  `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" <command>`. Hook handlers call the same
  app use cases.

## 4. Extending to other agent tools

v0.1.0 targets Claude Code only, and no host-abstraction layer is built in
advance. What keeps a later opencode, Codex or other adapter cheap is the
entrypoint boundary in section 2:

- App use cases, core rules and evidence records take and return plain data;
  Claude Code hook names, JSON shapes, tool names, and `.claude/settings.json`
  scaffolding stay in `src/hooks/claude-code/`, `src/hosts/claude-code/`,
  and the packaging files.
- A new agent tool is therefore mostly a new entrypoint mapping (for example
  `src/hooks/opencode/`) plus that tool's command/skill/agent packaging. The
  CLI and the app use cases are reused unchanged.
- The tools' extension surfaces differ (a subagent-stop event or
  developer-only command flag may not exist elsewhere). Whatever app-level
  change a real adapter forces is made in that adapter's story; the seam is
  generalized from a real second surface, not a guessed interface.

### 4.1 Hook names

`PreToolUse` and `SubagentStop` are Claude Code's public hook event names, so
they are appropriate as handler names in `src/hooks/claude-code/` and
`hooks/hooks.json`. App use cases are named by intent (`recordReviewVerdict`),
so no separate canonical event vocabulary is needed until a second host exists.

## 5. State location and layout

Target-project state splits into a small **tracked** record of durable facts
(approval, configuration) and **local, gitignored** runtime state:

```
loomcode.config.json        gate configuration: checks, coverage target,
                            secret-scan switch, optional versionFiles
                            (default []), initial release version
loomcode.approvals.json     tracked approval record: content hashes of the
                            three locked files (docs/requirements.md,
                            docs/architecture.md, loomcode.config.json; R4.1)
.claude/settings.json       tracked Claude Code project settings with default
                            permissions.ask rules scaffolded by init (host
                            boundary, R2.1)
.loomcode/                  local runtime state (gitignored)
  state.json                release branch, active story, review round
  evidence/<story-id>/      tdd, verification, review records
```

- **Tracked vs. gitignored:**
  - *Tracked in Git:* `loomcode.config.json`, `loomcode.approvals.json`,
    `.claude/settings.json`, `docs/requirements.md`, `docs/architecture.md`,
    `docs/backlog.md`, `docs/design/<module>.md`.
  - *Gitignored (local, added by `/loomcode:init`):* `.loomcode/`.
- **Approval survives a clone:** `/loomcode:approve` writes
  `loomcode.approvals.json` (and, in one-step mode, bundles any allowlisted
  local planning/config/init changes) on `loomcode/approval` and submits and
  merges a single approval pull request into the active base branch
  (`release/vX.Y.Z` while one exists, otherwise `main`). A fresh clone
  therefore still carries the approval hashes; a docs PR that edits
  `docs/requirements.md` or `docs/architecture.md` leaves them stale, which
  blocks new stories until the developer re-approves. Editing
  `docs/backlog.md` via a developer-merged `docs/*` PR does not invalidate
  approval.
- **Planning documents carry no approval status field:** draft/approved/stale
  state is derived by comparing `loomcode.approvals.json` hashes with current
  planning-document contents, so recording approval never edits a planning
  document.
- `loomcode.config.json` includes optional `versionFiles` (default `[]`; set
  to `[".claude-plugin/plugin.json"]` in LoomCode's own config) for
  deterministic release version bumping of supported formats (JSON top-level
  `"version"`, TOML `[package]`/`[project]` `version = "..."`, or plain
  single-line version text files; unsupported or ambiguous files fail closed).
- **Story completion is derived from merged story PR metadata in GitHub** after
  syncing/fetching remote tags, scoped to same-repository merged PRs whose base
  is the active base branch (`release/vX.Y.Z` when present, otherwise `main`)
  and whose head branch matches `task/<id>-*`, with merge commits reachable
  from the active base branch since the highest-semver `vX.Y.Z` tag reachable
  from that branch (scanning all history on the active base branch only when no
  `vX.Y.Z` tag exists at all, and failing closed per R8.2 if one or more
  `vX.Y.Z` tags exist on `main`/remote but none is reachable from the active
  base branch); when no release branch exists, tag and reachability scope is
  evaluated against synced `main`. Queries use pagination or an explicit
  sufficient limit, resolve the repository slug consistently with the selected
  remote, validate response shape and non-null merge commits, and fail closed
  per R8.2 on truncated, incomplete, malformed, or cross-repository results or
  GitHub errors. Multiple merged PRs for the same story ID are deduplicated, so
  story IDs in a later release cycle do not collide with prior release history
  on `main`, and "next uncompleted story" and the release gate recompute from
  merged PR metadata and never depend on local `.loomcode/` or commit-message
  trailers. An idempotent `/loomcode:release` retry bound to a persisted
  release run in `.loomcode/state.json` continues that run rather than
  re-checking completion against the newly pushed `vX.Y.Z` tag. `.loomcode/` is
  only a working cache (evidence, active review round); if it is missing,
  current story evidence must be re-recorded and nothing is treated as passed.
  Never edit `docs/backlog.md` inside `task/*` story branches
  (deterministically enforced by `app/pr`, `app/review`, and `app/merge`);
  refine it via developer-merged `docs/*` PRs (or one-step `/loomcode:approve`
  alongside locked planning changes).
- Planning documents live in `docs/requirements.md`, `docs/architecture.md`,
  `docs/backlog.md`; per-module design in `docs/design/<module>.md`.
- Evidence records are JSON files with a schema version, the bound commit SHA,
  config hash and timestamps. Writes go through the app layer so every record
  carries the observed commit SHA, config hash, and schema version.
- Commands resolve the repository root (`git rev-parse --show-toplevel`) and
  read/write `.loomcode/`, `loomcode.config.json` and `loomcode.approvals.json`
  there.

## 6. Developer authority and gates

- `/loomcode:approve` and `/loomcode:release` are developer-only: their
  command markdown sets `disable-model-invocation: true`, agent-invoked
  skills/commands never call their CLI subcommands, `/loomcode:init`
  idempotently scaffolds `.claude/settings.json` with four `permissions.ask`
  rules (`approve`, `release`, raw `git push*`, and `gh pr merge*`) so the
  developer-invoked commands stay usable while autonomous actions cannot run
  them silently, push directly, or self-merge PRs (even on GitHub Free private
  repositories without server-side branch protection), and a simple path-based
  `PreToolUse` guard blocks AI file-tool writes to `loomcode.approvals.json`,
  `.loomcode/`, `.claude/settings.json`, and `.claude/settings.local.json`
  without parsing shell commands (section 7).
- Approval binds SHA-256 content hashes of the three locked files
  (`docs/requirements.md`, `docs/architecture.md`, `loomcode.config.json`) in
  the tracked `loomcode.approvals.json`; the story-start gate recomputes and
  compares. One-step `/loomcode:approve` can bundle local changes strictly
  within the planning/init allowlist (`docs/requirements.md`,
  `docs/architecture.md`, `docs/backlog.md`, `loomcode.config.json`,
  `.gitignore`, `.claude/settings.json`) together with
  `loomcode.approvals.json` in a single PR, or run on a clean base branch.
  The only way an approval-locked file changes is accepting a different hash —
  re-approval — so the record stays valid across clones. `docs/backlog.md` is
  not hash-locked, so it can be refined through developer-merged `docs/*` PRs;
  meanwhile `app/pr`, `app/review`, and `app/merge` share a deterministic
  `task/*` protected-path diff guard forbidding story branches from modifying
  `docs/backlog.md`, `docs/requirements.md`, `docs/architecture.md`,
  `loomcode.approvals.json`, `.claude/settings.json`,
  `.claude/settings.local.json`, `.loomcode/`, or (outside the greenfield
  Walking Skeleton check-provisioning case, which permits *only* transitioning
  `checks` from `[]` on the release base ref to a valid non-empty check list
  while keeping `coverageTarget`, `secretScan`, `versionFiles`, and
  `initialVersion` unchanged) `loomcode.config.json`, matched
  case-insensitively with normalized separators.
  For a greenfield project whose initial config has `checks: []`, the Walking
  Skeleton story records confirmed checks into `loomcode.config.json` as part
  of its deliverable; this makes the prior approval stale and blocks starting
  the next story until re-approval, without blocking completion of the
  in-progress Walking Skeleton story.
- `loomcode.config.json` is initialized by `/loomcode:init` (with confirmed
  checks when the repository already has a toolchain, otherwise `checks: []`),
  edited by the developer, and populated with confirmed checks by the Walking
  Skeleton story in a greenfield project; `loomcode.approvals.json` is written
  by `/loomcode:approve`.
- `/loomcode:init` remains a standalone command. `/loomcode:plan` reuses the
  same idempotent init flow when `loomcode.config.json` is absent and never
  overwrites an existing layout; re-planning approved documents is a
  requirements change that leaves approval stale until re-approval.
- Verification and review verdicts are produced by plugin code
  (`loomcode verify` and the `SubagentStop` hook) and bound to the commit SHA
  and config hash they observed. Red-test evidence is recorded by
  `loomcode verify`'s red-test mode on the commit where the failing check was
  observed (the red commit), with the config hash; the normal verification
  gate accepts it only when the config hash matches, the red commit is an
  ancestor of the verified commit, and the recorded failing check is still
  configured.

## 7. Verification integrity, failure policy and scope boundary

- **Scope boundary:** LoomCode provides deterministic verification tools,
  evidence chains, and workflow automation. Command-level risk checks and
  server-side branch protection belong to Claude Code (permissions, auto mode,
  sandboxing) and GitHub (branch protection).
- **Fail closed on verification and state gates:** Failed checks, failed
  required Git/GitHub queries, and missing, corrupt, or mismatched evidence
  stop workflow progression instead of silently passing. Because `SubagentStop`
  cannot block a stop event, enforcement lives in `app/merge` (requiring a
  valid verdict bound to the reviewed commit SHA with zero blocking findings).
- **Hook reach:** `hooks/hooks.json` registers only a simple path-based
  `PreToolUse` guard (blocking AI file-tool writes to `loomcode.approvals.json`,
  `.loomcode/`, `.claude/settings.json`, and `.claude/settings.local.json`; no
  shell command inspection or parsing) and `SubagentStop`
  (`^loomcode:reviewer$`, anchored because hook matchers are regex patterns).
  The reviewer agent's frontmatter limits its tools to read-only
  (`tools: Read, Grep, Glob`). Shell-level protection for developer-only CLI
  subcommands (`approve`, `release`), raw `git push*`, and `gh pr merge*`
  remains delegated to Claude Code permissions/sandboxing, not implemented by
  command parsing: `/loomcode:init` idempotently scaffolds
  `.claude/settings.json` with confirmation (`ask`) rules (rather than
  unconditional deny) so developer-invoked commands stay usable while
  agent-invoked skills and other commands never bypass the gated CLI flows,
  including on GitHub Free private repositories without branch protection.
- **Merge mode:** `gh pr merge --match-head-commit <sha>` is always used with
  an explicit merge commit (`--merge`), so the story commits remain in the
  release branch history; if the repository settings forbid that mode the
  command fails and reports the settings instead of silently squashing.
- **Reviewer isolation:** `agents/reviewer.md` is limited to read-only tools
  (`tools: Read, Grep, Glob`); the review packet is fixed files; the prompt is
  neutral; packet content is marked untrusted data. Because Claude Code's
  `SubagentStop` payload does not include a Git SHA, `app/review` opens a
  review round — persisting the reviewed commit SHA and packet file list —
  before invoking `loomcode:reviewer` through the normal subagent launch. The
  `SubagentStop` hook reads `last_assistant_message`, validates the schema, and
  records the verdict bound to `agent_id`, `agent_type`, and the open round's
  SHA only when an open round exists; a reviewer invoked without an open round
  or for a different SHA does not produce a counted verdict. After recording a
  valid verdict in `.loomcode/evidence/<story-id>/`, `app/review` posts the
  round's structured verdict and findings (`blocking` and `non-blocking`) as a
  comment on the story PR via `GitHubPort` (failing closed on GitHub errors).
  Later rounds include prior findings in the review packet.
  `app/merge` verifies verdict SHA == verification SHA == PR head SHA and zero
  blocking findings; non-blocking findings are advisory and do not block merge.
- **Secret scan:** default on inside `loomcode push` (configurable); scans
  added diff lines with pattern matching; findings report file/line and never
  echo full secret values.

## 8. Git, GitHub and release model

- GitHub operations go through the `gh` CLI; Git operations through the `git`
  CLI. Both are behind ports, so tests use fakes.
- Story flow: `release/vX.Y.Z` base branch → clean working tree check →
  `task/<story-id>-<slug>` in the main working copy → `src/cli.ts push`
  (secret scan) → `src/cli.ts pr` (PR with inlined evidence summary) →
  independent review (verdict recorded locally and posted as a PR comment) →
  exact-SHA merge (`--merge --match-head-commit <sha>`) → switch to and sync
  `release/vX.Y.Z` → confirm merged PR metadata → delete `task/*` branch →
  stop for developer.
- Documentation-only changes do not use the story loop (R5.9): a `docs/*` branch
  is pushed through `src/cli.ts push` and its PR is opened via
  `src/cli.ts pr --docs`, targeting `main` when no release branch is active,
  otherwise the active `release/vX.Y.Z`, and the developer merges it.
  The plugin CLI opens the docs PR and stops for the developer to merge. No
  `task/*` story loop, evidence or review round; a diff touching an
  approval-locked planning doc (`docs/requirements.md` or
  `docs/architecture.md`) still invalidates approval, whereas editing
  `docs/backlog.md` does not. Because all branches share the main
  working copy, the docs branch is created only when the working tree is clean
  and no story is in progress; while
  a story is active the change waits for the story to merge or the developer
  to finish it.
- Release flow: all stories merged → developer `/loomcode:release` →
  deterministic `CHANGELOG.md` + configured `versionFiles` update inside
  `app/release` → commit & push `release/vX.Y.Z` → open & merge GitHub PR
  (`gh pr merge --merge --match-head-commit <sha>`) into `main` → confirm
  `main` merge commit SHA from GitHub → create and push tag `vX.Y.Z` on the
  confirmed `main` merge commit → verify release (confirmed `main` merge commit
  SHA plus remote tag `vX.Y.Z` pointing at that commit) → switch to and sync
  `main` → delete `release/vX.Y.Z` (remote and local); the branch is
  single-use and the next release starts a fresh one from the updated `main`
  using the developer-chosen next `vX.Y.Z` (greater than the highest-semver
  existing `vX.Y.Z` tag). Every step is idempotent on retry (a retry
  mid-release or after completion detects already-applied steps, including an
  already-deleted branch, cleanly).
- The tag `vX.Y.Z` is created by `app/release` once GitHub confirms the merge
  into `main`.

## 9. Packaging and distribution

- The repository is both plugin and marketplace; installing from
  `silicaloom/loomcode` makes `loomcode` available.
- The repository ships `README.md` and an MIT `LICENSE` at the root,
  `.claude/CLAUDE.md` (agent instructions for working in LoomCode, placed
  under `.claude/` to keep `claude plugin validate --strict` clean), and a
  512x512 `.claude-plugin/icon.png` for directory profile validation (R1.5).
  `README.md` documents the default `.claude/settings.json` `permissions.ask`
  rules scaffolded by `/loomcode:init` requiring explicit developer
  confirmation for `approve`, `release`, raw `git push*`, and `gh pr merge*`
  so they stay out of autonomous AI turns while the developer-invoked commands
  remain usable, including on GitHub Free private repositories without
  server-side branch protection (R8.4).
- Plugin version in `.claude-plugin/plugin.json` follows the released
  `vX.Y.Z` tag; the manifest `version` pins installed users until it changes.
  LoomCode's own `loomcode.config.json` lists `.claude-plugin/plugin.json` in
  `versionFiles`, so `/loomcode:release` bumps it without hardcoding Claude
  plugin specifics into target-project release code.
- Manifests are checked with `claude plugin validate --strict --profile directory`
  (Claude Code >= 2.1.305) as part of `npm run verify`.
- Because source runs directly on Node >= 24 with no dependencies, the shipped
  plugin is the repository source itself; hook commands resolve through
  `${CLAUDE_PLUGIN_ROOT}`.
- Local development loads a local copy with `claude --plugin-dir .`.

## 10. Verification integrity and security boundaries

- Developer-only `/loomcode:approve` and `/loomcode:release` commands
  (`disable-model-invocation: true`), a simple path-based `PreToolUse` guard
  against AI tool writes to approval/state/evidence and Claude settings paths
  (`.claude/settings.json`, `.claude/settings.local.json`), and default
  `.claude/settings.json` `permissions.ask` rules scaffolded by
  `/loomcode:init` (`approve`, `release`, raw `git push*`, `gh pr merge*`;
  R8.4), plus content-hash drift detection for the three locked files and the
  shared `task/*` protected-path diff guard (section 6).
- SHA/config-hash-bound verification and read-only, neutral, untrusted-data
  review with fail-closed gates (section 7).
- Default-on pre-push secret scan in `loomcode push` (section 7).
- Command-risk controls and simple server-side branch protection are delegated
  to Claude Code and GitHub (section 7).
- Plugin core has no runtime dependencies, keeping the supply chain to the
  repository itself.

## 11. Documentation standard

- Two-level docs only: this file plus `docs/design/<module>.md`.
- Code, comments and LoomCode docs are in English.
- Update affected docs in the same change as the behavior they describe.
