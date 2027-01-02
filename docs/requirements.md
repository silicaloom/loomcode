# LoomCode v0.1.0 Requirements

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
  remains tracked in Git. In addition, `/loomcode:init` idempotently creates
  or updates a tracked `.claude/settings.json` in the target repository
  (implemented at the Claude Code host boundary so inner layers stay
  host-agnostic) with four default `permissions.ask` rules:
  - `Bash(node *src/cli.ts*approve*)`
  - `Bash(node *src/cli.ts*release*)`
  - `Bash(git push*)`
  - `Bash(gh pr merge*)`
- **R2.2** [target] Check configuration records working standard checks for
  the target project: at minimum one test check, plus lint/format/typecheck
  (and coverage, where appropriate) checks tailored to the repository. When
  the target repository already contains code or a toolchain,
  `/loomcode:init` has the agent inspect the repository (manifests, task
  runners, CI workflows, layout) and propose concrete check commands for
  developer confirmation. When the repository is empty/greenfield (for example
  only an idea or planning docs, with no manifests or runnable code),
  `/loomcode:init` creates the layout and config with `checks: []` and does not
  invent, guess or record non-working commands; the first Walking Skeleton
  story scaffolds the minimal toolchain with developer confirmation and
  records the confirmed checks through the CLI before its red-test step (R3.2,
  R5.3). The CLI validates and records the confirmed checks without a
  hardcoded language recipe table. Checks are recorded as uniquely named shell
  commands with a kind (test, lint, format, typecheck, coverage); at least one
  `test` check is required whenever checks are recorded or populated, not when
  an empty layout is first created. The only contract is that each command
  exits non-zero on failure. Any test or static-analysis framework may be used
  (for example Vitest, Jest, `node:test`, `cargo test`, `swift test`, `pytest`,
  `go test`; ESLint, `tsc --noEmit`, Clippy, SwiftLint, Ruff). LoomCode imposes
  no framework and does not wrap check output.
- **R2.3** [target] Initialization records the default coverage target (90% on
  business logic, adjustable in the config), a default-on secret-scan setting,
  and an optional `versionFiles` list for release version bumping (default
  empty). Each `versionFiles` entry is a repository-relative path to a
  supported version manifest updated deterministically during
  `/loomcode:release` (R7.3): JSON manifests with a top-level string `"version"`
  field (for example `.claude-plugin/plugin.json` or `package.json`), TOML
  manifests with a `version = "..."` field under `[package]` or `[project]` (for
  example `Cargo.toml` or `pyproject.toml`), or plain single-line version text
  files (for example `VERSION`). Missing, unsupported, or ambiguous files fail
  closed without partial edits. The coverage target is applied via scaffolded or
  configured coverage check commands (during init for repositories that already
  have a toolchain, or by the Walking Skeleton story for greenfield
  repositories) and surfaced to skills and reviewers; LoomCode never parses
  framework-specific coverage output (R2.2).
- **R2.4** [target] Running init on an already initialized project is safe and
  does not overwrite existing configuration or evidence. It may populate
  missing `checks` after developer confirmation while preserving existing
  settings, and must never clear or replace existing non-empty checks. An
  empty `checks` list is allowed only before checks have been provisioned (for
  example a greenfield repository awaiting its Walking Skeleton); recording
  checks requires at least one `test` check (R2.2). For `.claude/settings.json`,
  re-running init preserves all existing fields and rules and appends only
  missing `permissions.ask` entries (deduplicated); if `.claude/settings.json`
  is invalid JSON, has an invalid schema shape (non-object root, non-object
  `permissions`, or non-array/non-string `permissions.ask`), is a
  symlink/non-regular file, or `.claude/` is a symlink/non-directory, init
  fails closed without overwriting it. When `loomcode init --check` is invoked
  during an active story on a `task/*` branch (greenfield Walking Skeleton
  check provisioning), init skips mutating `.claude/settings.json` so it does
  not trigger the R5.8 `task/*` diff guard.
