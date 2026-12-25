# LoomCode v0.1.0 Thin Architecture

Status: Draft — pending developer approval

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
    install step; a hook that cannot start because a dependency is missing
    breaks the fail-closed guarantee. It also keeps the supply chain to this
    repository and keeps the audited surface small for a plugin that enforces
    secret scanning and approval gates.
  - *What it costs:* code Node does not provide is written in `src/core` —
    conservative shell-command analysis, secret-scan patterns, `vX.Y.Z`
    semver comparison, small template substitution. This is deliberate: the
    guardrail's policy is "deny what cannot be classified", so a small owned
    classifier is a better fit than a large third-party parser.
  - *When the default may be broken:* a need that Node built-ins do not cover
    and that cannot be met with a few hundred lines of owned, tested code
    (for example YAML parsing or a full shell AST). Introducing a runtime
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
  codes and output digests. Stack detection is a recipe table, not a
  dependency on any language toolchain.

## 2. Layered design and module skeleton

LoomCode keeps agent-tool-independent code separate from Claude Code specifics
at one boundary: the entrypoints. Dependencies point inward only. The inner
layers do not mention Claude Code hook names, JSON schemas or file locations.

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
| Core | `src/core/` | Pure domain rules: hashes, config model, gate decisions, command guards, state derivation, evidence schemas, secret-scan matching, SHA matching. No I/O, no `node:fs`/`node:child_process`/`process` reads (pure non-I/O built-ins such as `node:crypto` are allowed). | core only |
| Ports | `src/ports/` | Narrow interfaces for the external effects app use cases call: Git, GitHub, filesystem, clock, process. | core types only |
| Adapters | `src/adapters/` | Concrete implementations of the ports: `git-cli`, `gh-cli`, `fs-node`, `process-node`, `clock-system`. | ports, core |
| App | `src/app/` | Use cases orchestrating ports and core: init, approve, story lifecycle, verify, push, pr, review, merge, release, and the operations hooks invoke (guard a tool call, record a verdict, issue a developer token). Inputs and outputs are plain data (for example `{ tool, target }` → `{ allow }` or `{ deny, reason }`), never Claude Code hook JSON or event names. | app, ports, core |
| Entrypoints | `src/cli.ts`, `src/hooks/claude-code/` | `src/cli.ts` is the single CLI for agent-invoked commands. `src/hooks/claude-code/` holds the Claude Code hook handlers: parse Claude's stdin, map Claude tool names to the core's tool-call model, call app, format Claude's hook JSON and exit codes. | app, adapters, ports, core |

Rules:

- `src/core/` imports nothing outside `src/core/` and uses no Node I/O (pure
  non-I/O Node built-ins such as `node:crypto` for SHA-256 are allowed;
  `node:fs`, `node:child_process`, and `process` reads are forbidden).
- `src/ports/` imports only types from `src/core/`.
- Nothing imports `src/adapters/`, `src/app/` or entrypoints from core/ports.
- Only `src/cli.ts` and `src/hooks/claude-code/` touch process stdio, argv, env
  and exit codes; app use cases are testable with in-memory fakes.
