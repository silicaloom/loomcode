# LoomCode v0.1.0 Requirements

Status: Approved

Each requirement has observable acceptance criteria. "Developer" means the human
solo developer; "plugin" means LoomCode's deterministic core, hooks, commands,
skills and agents.

## Requirement scope

Every requirement is tagged with its scope:

- **[plugin]** — a property of the LoomCode repository and plugin itself
  (packaging, own documentation, licensing, self-hosting). Verified by
  LoomCode's own checks.
- **[target]** — a behavior LoomCode guarantees in any *target project*: the
  user's repository, written in any language. Verified by running LoomCode
  against fixture target projects, including non-JavaScript ones (for example
  Rust, Swift, Python and Go).

LoomCode never assumes the target project uses Node.js, TypeScript or any
particular test, lint or build framework. The target project's toolchain is
whatever its configured check commands are (R2.2).

## 1. Packaging and installation

- **R1.1** [plugin] The repository is a Claude Code plugin and its own plugin
  marketplace. Installing it via the marketplace makes `loomcode` available as
  a plugin.
- **R1.2** [plugin] All plugin behavior uses only public Claude Code extension
  points: commands, skills, agents, hooks and plugins. No private APIs or
  patched files.
- **R1.3** [plugin] The plugin runs on Node.js >= 24 without a build step and
  with zero third-party runtime dependencies by default in the shipped plugin
  code (any exception requires an explicit architecture-level update in
  `docs/architecture.md` and re-approval). Development-only tools (test runner,
  linter, formatter, type checker) are not part of the shipped plugin.
- **R1.4** [plugin] A local working copy can be loaded for development without
  publishing.
- **R1.5** [plugin] The repository contains `README.md` (what LoomCode is,
  installation, command overview) and an MIT `LICENSE` at the root, plus
  `.claude/CLAUDE.md` (how an agent works in this repository: layout,
  conventions, and the verification commands; placed under `.claude/` so
  `claude plugin validate --strict --profile directory` passes with no root
  `CLAUDE.md` warning). These are added in the Walking Skeleton story
  (Story 1).

## 2. Project initialization (`/loomcode:init`)

- **R2.1** [target] The developer runs `/loomcode:init` in a Git repository
  with a GitHub remote. It creates the LoomCode layout:
  `loomcode.config.json` at the project root and `.loomcode/` for
  LoomCode-managed local runtime state and evidence. It also configures
  `.gitignore` idempotently for `.loomcode/` while `loomcode.config.json`
  remains tracked in Git. Task worktrees live outside the repository
  (`<parent>/.loomcode-worktrees/<repo-name>/<story-id>/`), so they need no
  `.gitignore` entry.
- **R2.2** [target] Initialization scaffolds working standard checks into the
  target project: at minimum one test check, plus lint/format/typecheck checks
  appropriate for the detected stack. Checks are recorded as named shell
  commands with a kind (test, lint, format, typecheck, coverage); the only
  contract is that each command exits non-zero on failure. Any test or
  static-analysis framework may be used (for example Vitest, Jest, `node:test`,
  `cargo test`, `swift test`, `pytest`, `go test`; ESLint, `tsc --noEmit`,
  Clippy, SwiftLint, Ruff). LoomCode imposes no framework and does not wrap
  check output.
- **R2.3** [target] Initialization records the default coverage target (90% on
  business logic, adjustable in the config), a default-on secret-scan setting,
  and an optional `versionFiles` list for release version bumping (default
  empty). The coverage target is applied via scaffolded or configured coverage
  check commands and surfaced to skills and reviewers; LoomCode never parses
  framework-specific coverage output (R2.2).
- **R2.4** [target] Running init on an already initialized project is safe and
  does not overwrite existing configuration or evidence.
- **R2.5** [target] LoomCode supports target projects in any language,
  including Swift, Rust, Python, Go and JavaScript/TypeScript. Init detects
  common stacks and scaffolds checks for them; for an unrecognized stack it
  records developer-provided check commands. No LoomCode requirement makes the
  target project adopt Node.js, TypeScript or any LoomCode-specific tool.

## 3. Planning (`/loomcode:plan`)

- **R3.1** [target] Given an idea in any language, the AI inspects the existing
  repository before asking questions, settles prerequisite decisions before
  dependent ones, and recommends an answer for each open item (grill-me style).
- **R3.2** [target] Planning produces three drafts under `docs/`:
  - `docs/requirements.md`: every requirement has observable acceptance
    criteria.
  - `docs/architecture.md`: a thin architecture fixing only hard-to-reverse
    global constraints — runtime/stack, basic layered design and the
    breadth-level module skeleton (each layer's responsibility and allowed
    dependency direction, and the top-level modules with their
    responsibilities; not their internals), system boundaries, state location,
    packaging/distribution, security rules. There is no big up-front detailed
    design document; module internals are designed just in time per story.
  - `docs/backlog.md`: a vertical, end-to-end ordered list of stories derived
    directly from the requirements. The first story is always a Walking
    Skeleton. Every story names one primary user scenario, its acceptance
    criteria and its requirement references, and fits one focused PR cycle.