- **R2.5** [target] LoomCode supports target projects in any language,
  including Swift, Rust, Python, Go, JavaScript/TypeScript and arbitrary other
  toolchains. Init uses agent-led repository inspection and developer
  confirmation (with no hardcoded language recipe table), and records the
  confirmed check commands through the CLI. No LoomCode requirement makes the
  target project adopt Node.js, TypeScript or any LoomCode-specific tool.

## 3. Planning (`/loomcode:plan`)

- **R3.1** [target] Given an idea in any language, the AI inspects the existing
  repository before asking questions, actively expands the idea through
  brainstorming (functional and non-functional candidates, alternatives,
  tradeoffs, and explicit in-scope/out-of-scope cuts), settles prerequisite
  decisions before dependent ones, and recommends an answer for each open item
  (grill-me style). Every included requirement is confirmed by the developer
  and brainstorming favors the leanest scope that proves the idea. If the
  project layout is not initialized, `/loomcode:plan` first runs the same
  idempotent init flow as `/loomcode:init` (layout creation and, when the
  repository has a toolchain, the same inspection and developer-confirmed
  checks); `/loomcode:init` remains available on its own, and re-running init
  or plan never overwrites existing config, checks, or evidence.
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
    Skeleton; for a greenfield project, the Walking Skeleton story includes
    scaffolding the minimal toolchain and recording confirmed check commands
    (R2.2). Every story names one primary user scenario, its acceptance
    criteria and its requirement references, and fits one focused PR cycle.
- **R3.3** [target] Planning stops for developer review. It never approves its
  own output.
- **R3.4** [target] Re-running `/loomcode:plan` is safe and state-aware. On
  unapproved/draft planning documents it revises the drafts after showing the
  proposed changes and developer confirmation, without silently overwriting
  developer edits. The approval-locked planning documents are
  `docs/requirements.md` and `docs/architecture.md` (locked alongside
  `loomcode.config.json`, R4.1); `docs/backlog.md` is not approval-locked and
  can be refined through developer-merged `docs/*` PRs without invalidating
  approval (R5.9). On approved planning documents (recorded hashes match
  current contents, R4.2) `/loomcode:plan` behaves as a requirements change:
  it clarifies the change and its impact on requirements, architecture and
  backlog, updates the documents only after confirmation, and leaves approval
  stale so `/loomcode:approve` (which can bundle allowlisted local changes and
  `loomcode.approvals.json` in one PR) is required before new stories start
  (R8.1). Planning never writes or approves `loomcode.approvals.json` itself,
  and does not modify already-approved planning documents in place while a
  story is in progress or the working tree is dirty.

## 4. Single approval (`/loomcode:approve`)

- **R4.1** [target] The developer runs `/loomcode:approve` to lock the
  approval-locked planning documents (`docs/requirements.md`,
  `docs/architecture.md`) and `loomcode.config.json` together.
  `docs/backlog.md` is intentionally excluded from the approval hash lock so
  stories can be split or refined via developer-merged `docs/*` PRs without
  requiring a separate re-approval cycle.