- Claude Code specifics (`PreToolUse`, `SubagentStop`, `UserPromptExpansion`,
  `hookSpecificOutput`, tool names such as `Bash`/`Edit`/`Write`,
  `${CLAUDE_PLUGIN_ROOT}`) live only in `src/hooks/claude-code/`,
  `hooks/hooks.json`, `.claude-plugin/`, `commands/`, `skills/` and `agents/`.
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
| `core/approval` | Core | Approval record model; compare content hashes; decide validity. |
| `core/guard` | Core | Pure decision rules for shell commands and file writes: `main` protection, protected paths, nested-agent invocation, fail-closed defaults. |
| `core/state` | Core | Derive story/release state from backlog, Git refs and evidence; next-story selection. |
| `core/evidence` | Core | Evidence record schemas (TDD, verification, review verdict), SHA/config binding and validation. |
| `core/secret-scan` | Core | Pattern matching on added diff lines with safe reporting. |
| `core/version` | Core | `vX.Y.Z` parsing, comparison and release-branch naming. |
| `ports/git` | Ports | Branch, worktree, commit, merge, tag, push, ref queries. |
| `ports/github` | Ports | PR open/update, merge confirmation, release, branch deletion. |
| `ports/fs` | Ports | Read/write/exists/remove files; worktree paths. |
| `ports/process` | Ports | Run configured check commands and external CLIs; capture exit code and output. |
| `ports/clock` | Ports | Timestamps for evidence and records. |
| `adapters/git-cli` | Adapters | `GitPort` via `git`. |
| `adapters/gh-cli` | Adapters | `GitHubPort` via `gh`. |
| `adapters/fs-node` | Adapters | `FsPort` via `node:fs`. |
| `adapters/process-node` | Adapters | `ProcessPort` via `node:child_process`. |
| `adapters/clock-system` | Adapters | `ClockPort`. |
| `app/init` | App | Initialize layout, detect stack, scaffold and record checks. |
| `app/approve` | App | Verify developer token, record approval hashes. |
| `app/story` | App | Start a story: gates, worktree, branch, state. |
| `app/verify` | App | Run checks on a clean worktree and record SHA-bound evidence. |
| `app/push` | App | Run pre-push secret scan and push via `GitPort`. |
| `app/pr` | App | Idempotent story PR open/update with inlined evidence summaries, and `docs/*` PR open/update via `loomcode pr --docs`. |
| `app/token` | App | Issue and consume single-use developer tokens. |
| `app/review` | App | Build the fixed review packet; record and validate a reviewer verdict. |
| `app/merge` | App | Exact-SHA merge, cleanup, release-branch sync, per-story stop. |
| `app/release` | App | Changelog, merge to `main`, tag, delete release branch, idempotent retry. |
| `app/guard` | App | Guard a tool-call event: load policy/config, call `core/guard`, return the allow/deny decision. |
| `hooks/claude-code` | Entrypoint | Claude Code hook stdin/stdout mapping, tool-name and path normalization, token issuing from `UserPromptExpansion`, verdict capture at `SubagentStop`. |
| `cli` | Entrypoint | `loomcode <command>` dispatch. |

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

- Hooks are the only enforcement point. A rule that must never be broken lives
  in a hook, not in a prompt.
- Commands and skills hold judgment and instruction only; deterministic work
  (hashing, gating, state, evidence, verification, scanning, Git/GitHub
  operations) is done by `src/` code invoked from them through the CLI.
- One CLI executable is the single entrypoint for agent-invoked commands:
  `node ${CLAUDE_PLUGIN_ROOT}/src/cli.ts <command>`. Hook handlers call the same
  app use cases.

## 4. Extending to other agent tools

v0.1.0 targets Claude Code only, and no host-abstraction layer is built in
advance. What keeps a later opencode, Codex or other adapter cheap is the
entrypoint boundary in section 2:

- App use cases, core rules and evidence records take and return plain data;
  Claude Code hook names, JSON shapes and tool names stay in
  `src/hooks/claude-code/` and the packaging files.
- A new agent tool is therefore mostly a new entrypoint mapping (for example
  `src/hooks/opencode/`) plus that tool's command/skill/agent packaging. The
  CLI and the app use cases are reused unchanged.
- The tools' extension surfaces differ (a developer-command event or a
  subagent-stop event may not exist elsewhere). Whatever app-level change a
  real adapter forces is made in that adapter's story; the seam is generalized
  from a real second surface, not a guessed interface.

### 4.1 Hook names

`PreToolUse`, `SubagentStop` and `UserPromptExpansion` are Claude Code's public
hook event names, so they are appropriate as the handler names in
`src/hooks/claude-code/` and `hooks/hooks.json`. App use cases are named by
intent (`guardToolCall`, `recordReviewVerdict`, `issueDeveloperToken`), so no
separate canonical event vocabulary is needed until a second host exists.

## 5. State location and layout

All target-project state lives in two places, both protected by hooks, while
isolated task worktrees sit in a sibling directory at the project root so
`.loomcode/**` remains unconditionally protected with no carve-out:

```
loomcode.config.json        gate configuration: checks, coverage target,
                            secret-scan switch, optional versionFiles
                            (default []), initial release version
.loomcode/
  state.json                release branch, active story, review round
  approvals.json            content hashes of approved planning files
  evidence/<story-id>/      tdd, verification, review records
  tokens/                   short-lived developer-command tokens
.loomcode-worktrees/
  <story-id>/               isolated task worktrees
```