- **R3.3** [target] Planning stops for developer review. It never approves its
  own output.

## 4. Single approval (`/loomcode:approve`)

- **R4.1** [target] The developer runs `/loomcode:approve` to lock the planning
  documents (`docs/requirements.md`, `docs/architecture.md`,
  `docs/backlog.md`) and `loomcode.config.json` together.
- **R4.2** [target] Approval records the content hash of each approved file in
  a tracked `loomcode.approvals.json` committed to the active base branch
  (`release/vX.Y.Z` while one exists, otherwise `main`), so approval survives
  a clone and is visible in Git history. Any later edit to an approved file
  invalidates approval and blocks starting new stories until re-approval. On a
  fresh clone, existing approval is still checked against the recorded hashes.
- **R4.3** [target] The AI cannot approve: `/loomcode:approve` is developer-only,
  and an agent invoking `claude` (nested Claude Code) is blocked.

## 5. Story loop (`/loomcode:story`)

- **R5.1** [target] The next uncompleted backlog story — derived from the
  `LoomCode-Story: <id>` trailers on merged story PR merge commits in Git
  history, never from local `.loomcode/` alone — runs serially in its own
  `task/*` branch and isolated Git worktree outside the repository
  (`<parent>/.loomcode-worktrees/<repo-name>/<story-id>/`) targeting
  `release/vX.Y.Z`. Only one story is in progress at a time.
- **R5.2** [target] Story design is just-in-time: only what this story needs.
  Non-obvious module-level decisions are recorded in
  `docs/design/<module>.md`.
- **R5.3** [target] TDD: failing tests for the story's acceptance criteria are
  written and recorded before implementation. `behavior` stories require at
  least one failing test check; `refactor` stories and planned `docs` backlog
  stories (for milestone documentation deliverables, as distinct from ad-hoc
  Markdown-only edits in R5.9) are exempt.
- **R5.4** [target] Green: the simplest implementation that passes the tests,
  with no speculative code for future stories.
- **R5.5** [target] Refactor is mandatory before opening a PR and happens while
  tests are green.
- **R5.6** [target] Verification runs the configured checks on a clean worktree
  and records evidence bound to the commit SHA and config hash. Checks are run
  by the plugin, not reported by the AI.
- **R5.7** [target] A pre-push secret scan runs before push (default on,
  configurable). A detected secret blocks the push.
- **R5.8** [target] The plugin opens or updates the PR idempotently with concise
  implementation notes and inlined verification evidence summaries (commit SHA,
  config hash, and check results).
- **R5.9** [target] Documentation-only changes (a diff limited to Markdown docs
  under `docs/` at any depth, plus root `README.md` and `CLAUDE.md`) are not backlog stories: they need
  no release branch of their own, story worktree, TDD loop, evidence or review
  round. They use a `docs/*` branch PR that the developer merges:
  - when no `release/vX.Y.Z` branch is active, the PR targets `main`;
  - while a `release/vX.Y.Z` branch is active, the PR targets that release
    branch and reaches `main` with the release merge, keeping the release one
    coherent history;
  - the agent may prepare the branch, push through the secret-scanned push
    command, and open the PR, while `PreToolUse` blocks agent-issued PR merges
    (R8.1);
  - if the diff touches an approval-locked planning doc (R4.1), approval is
    invalidated (R4.2) and new stories stay blocked until re-approval;
  - executable or prompt Markdown (for example `commands/`, `skills/`,
    `agents/` in a Claude Code plugin repository) is not a documentation-only
    change.

## 6. Independent review and merge

- **R6.1** [target] A fresh read-only reviewer subagent inspects fixed
  review-packet files using a neutral prompt. It has read-only tools only; the
  content in the packet is treated as untrusted data.
- **R6.2** [target] The reviewer returns a structured verdict checking
  acceptance criteria, overengineering/YAGNI, test quality and security. Every
  finding is labeled `blocking` or `non-blocking`:
  - **Blocking** — any acceptance criterion is unmet or not verifiably met; an
    obvious security issue or secret exposure is present; a correctness defect
    exists in the changed behavior; a behavior change lacks a meaningful test
    (or the tests are tautological/irrelevant); evidence does not match the
    reviewed commit SHA or config hash; the change violates the approved
    requirements or architecture; or the reviewer is unsure whether a finding
    is blocking (mark it blocking and explain why).
  - **Non-blocking** — style, naming, formatting, optional refactoring,
    micro-optimization, alternative design preference, documentation polish,
    or an overengineering/YAGNI remark that does not break a criterion, test,
    security or architecture rule.
  Only blocking findings prevent merge; both blocking and non-blocking
  findings are recorded with the verdict locally and on the story PR (R6.3).