- **R4.2** [target] Approval records the content hash of each of the three
  approved files (`docs/requirements.md`, `docs/architecture.md`,
  `loomcode.config.json`) in a tracked `loomcode.approvals.json` committed and
  merged into the active base branch (`release/vX.Y.Z` while one exists,
  otherwise `main`) through an approval pull request on `loomcode/approval`, so
  approval survives a clone and is visible in Git history. Any later edit to
  an approved file invalidates approval and blocks starting new stories until
  re-approval. On a fresh clone, existing approval is still checked against the
  recorded hashes. Approval status is derived from this comparison rather than
  embedded in the planning documents—no record means draft, all recorded hashes
  matching means approved, and any mismatch means stale/needs re-approval—so
  recording approval never edits a planning document.
  `/loomcode:approve` operates in one step on the active base branch synced
  with the remote (failing closed if the local base branch is ahead or
  diverged): it accepts either a clean working tree (committing
  `loomcode.approvals.json` alone, for example after a `docs/*` PR or
  greenfield Story 1) or local uncommitted/untracked changes strictly within
  the planning/init allowlist (`docs/requirements.md`, `docs/architecture.md`,
  `docs/backlog.md`, `loomcode.config.json`, `.gitignore`,
  `.claude/settings.json`). Whenever any allowlisted local file is dirty or
  untracked — even if the three hash-locked files already match
  `loomcode.approvals.json` — `/loomcode:approve` bundles those allowlisted
  changes together with `loomcode.approvals.json` into a single
  `loomcode/approval` commit and pull request after explicit developer
  confirmation. Any dirty or untracked file outside the allowlist fails
  closed. On a failure before push completes, rollback restores the
  uncommitted/untracked allowlisted edits on the active base branch and deletes
  any newly created local `loomcode/approval` branch; on a failure after push
  (during PR open or merge), the pushed `loomcode/approval` branch and open
  PR remain intact for manual merge or idempotent retry, and retrying fails
  closed if new local allowlisted edits exist alongside a pending
  `loomcode/approval` branch.
  For a greenfield project whose config was approved with `checks: []`, the
  Walking Skeleton story may record confirmed checks into
  `loomcode.config.json` as part of its deliverable; this makes the prior
  approval stale and blocks starting the next story until the developer
  re-approves the updated config, without blocking the in-progress Walking
  Skeleton story from completing.
- **R4.3** [target] `/loomcode:approve` is developer-only
  (`disable-model-invocation: true`) so the model cannot invoke it during an
  autonomous turn; direct AI writes to approval/evidence paths and developer-only
  CLI invocation are guarded by the simple mechanisms in R8.4.

## 5. Story loop (`/loomcode:story`)

- **R5.1** [target] The next uncompleted backlog story — derived from merged
  same-repository story pull requests in GitHub whose head branch matches
  `task/<id>-*` and whose base is the active base branch (`release/vX.Y.Z`
  when present, otherwise `main`), after syncing/fetching remote tags, scoped
  to merged PRs whose merge commit is reachable from the active base branch
  since the highest-semver `vX.Y.Z` tag reachable from that branch (scanning
  all history on the active base branch only when no `vX.Y.Z` tag exists at
  all, and failing closed per R8.2 if one or more `vX.Y.Z` tags exist on
  `main`/remote but none is reachable from the active base branch); when no
  release branch exists, the tag and reachability scope is evaluated against
  synced `main`. Results must be complete via pagination or an explicit
  sufficient limit; the repository slug must be resolved consistently with the
  selected remote, and response shape, non-null merge commits, and
  cross-repository PRs must be validated, failing closed per R8.2 on
  truncated, incomplete, malformed, or cross-repository results or GitHub
  query errors. Multiple merged PRs for the same story ID are deduplicated, so
  story IDs in a later release cycle do not collide with prior release
  history on `main`, and completion never comes from local `.loomcode/` or
  commit-message trailers — runs serially directly in the repository's main
  working copy on its own `task/*` branch targeting `release/vX.Y.Z`.
  Starting a story requires a clean working tree, and only one story is in
  progress at a time. An active
  story can be cleanly aborted via `loomcode story --abort` on a clean working
  tree, switching back to the active `release/vX.Y.Z` branch, deleting the
  `task/*` branch (local and, when present, remote), and clearing both
  `activeStory` and `reviewRound` in `.loomcode/state.json` without
  deadlocking the workflow.
  When an unstarted or newly started story turns out to be oversized or poorly
  bounded, the agent should stop (using `loomcode story --abort` if already
  active) and propose a vertical split on a `docs/*` branch PR
  (`loomcode pr --docs`) for the developer to merge before resuming
  `/loomcode:story`. `task/*` story branches must not edit `docs/backlog.md`
  or locked/guardrail files (enforced deterministically by R5.8, R6.1, and
  R6.4).