- **Tracked vs. gitignored:**
  - *Tracked in Git:* `loomcode.config.json`, `docs/requirements.md`,
    `docs/architecture.md`, `docs/backlog.md`, `docs/design/<module>.md`.
  - *Gitignored (local, added by `/loomcode:init`):* `.loomcode/` and
    `.loomcode-worktrees/`.
- `loomcode.config.json` includes optional `versionFiles` (default `[]`; set
  to `[".claude-plugin/plugin.json"]` in LoomCode's own config) for
  deterministic release version bumping.
- Story completion state is derived from `.loomcode/` and Git refs/history
  (never by editing the approval-locked `docs/backlog.md`).
- Planning documents live in `docs/requirements.md`, `docs/architecture.md`,
  `docs/backlog.md`; per-module design in `docs/design/<module>.md`.
- Evidence records are JSON files with a schema version, the bound commit SHA,
  config hash and timestamps. Writes go through the app layer; the agent cannot
  hand-write them (protected by `PreToolUse` and developer tokens).
- **Protected paths (self-hosting safe):** `${CLAUDE_PLUGIN_ROOT}` (resolved
  via realpath, excluding `.loomcode-worktrees/<story-id>/`),
  `loomcode.config.json` (root and inside worktrees), and `.loomcode/**` (root
  and inside worktrees). Story edits inside `.loomcode-worktrees/<story-id>/`
  outside its own `loomcode.config.json` and `.loomcode/**` remain allowed.

## 6. Developer authority and gates

- `/loomcode:approve` and `/loomcode:release` are developer-only: their
  command markdown sets `disable-model-invocation: true`, and the gate CLI
  requires a single-use token issued by the `UserPromptExpansion` hook when
  `expansion_type` is `slash_command` and `command_name` is
  `loomcode:approve` or `loomcode:release` (no leading `/`; `prompt` carries
  the slash). An agent-initiated shell invocation has no token and is refused.
  (`UserPromptExpansion` is used instead of parsing `UserPromptSubmit.prompt`,
  because the raw prompt text can carry IDE-injected prefixes.)
- `UserPromptExpansion` snapshots the relevant binding into the single-use
  token itself — the SHA-256 content hashes of the planning docs and config
  for `approve`, or the current `release/vX.Y.Z` HEAD SHA / release state for
  `release` — so no file or branch can be altered between slash-command
  expansion and CLI execution.
- Nested agent invocation is blocked by `PreToolUse` (for example `claude`).
- Approval binds SHA-256 content hashes of the planning docs and config in
  `.loomcode/approvals.json`; the story-start gate recomputes and compares.
- Verification and review verdicts are produced by plugin code
  (`loomcode verify`, and the `SubagentStop` hook) and bound to the commit SHA
  and config hash they observed.

## 7. Safety and failure policy

- **Fail closed:** Claude Code treats a crashed, timed-out or malformed hook
  as a non-blocking error by default. Every `PreToolUse` handler therefore
  declares `"onFailure": "block"` and catches all errors to emit an explicit
  `hookSpecificOutput.permissionDecision: "deny"` with a reason. Timeouts are
  set explicitly. Allowed actions return no decision and fall through to the
  normal permission flow. (`onFailure` is ignored for stop events, so
  `SubagentStop` verdict recording is enforced on the app side: a missing or
  corrupt verdict bound to the wrong SHA blocks the story, never passes.)
  Required Git/GitHub queries and evidence reads treat failure as blocking.
- **Hook reach:** plugin hooks in `hooks/hooks.json` also fire for subagent
  tool calls, so they carry the guardrails and reviewer tool restrictions.
  Agent frontmatter `hooks` are ignored and must not be relied on. The
  reviewer agent's frontmatter still limits its tools to read-only, and the
  `SubagentStop` matcher targets `^loomcode:reviewer$` (the colon makes the
  matcher a regex, so it is anchored).
- **Guardrail coverage:** `PreToolUse` guards `main` (direct push, merge, tag,
  force-push, deletion), `release/*` (direct push, merge, force-push,
  deletion), raw `gh pr merge`, raw `git push` (routed through
  `src/cli.ts push` once secret scanning is active), nested `claude`
  invocations, and protected files across file-writing tools and shell
  commands. Clean invocations of
  `node ${CLAUDE_PLUGIN_ROOT}/src/cli.ts <subcommand>` (without shell chaining,
  redirection, or subshells) are allowed so plugin commands can run authorized
  operations. Command analysis is conservative: ambiguous shell input that
  could target a protected operation is denied.
- **Reviewer isolation:** `agents/reviewer.md` is limited to read-only tools
  (`tools: Read, Grep, Glob`); the review packet is fixed files; the prompt is
  neutral; packet content is marked untrusted data. Because Claude Code's
  `SubagentStop` payload does not include a Git SHA, `app/review` persists the
  reviewed commit SHA alongside the fixed review packet before invoking
  `loomcode:reviewer`. The structured verdict is the reviewer's final assistant
  message: the `SubagentStop` hook reads `last_assistant_message` (the subagent
  transcript JSONL schema is not a public contract), validates the schema, and
  records it bound to `agent_id`, `agent_type` and that recorded packet SHA;
  `app/merge` verifies verdict SHA == verification SHA == PR head SHA.
- **Secret scan:** default on; scans added diff lines with pattern matching;
  findings report file/line and never echo full secret values.

## 8. Git, GitHub and release model

- GitHub operations go through the `gh` CLI; Git operations through the `git`
  CLI. Both are behind ports, so tests use fakes.
- Story flow: `release/vX.Y.Z` base branch → `.loomcode-worktrees/<story-id>/`
  worktree on `task/<story-id>-<slug>` → `src/cli.ts push` (secret scan) →
  `src/cli.ts pr` (PR with inlined evidence summary) → exact-SHA merge
  (`--match-head-commit`) → sync release branch → delete worktree and task
  branch → stop for developer.
- Documentation-only changes do not use the story loop (R5.9): a `docs/*` branch
  PR opened via `src/cli.ts pr --docs` targets `main` when no release branch
  is active, otherwise the active `release/vX.Y.Z`, and the developer merges it.
  `PreToolUse` blocks agent PR merges on both `main` and `release/vX.Y.Z`. No
  worktree, evidence or review round; a diff touching an approved planning doc
  still invalidates approval.
- Release flow: all stories merged → developer `/loomcode:release` →
  deterministic `CHANGELOG.md` + configured `versionFiles` update inside
  `app/release` → commit & push `release/vX.Y.Z` → open & merge GitHub PR
  (`gh`) into `main` → confirm merge commit SHA from GitHub → tag `vX.Y.Z` on
  `main` → delete `release/vX.Y.Z` (remote and local) once the release is
  verified; the branch is single-use and the next release starts a fresh one
  from `main`. Every step is idempotent on retry (a retry mid-release or after
  completion detects already-applied steps, including an already-deleted
  branch, cleanly).
- The tag is created by the token-authorized plugin release path, not by an
  agent shell command; `main`-targeting tag commands issued by the agent stay
  blocked by the tool-call guard.

## 9. Packaging and distribution

- The repository is both plugin and marketplace; installing from
  `silicaloom/loomcode` makes `loomcode` available.
- The repository root ships `README.md`, `CLAUDE.md` (agent instructions for
  working in LoomCode) and an MIT `LICENSE` (R1.5).
- Plugin version in `.claude-plugin/plugin.json` follows the released
  `vX.Y.Z` tag; the manifest `version` pins installed users until it changes.
  LoomCode's own `loomcode.config.json` lists `.claude-plugin/plugin.json` in
  `versionFiles`, so `/loomcode:release` bumps it without hardcoding Claude
  plugin specifics into target-project release code.
- Manifests are checked with `claude plugin validate --strict --profile directory`
  as part of `npm run verify`.
- Because source runs directly on Node >= 24 with no dependencies, the shipped
  plugin is the repository source itself; hook commands resolve through
  `${CLAUDE_PLUGIN_ROOT}`.
- Local development loads the working copy with `claude --plugin-dir .`.

## 10. Security rules

- No agent self-approval or self-release (section 6).
- Protected branches, protected files, fail-closed hooks (section 7).
- Pre-push secret scan default on (section 7).
- Read-only, neutral, untrusted-data reviewer (section 7).
- Plugin core has no runtime dependencies, keeping the supply chain to the
  repository itself.

## 11. Documentation standard

- Two-level docs only: this file plus `docs/design/<module>.md`.
- Code, comments and LoomCode docs are in English.
- Update affected docs in the same change as the behavior they describe.