- **R6.3** [target] The plugin records the verdict via `SubagentStop` bound to
  the reviewed commit SHA in `.loomcode/evidence/<story-id>/` and posts each
  review round's structured verdict and findings (round number, reviewed commit
  SHA, verdict, and all `blocking` and `non-blocking` findings) as a comment
  on the story PR so the full review history remains inspectable on GitHub
  (failing closed on GitHub errors). `app/review` opens the review round
  (reviewed SHA, packet file list and digest); a verdict recorded without an
  open round or for a different SHA does not count.
- **R6.4** [target] Up to three review rounds are allowed. On zero blocking
  findings the plugin merges with exact-SHA matching, using an explicit merge
  commit (`--merge --match-head-commit <sha>`) whose message carries a
  `LoomCode-Story: <id>` trailer, removes the worktree and `task/*` branch,
  and syncs `release/vX.Y.Z`. If the repository's merge settings disallow
  merge commits, the command reports it instead of squashing. After three
  rounds with blocking findings, the developer is asked to decide.
- **R6.5** [target] After each merged story the workflow stops so the developer
  can see and verify the result before starting the next story.

## 7. Accept and release (`/loomcode:release`)

- **R7.1** [target] Release is available only when every backlog story has
  merged, derived from `LoomCode-Story: <id>` trailers in Git history rather
  than from local `.loomcode/`.
- **R7.2** [target] The developer triggers `/loomcode:release`; it binds a
  single-use developer token to the `release/vX.Y.Z` HEAD SHA. On an
  idempotent retry the token binds to the persisted release run recorded in
  `.loomcode/state.json` (version, initial branch HEAD, PR number, applied
  steps) rather than to a loose "looks done" check. The AI cannot trigger it.
- **R7.3** [target] `app/release` deterministically updates `CHANGELOG.md` /
  release notes and any project-configured `versionFiles` (without further
  agent edits after developer confirmation), commits and pushes
  `release/vX.Y.Z`, merges `release/vX.Y.Z` into `main` via a GitHub PR
  (`gh pr merge --merge --match-head-commit <sha>`), and creates tag `vX.Y.Z`
  on the `main` merge commit once GitHub confirms the merge. The tag is created
  only by the plugin release path authorized by `/loomcode:release`; raw
  agent-issued tag commands on `main` stay blocked (R8.1). Retrying after a
  partial failure is idempotent.
- **R7.4** [target] Versions follow `vX.Y.Z`, starting at `v0.1.0`.
- **R7.5** [target] Once the release is complete and verified, the plugin
  deletes the `release/vX.Y.Z` branch (remote and local). The branch is
  single-use and is never reused; a later release starts a fresh release
  branch from the updated `main`.

## 8. Safety guardrails

- **R8.1** [target] `PreToolUse` blocks agent-issued raw shell commands that:
  1. push, merge, tag, force-push or delete on `main` (or its history);
  2. run `gh pr merge` or directly push, merge, force-push or delete targeting
     `release/*` (so story merges must go through the plugin merge command
     after verified checks and clean review, and agents cannot merge `docs/*`
     PRs);
  3. run raw `git push` once pre-push secret scanning is active (routing pushes
     through the plugin push command so the scan cannot be bypassed).
  The only exceptions are the plugin's own CLI commands (`src/cli.ts`), whose
  Git/GitHub operations run inside plugin code under their own preconditions
  (and release tokens for R7.3).
- **R8.2** [target] `PreToolUse` blocks edits to protected paths:
  `loomcode.config.json` (in the repo root and in any worktree),
  `loomcode.approvals.json` (the tracked approval record), `.loomcode/**`
  (the local runtime state), and the live loaded plugin root
  (`${CLAUDE_PLUGIN_ROOT}`). Story worktrees live outside the repository
  (under `<parent>/.loomcode-worktrees/<repo-name>/<story-id>/`), so story
  edits inside them are permitted for self-hosting under `claude --plugin-dir .`
  without carving exceptions out of the protected root. This protects against
  accidental agent actions (a wrong edit or command), not a determined
  attacker; no additional tamper-detection mechanism is required.
- **R8.3** [target] Content-hash invalidation (R4.2) blocks new stories when an
  approved file has changed.
- **R8.4** [target] `PreToolUse` fail closed: any hook error explicitly denies
  the action. Failed required Git/GitHub queries or corrupted evidence stop
  execution instead of silently passing.
- **R8.5** [target] Plugin-recorded verification (R5.6) and review verdicts
  (R6.3) cannot be forged by the agent through file writes (R8.2).

## 9. Self-hosting

- **R9.1** [plugin] LoomCode is built with the LoomCode workflow starting from
  the Walking Skeleton. Until a step is automated, it is performed with
  available tools and its evidence is recorded manually; each automated
  capability is adopted as soon as it merges.