- **R5.2** [target] Story design is just-in-time: only what this story needs.
  Before writing code on a `task/*` branch, the story workflow runs an
  autonomous read-only planning pass (in Claude Code, via the built-in
  read-only `Plan` subagent, falling back to an in-context read-only plan if
  unavailable) to inspect the codebase, outline the minimal
  Red/Green/Refactor plan, and evaluate four concrete escalation triggers:
  (1) the story is oversized or spans multiple independent
  scenarios/subsystems and should be split via a `docs/*` PR (R5.1),
  (2) acceptance criteria are ambiguous or conflict with locked
  `docs/requirements.md` / `docs/architecture.md` boundaries,
  (3) implementation requires a hard-to-reverse trade-off (public contract,
  persisted schema, security boundary, or external dependency) with no
  clearly dominant choice, or (4) a greenfield repository has `checks: []`
  and needs developer confirmation of its initial toolchain and check
  commands (R2.2). When none of these triggers fire, the agent proceeds
  autonomously without pausing for plan approval; when any trigger fires,
  the agent pauses to resolve it with the developer (presenting concise
  options with a recommendation in conversation by default, or entering
  Claude Code Plan Mode with a self-contained LoomCode execution checklist
  when full plan review is needed). Non-obvious module-level decisions are
  recorded in `docs/design/<module>.md`.
- **R5.3** [target] TDD: failing tests for the story's acceptance criteria are
  written and recorded before implementation. `behavior` stories require at
  least one failing test check; `refactor` stories and planned `docs` backlog
  stories (for milestone documentation deliverables, as distinct from ad-hoc
  Markdown-only edits in R5.9) are exempt. For a greenfield project with no
  configured checks, the first Walking Skeleton story scaffolds the minimal
  toolchain and records at least one working `test` check through the CLI
  before creating red-test evidence (R2.2).
- **R5.4** [target] Green: the simplest implementation that passes the tests,
  with no speculative code for future stories.
- **R5.5** [target] Refactor is mandatory before opening a PR and happens while
  tests are green.
- **R5.6** [target] Verification runs the configured checks on a clean working
  tree and records evidence bound to the commit SHA and config hash. Checks are
  run by the plugin, not reported by the AI.
- **R5.7** [target] The plugin push command (`loomcode push`) runs a pre-push
  secret scan before pushing (default on, configurable in
  `loomcode.config.json`). A detected secret blocks the push.
- **R5.8** [target] The plugin opens or updates the PR idempotently with concise
  implementation notes and inlined verification evidence summaries (commit SHA,
  config hash, and check results). Before opening or updating the PR, `app/pr`
  fails closed if the `task/*` story branch diff relative to the release base
  modifies `docs/backlog.md`, `docs/requirements.md`, `docs/architecture.md`,
  `loomcode.approvals.json`, `.claude/settings.json`,
  `.claude/settings.local.json`, `.loomcode/`, or (outside the greenfield
  Walking Skeleton check-provisioning case in R4.2, which permits *only*
  transitioning `checks` from `[]` on the release base ref to a valid
  non-empty check list while keeping `coverageTarget`, `secretScan`,
  `versionFiles`, and `initialVersion` unchanged) `loomcode.config.json`.
  Protected paths are matched case-insensitively with normalized separators.
- **R5.9** [target] Documentation-only changes (a diff limited to Markdown docs
  under `docs/` at any depth, plus root `README.md` and `.claude/CLAUDE.md`) are
  not backlog stories: they need no release branch of their own, `task/*` story
  branch, TDD loop, evidence or review round. They use a `docs/*` branch PR
  that the developer merges:
  - when no `release/vX.Y.Z` branch is active, the PR targets `main`;
  - while a `release/vX.Y.Z` branch is active, the PR targets that release
    branch and reaches `main` with the release merge, keeping the release one
    coherent history;
  - the agent may prepare the branch, push through `loomcode push` (which
    supports `docs/*` branches when no story is in progress and the working tree
    is clean, scanning added lines relative to `main` or the active
    `release/vX.Y.Z` under the same `secretScan` config and approval rules),
    and open the PR, and stops for the developer to merge (the plugin CLI does
    not merge `docs/*` PRs);
  - if the diff touches an approval-locked planning doc (`docs/requirements.md`
    or `docs/architecture.md`, R4.1), approval is invalidated (R4.2) and new
    stories stay blocked until re-approval. Editing `docs/backlog.md` in a
    `docs/*` PR does not invalidate approval and takes effect as soon as the
    developer merges the PR;
  - executable or prompt Markdown (for example `commands/`, `skills/`,
    `agents/` in a Claude Code plugin repository) is not a documentation-only
    change.

## 6. Independent review and merge

- **R6.1** [target] A fresh read-only reviewer subagent inspects fixed
  review-packet files using a neutral prompt. It has read-only tools only; the
  content in the packet is treated as untrusted data. Before opening a review
  round, `app/review` enforces the same `task/*` protected-path diff guard as
  R5.8 and materializes/snapshots the release-base copies of fixed planning
  context files (`docs/backlog.md`, `docs/requirements.md`,
  `docs/architecture.md`) from the remote release base ref
  (`refs/remotes/<remote>/<releaseBranch>`) into
  `.loomcode/evidence/<story-id>/review/round-<round>/`, listing those
  snapshot paths in `packetFiles` so the read-only reviewer inspects the
  release-base content rather than potentially stale `task/*` working-tree
  files and a story branch cannot alter its own acceptance criteria or story
  `Type`.
- **R6.2** [target] The reviewer returns a structured verdict checking
  acceptance criteria, overengineering/YAGNI, test quality and security. Every
  finding is labeled `blocking` or `non-blocking`; every blocking finding
  names the blocking category it falls under and cites the file, rule, or
  evidence:
  - **Blocking** — any acceptance criterion is unmet or not verifiably met; an
    obvious security issue or secret exposure is introduced or worsened by the
    change (or is present in behavior the change relies on); a correctness
    defect is introduced or worsened by the change (or affects behavior the
    change relies on); a behavior change lacks a meaningful test (or the tests
    are tautological/irrelevant); evidence required for merge does not match
    the reviewed commit SHA or config hash; the change violates the approved
    requirements or architecture, including material YAGNI/overengineering
    such as speculative code, fields, or options for future stories (R5.4);
    documentation describing the changed behavior contradicts the code,
    config, or approved documents; or the reviewer is unsure whether any of
    the above blocking categories applies (mark it blocking and explain why).
    Pre-existing issues unrelated to the change are out-of-scope observations:
    record them as non-blocking advisory findings or omit them, never as
    blocking; a pre-existing issue that the change worsens, relies on, or makes
    misleading is blocking.
  - **Non-blocking** — only findings that fit no blocking category: style,
    naming, formatting, optional refactoring, micro-optimization, alternative
    design preference, pure documentation wording or typo polish, a minor
    YAGNI/preference remark that proposes no speculative code or behavior, or
    an unrelated pre-existing observation. Anything in or affected by the
    change that could be a correctness defect, security issue, unmet
    acceptance criterion, missing or weak test, required-evidence mismatch, or
    requirement/architecture violation is blocking, not non-blocking.
    Non-blocking findings are advisory and never require a code change or
    disposition gate to merge; both blocking and non-blocking findings are
    recorded with the verdict locally and on the story PR (R6.3).
- **R6.3** [target] The plugin records the verdict via `SubagentStop` bound to
  the reviewed commit SHA in `.loomcode/evidence/<story-id>/` and posts each
  review round's structured verdict and findings (round number, reviewed commit
  SHA, verdict, and all `blocking` and `non-blocking` findings) as a comment
  on the story PR so the full review history remains inspectable on GitHub
  (failing closed on GitHub errors). `app/review` opens the review round with
  the reviewed commit SHA (and packet file list); a verdict recorded without an
  open round or for a different SHA does not count.
- **R6.4** [target] At most three review rounds are allowed per story, counting
  every recorded review round. A review round with zero blocking findings ends
  the review loop and proceeds directly to `app/merge`, where the plugin merges
  with exact-SHA matching, using an explicit merge commit
  (`--merge --match-head-commit <sha>`), switches back to and syncs
  `release/vX.Y.Z`, confirms the PR is merged into the expected base branch
  and its merge commit is reachable from the synced release branch, and
  deletes the `task/*` branch. Story completion is confirmed from merged PR
  metadata (R5.1), never from the merge commit message. If the repository's
  merge settings disallow merge commits, the command reports it instead of
  squashing. Before merging, `app/merge` also verifies that the `task/*` diff
  does not modify the protected planning, backlog, approval, or settings paths
  listed in R5.8. Any commit after a PASS verdict invalidates that verdict (it
  is bound to the reviewed commit SHA) and requires new verification and a new
  review round that counts toward
  the three-round limit. If three rounds are used without a valid zero-blocking
  verdict bound to the current PR head SHA, the developer is asked to decide.
- **R6.5** [target] Non-blocking findings recorded with a zero-blocking (PASS)
  verdict are advisory and never block `app/merge`; both `blocking` and
  `non-blocking` findings remain inspectable in `.loomcode/evidence/<story-id>/`
  and the PR review comment (R6.3). Fixing a non-blocking finding is optional
  and, because it changes the reviewed commit, requires new verification and a
  new review round under R6.4. Later review rounds include the prior round's
  findings in the review packet so resolved blocking items can be verified and
  prior non-blocking observations are not silently escalated to blocking without
  new commit-related evidence.
- **R6.6** [target] After each merged story the workflow stops so the developer
  can see and verify the result before starting the next story.

## 7. Accept and release (`/loomcode:release`)

- **R7.1** [target] Release is available only when every backlog story has
  merged, derived from the same shared merged-story-PR completion derivation
  as R5.1 (same-repository merged PRs targeting the active base branch with
  `task/<id>-*` head branches, complete paginated results, tag-scoped
  reachability, deduplication, and fail-closed validation) rather than from
  local `.loomcode/` or commit-message trailers. An idempotent retry bound to a
  persisted release run in `.loomcode/state.json` (R7.2) continues that run
  rather than re-running the story-completion readiness gate against the newly
  pushed `vX.Y.Z` tag.
- **R7.2** [target] `/loomcode:release` is developer-only
  (`disable-model-invocation: true`) so the model cannot trigger it during an
  autonomous turn; R8.4 applies to its CLI subcommand. `app/release` persists
  the release run in `.loomcode/state.json` (version, initial `release/vX.Y.Z`
  HEAD SHA, PR number, applied steps) so an idempotent retry resumes that
  recorded run cleanly rather than relying on a loose "looks done" check.
- **R7.3** [target] `app/release` deterministically updates `CHANGELOG.md` /
  release notes and any project-configured `versionFiles` under the supported
  format contract in R2.3 (JSON top-level `"version"`, TOML `[package]` or
  `[project]` `version = "..."`, or plain single-line version text files;
  missing, unsupported, or ambiguous files fail closed without partial edits)
  without further agent edits after developer confirmation, commits and pushes
  `release/vX.Y.Z`, merges `release/vX.Y.Z` into `main` via a GitHub PR
  (`gh pr merge --merge --match-head-commit <sha>`), and creates tag `vX.Y.Z`
  on the `main` merge commit once GitHub confirms the merge. If the
  repository's merge settings disallow merge commits into `main`, the command
  reports those settings instead of squashing (consistent with R6.4). Retrying
  after a partial failure is idempotent.
- **R7.4** [target] Versions follow `vX.Y.Z`, starting at the configured
  `initialVersion` (`v0.1.0` by default) when no `vX.Y.Z` tag exists yet. When
  a fresh release branch is created after a completed release (at least one
  `vX.Y.Z` tag exists), existing `vX.Y.Z` tags are compared by semver after
  syncing/fetching remote tags; the developer chooses the next release version,
  it must be greater than the highest-semver existing `vX.Y.Z` tag, and an
  already-tagged version is never reused.
- **R7.5** [target] A release is verified when GitHub confirms the PR merged
  into `main` (matching the release branch head commit SHA and returning the
  `main` merge commit SHA) and remote tag `vX.Y.Z` points at that merge commit
  on `main`. Once the release is verified, the plugin switches the main working
  copy to `main`, syncs it with the remote (so the next release starts from the
  updated `main`), and deletes the `release/vX.Y.Z` branch (remote and local).
  The branch is single-use and is never reused.

## 8. Verification integrity and fail-closed gates

LoomCode focuses on deterministic verification tools and evidence chains.
Command-level risk checks and server-side branch protection are delegated to
Claude Code (permissions, auto mode, sandboxing) and GitHub (branch protection).

- **R8.1** [target] Content-hash invalidation (R4.2) blocks starting new stories
  when any of the three approval-locked files (`docs/requirements.md`,
  `docs/architecture.md`, `loomcode.config.json`) has changed since the last
  `/loomcode:approve`. Recording checks during the Walking Skeleton story in a
  greenfield project intentionally makes the prior approval stale; it blocks the
  next story until re-approval without blocking the in-progress Walking
  Skeleton story.
- **R8.2** [target] Verification gates fail closed: failed checks, failed
  required Git/GitHub queries, or missing, mismatched, or corrupted evidence
  stop workflow progression instead of silently passing.
- **R8.3** [target] Verification evidence (R5.6), red-test evidence (R5.3) and
  review verdicts (R6.3) are produced by plugin code (`loomcode verify`,
  including its red-test recording mode, and `SubagentStop`) and bound to the
  observed commit SHA and config hash. Verification evidence and review
  verdicts must match the verified/PR head commit SHA and config hash.
  Red-test evidence binds the red commit SHA where the failing check was
  observed; downstream gates (`verify`'s red-evidence check, `pr`, `merge`)
  validate that its config hash matches, that the red commit is an ancestor of
  the verified commit, and that the recorded failing test check is still
  configured, and refuse stale or mismatched records.
- **R8.4** [target] Simple AI guardrails: a lightweight path-based `PreToolUse`
  hook blocks AI file-tool writes to `loomcode.approvals.json`, `.loomcode/`
  (state and evidence), `.claude/settings.json`, and
  `.claude/settings.local.json` without inspecting or parsing shell commands.
  Agent-invoked skills/commands never call the developer-only `approve`/`release`
  CLI subcommands. The developer-only `/loomcode:approve` and
  `/loomcode:release` commands are invoked by the developer and call those CLI
  subcommands only with explicit developer confirmation. `/loomcode:init`
  idempotently scaffolds `.claude/settings.json` (R2.1, R2.4) with four
  `permissions.ask` rules covering `approve`, `release`, raw `git push*`, and
  `gh pr merge*`, requiring confirmation rather than an unconditional deny so
  developer-invoked commands stay usable while preventing autonomous AI turns
  from invoking developer-only commands, pushing directly, or self-merging PRs
  — working out of the box even on GitHub Free private repositories without
  server-side branch protection. Shell-level protection remains delegated to
  Claude Code rather than implemented by LoomCode command parsing; this guard
  is a practical safeguard for normal tool use, not a sandbox against arbitrary
  shell access.

## 9. Self-hosting

- **R9.1** [plugin] LoomCode is built with the LoomCode workflow starting from
  the Walking Skeleton; all subsequent changes to this repository follow the
  in-force workflow (story/task-branch or docs-only flow, approval and
  evidence). Until a step is automated, it is performed with available tools
  and its evidence is recorded manually; each automated capability is adopted
  as soon as it merges.
