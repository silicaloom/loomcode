# LoomCode v0.1.0 Backlog

Stories are ordered, vertical, and each delivers one observable result the
developer can verify right after its PR merges. Every story targets
`release/v0.1.0`. Requirement references map to `docs/requirements.md`;
"[plugin]" and "[target]" echo the requirement scope defined there (plugin =
LoomCode itself, target = any project LoomCode is used on).

| # | Story | Type | Scope | Requirements |
| --- | --- | --- | --- | --- |
| 1 | Walking Skeleton: loadable plugin, repo foundation, and `/loomcode:init` layout | behavior | `[plugin]`, `[target]` | R1.1–R1.5, R2.1, R2.3, R2.4, R9.1 |
| 2 | `/loomcode:init`: language-agnostic confirmed checks and secret-scan default | behavior | `[target]` | R2.2–R2.4, R2.5, R5.7 |
| 3 | `/loomcode:plan`: clarified requirements, thin architecture, and vertical backlog | behavior | `[target]` | R2.2, R3.1–R3.4 |
| 4 | `/loomcode:approve`: content-hash approval and drift invalidation | behavior | `[target]` | R4.1–R4.3, R8.1, R8.4 |
| 5 | `/loomcode:story`: `task/*` branch lifecycle, clean-tree gate, and merged-PR-derived progress | behavior | `[target]` | R5.1, R7.4, R8.2 |
| 6 | Plugin verification (`loomcode verify`) and SHA/config-hash evidence | behavior | `[target]` | R5.6, R8.2, R8.3 |
| 7 | Story TDD loop: red-test evidence, just-in-time design, and mandatory refactor | behavior | `[target]` | R2.2, R5.2–R5.5, R8.3 |
| 8 | Pre-push secret scan (`loomcode push`) | behavior | `[target]` | R5.7 |
| 9 | Idempotent story PR open/update with implementation notes and evidence | behavior | `[target]` | R5.8, R8.2, R8.3 |
| 10 | Docs-only PR flow (`loomcode pr --docs`) | behavior | `[target]` | R5.9 |
| 11 | Independent read-only reviewer, review packet, and `SubagentStop` verdict binding | behavior | `[target]` | R6.1–R6.3, R8.3 |
| 12 | Guard `task/*` diffs on protected paths and read release-base planning context in review | behavior | `[target]` | R5.8, R6.1, R8.2 |
| 13 | Unlock `docs/backlog.md` from approval (`APPROVAL_TARGETS` and `docs-change`) | behavior | `[target]` | R3.4, R4.1–R4.2, R5.9, R8.1 |
| 14 | Autonomous read-only story planning (`Plan` subagent), escalation triggers, and US-splitting guidance | behavior | `[target]` | R5.1–R5.2, R5.9 |
| 15 | Default `.claude/settings.json` `permissions.ask` in `/loomcode:init` and `PreToolUse` guard | behavior | `[target]` | R2.1, R2.4, R8.4 |
| 16 | One-step `/loomcode:approve` bundling allowlisted planning/config changes into a single PR | behavior | `[target]` | R3.4, R4.1–R4.3, R8.1 |
| 17 | PR review comments, multi-round review loop, and story abort/recovery | behavior | `[target]` | R5.1, R6.3–R6.5, R8.2 |
| 18 | Exact-SHA story merge, merged-PR completion, cleanup, release-branch sync, and per-story stop | behavior | `[target]` | R5.1, R5.8, R6.4–R6.6, R8.2, R8.3 |
| 19 | `/loomcode:release`: readiness gate, changelog, `versionFiles`, and release PR | behavior | `[target]` | R7.1–R7.3, R8.2, R8.4 |
| 20 | `/loomcode:release`: merge to `main`, tag verification, `main` sync, branch cleanup, and idempotent retry | behavior | `[target]` | R7.2–R7.5, R8.2 |

*Note:* R9.1 (`[plugin]`) applies as self-hosting across all stories and all
subsequent repository changes starting from Story 1; changes to LoomCode itself
follow the in-force workflow.

## Story 1 — Walking Skeleton: loadable plugin, repo foundation, and `/loomcode:init` layout

**Scenario:** The developer loads the plugin locally with `claude --plugin-dir .`
and runs `/loomcode:init` in a Git repository with a GitHub remote; LoomCode
creates `loomcode.config.json` and `.loomcode/`, updates `.gitignore`
idempotently, and reports the created layout.

**Acceptance criteria:**

- The repository exposes itself as a plugin and a marketplace
  (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, 512x512
  `.claude-plugin/icon.png`), valid under
  `claude plugin validate --strict --profile directory .`, and loadable with
  `claude --plugin-dir .`.
- The repository contains `README.md` (what LoomCode is, install, command
  overview) and an MIT `LICENSE` at the root, plus `.claude/CLAUDE.md`
  (repository layout, conventions, verification commands).
- LoomCode's own dev toolchain (`package.json`, `tsconfig.json` with
  `erasableSyntaxOnly`, ESLint, Prettier) is configured, and `npm run verify`
  runs `typecheck`, `lint`, `format`, `test`, `coverage`, and
  `claude plugin validate --strict --profile directory`.
- An automated AST import-scanning test mechanically enforces the layer
  dependency rules in `docs/architecture.md` section 2.1 (`core` has no outer
  or I/O imports, `ports` only `core` types, no inward violations, and zero
  runtime dependencies).
- End-to-end `/loomcode:init` via `src/cli.ts` (`commands/init.md` →
  `app/init` → `core/config` + `ports/{fs,git}` →
  `adapters/{fs-node,git-cli}`) creates `loomcode.config.json` with defaults
  (`coverageTarget: 90`, `secretScan: true`, `checks: []` populated in Story 2,
  `versionFiles: []`, `initialVersion: "v0.1.0"`), creates `.loomcode/` local
  runtime state and evidence directories, idempotently adds `.loomcode/` to
  `.gitignore` while leaving `loomcode.config.json` tracked, never overwrites
  existing config or evidence on re-run (Story 2 may populate missing `checks`
  after confirmation), and fails clearly when not a Git repository or lacking
  a GitHub remote.
- Automated tests run with `node --test` on Node >= 24 with no build step and
  zero runtime dependencies.

**Bootstrap note:** Stories 4, 6, 7, and 11 automate approval and evidence
recording; until those stories exist, this story's own gate evidence is recorded
manually per R9.1.

## Story 2 — `/loomcode:init`: language-agnostic confirmed checks and secret-scan default

**Scenario:** In a repository that already contains code and a toolchain, the
developer runs `/loomcode:init` and can then run the configured test check and
see it pass, with at least one test check listed in the config. In an empty
greenfield repository (for example only an idea or planning docs),
`/loomcode:init` creates the layout with `checks: []` without inventing
commands; the first Walking Skeleton story later scaffolds the minimal
toolchain and records the confirmed checks.

**Acceptance criteria:**

- When the target repository already contains manifests, task runners, CI
  workflows or source layout, `/loomcode:init` has the agent inspect the
  repository and propose at least one working test check plus matching
  lint/format/typecheck (and `coverage` when appropriate, using the configured
  coverage target) checks for developer confirmation, with no hardcoded stack
  recipe table and no toolchain dependency in LoomCode.
- When the target repository is empty/greenfield (no code or toolchain),
  `/loomcode:init` creates `loomcode.config.json` with `checks: []` and does
  not fabricate or record non-working check commands; an empty `checks` list is
  allowed only before checks have been provisioned.
- The CLI validates and records confirmed check commands in
  `loomcode.config.json` as uniquely named shell commands with a kind (`test`,
  `lint`, `format`, `typecheck`, `coverage`), requiring at least one `test`
  check whenever checks are recorded or populated; each runs with a non-zero
  exit on failure. Re-running init on an existing config may populate missing
  `checks` after developer confirmation without overwriting existing settings
  or evidence, and must never clear or replace existing non-empty `checks`. Any
  test or static-analysis framework is accepted; checks are not tied to
  `node:test` or any LoomCode-specific tooling.
- Config records the default-on pre-push secret-scan setting.
- Tests use fixture target projects in at least one non-JavaScript language
  (for example a Rust and a Swift fixture, plus a custom toolchain) to prove no
  Node/TypeScript assumption in the init path, and cover an empty greenfield
  repository (empty `checks`, then populated by a confirmed re-run) as well as
  recording failures when no `test` check is supplied.

## Story 3 — `/loomcode:plan`: clarified requirements, thin architecture, and vertical backlog

**Scenario:** The developer runs `/loomcode:plan` with an idea; if the project
is not initialized it first creates the layout idempotently through the same
flow as `/loomcode:init`, then the AI inspects the repo, brainstorms and
expands the idea, asks prerequisite-first questions with recommendations, and
writes draft `docs/requirements.md`, `docs/architecture.md`, and
`docs/backlog.md`.

**Acceptance criteria:**

- Skill guides brainstorming and expansion of the developer's idea into
  functional and non-functional requirement candidates, alternatives,
  tradeoffs, and explicit in-scope/out-of-scope cuts, then prerequisite-first,
  grill-me-style questioning (design reference only, no external skill
  dependency) with one recommendation per open item; included requirements are
  developer-confirmed and scope stays lean.
- Drafts follow the structure in the plugin's document templates: requirements
  with observable acceptance criteria, thin architecture fixing only
  hard-to-reverse constraints, backlog starting with a Walking Skeleton.
- For a greenfield project, the drafted backlog's Walking Skeleton story
  explicitly includes scaffolding the minimal toolchain and recording confirmed
  check commands (R2.2).
- If `loomcode.config.json` is missing, `/loomcode:plan` first runs the
  idempotent init flow (same layout creation and, in repositories with a
  toolchain, the same check inspection and developer confirmation as
  `/loomcode:init`); an existing layout, config, checks and evidence are
  preserved untouched and `/loomcode:init` remains available independently.
- Planning never approves its own output: it does not call the approve CLI or
  write `loomcode.approvals.json`; documents carry no embedded status field
  and draft/approved/stale state is derived from the approval record's content
  hashes. Re-running plan revises unapproved drafts after showing proposed
  changes and confirmation; on approved documents it behaves as a requirements
  change (clarify impact, update only after confirmation, leave approval stale
  for `/loomcode:approve`, and do not edit approved documents in place while a
  story is in progress or the working tree is dirty).

## Story 4 — `/loomcode:approve`: content-hash approval and drift invalidation

**Scenario:** The developer runs `/loomcode:approve`; the plugin records the
hashes of the planning docs and config. Editing any approved file blocks
starting a new story until re-approval.

**Acceptance criteria:**

- Approval is developer-only (`disable-model-invocation: true` on
  `commands/approve.md`), so the model cannot invoke it during an autonomous
  turn.
- Records content hashes (e.g. SHA-256) of `docs/requirements.md`,
  `docs/architecture.md`, `docs/backlog.md`, and `loomcode.config.json` in the
  tracked `loomcode.approvals.json`, submitted and merged into the active base
  branch (`release/vX.Y.Z` when present, otherwise `main`) via a pull request
  on `loomcode/approval`, so approval survives a clone.
- Approval state is derived by comparing the recorded hashes with current file
  contents (no record = draft, all match = approved, any mismatch =
  stale/needs re-approval); planning documents carry no embedded status field,
  so recording approval never edits them.
- A gate check used by story start reports invalidation when any approved file
  drifts; a fresh clone still sees the recorded hashes.
- Re-approving over a changed file replaces the recorded hashes.
- Adds the simple path-based `PreToolUse` guard that blocks AI file-tool writes
  to `loomcode.approvals.json` and `.loomcode/` (state/evidence) without
  inspecting or parsing shell commands; agent-invoked skills/commands do not
  call the developer-only `approve`/`release` CLI subcommands, and `README.md`
  documents recommended Claude Code permission/sandbox rules that require
  explicit developer confirmation (`ask`) for those CLI subcommands, keeping
  them out of autonomous AI turns while keeping the developer-invoked commands
  usable (R8.4).
- For a greenfield project approved with `checks: []`, recording confirmed
  checks during the Walking Skeleton makes the prior approval stale and blocks
  starting the next story until re-approval, without blocking the in-progress
  Walking Skeleton story from completing.

## Story 5 — `/loomcode:story`: `task/*` branch lifecycle, clean-tree gate, and Git-derived progress

**Scenario:** The developer runs `/loomcode:story`; the next uncompleted
backlog story starts in the main working copy on a dedicated `task/*` branch
targeting `release/vX.Y.Z`, and only one story runs at a time.

**Acceptance criteria:**

- Creates/updates `release/vX.Y.Z` and switches the main working copy to a
  `task/<id>-<slug>` branch. When no release branch exists yet, creates it
  from the synced/updated `main` after syncing/fetching remote tags (clearing
  or replacing any prior completed release run record in
  `.loomcode/state.json`): when no `vX.Y.Z` tag exists yet (first release
  cycle), uses the configured `initialVersion`; when at least one `vX.Y.Z` tag
  exists (later cycle), requires a developer-supplied valid `vX.Y.Z` greater
  than the highest-semver existing `vX.Y.Z` tag.
- Refuses to start when approval is invalid, the working tree has uncommitted
  changes, a story is already in progress, an incomplete release run is present
  in `.loomcode/state.json`, or `docs/backlog.md` cannot be parsed.
- Records the active story and branch in `.loomcode/` state. Story completion
  is derived from merged story pull requests in GitHub whose head branch
  matches `task/<id>-*` and whose base is the active base branch
  (`release/vX.Y.Z` when present, otherwise `main`), after syncing/fetching
  remote tags, scoped to merged PRs whose merge commit is reachable from the
  release branch since the highest-semver `vX.Y.Z` tag reachable from the
  release branch (scanning all history on the release branch only when no
  `vX.Y.Z` tag exists at all, and failing closed per R8.2 if one or more
  `vX.Y.Z` tags exist on `main`/remote but none is reachable from the release
  branch), so story IDs in a later release cycle do not collide with prior
  release history on `main`; multiple merged PRs for the same story ID are
  deduplicated, GitHub query failures fail closed per R8.2, and completion
  never comes from local `.loomcode/` alone, commit-message trailers, or
  editing the approval-locked `docs/backlog.md`. Commands resolve the
  repository root via Git and read `.loomcode/`, `loomcode.config.json`, and
  `loomcode.approvals.json` there.

## Story 6 — Plugin verification (`loomcode verify`) and SHA/config-hash evidence

**Scenario:** After implementing changes on a clean working tree, the plugin
runs all configured checks from `loomcode.config.json` and records structured
verification evidence bound to the commit SHA and config hash.

**Acceptance criteria:**

- Introduces `ProcessPort`, `ClockPort` (with Node/system adapters),
  `core/evidence`, and `app/verify` (`src/cli.ts verify`).
- Refuses to verify when the working tree has uncommitted changes.
- Runs the configured checks through plugin code (not AI-reported) and records
  structured verification evidence in `.loomcode/evidence/<story-id>/` bound to
  commit SHA, config hash, timestamps, and check results (exit codes and output
  digests).
- Missing checks, failed checks, or corrupted/mismatched evidence fail closed
  and stop the story.

## Story 7 — Story TDD loop: red-test evidence, just-in-time design, and mandatory refactor

**Scenario:** Inside a story, the AI documents just-in-time module decisions,
records a failing test check before implementation, implements until green, and
completes a mandatory refactor pass before opening a PR.

**Acceptance criteria:**

- Skill enforces just-in-time story design (recording non-obvious module-level
  decisions in `docs/design/<module>.md`), red → green → mandatory refactor
  before opening a PR.
- `behavior` stories require at least one recorded failing-test check before
  implementation (executed and recorded through `app/verify` / `loomcode
  verify`'s red-test mode, not AI file writes and not a separate `loomcode tdd`
  command or module); `refactor` and planned `docs` backlog stories are exempt
  (R5.3).
- Verification (`app/verify`) checks that required red-test evidence exists and
  is uncorrupted for `behavior` stories, validates that its config hash
  matches, that the red commit is an ancestor of the verified commit, and that
  the recorded failing check is still configured, failing closed otherwise.
- For a greenfield project with no configured checks, the story skill scaffolds
  the minimal toolchain with developer confirmation and records at least one
  working `test` check (plus lint/format/typecheck and `coverage` when
  appropriate) through the same CLI before creating red-test evidence (R2.2).

## Story 8 — Pre-push secret scan (`loomcode push`)

**Scenario:** Before pushing a story branch, the plugin scans the diff for
secrets; when one is found the push is blocked.

**Acceptance criteria:**

- Default on; disabling is possible in `loomcode.config.json`.
- Scans added lines for common secret patterns and reports file/line without
  echoing the full secret.
- Pushes go through `src/cli.ts push` (`app/push`), running the default-on
  configurable scan.
- Non-zero exit / blocked push on detection; clean diff passes.

## Story 9 — Idempotent story PR open/update with implementation notes and evidence

**Scenario:** After verification and scan pass, the plugin opens or updates the
story PR targeting `release/vX.Y.Z` with concise implementation notes and
inlined verification evidence.

**Acceptance criteria:**

- Extends `GitHubPort` and `adapters/gh-cli` (adding PR update) and introduces
  `app/pr` (`src/cli.ts pr`).
- Creates the PR once targeting `release/vX.Y.Z`; re-running updates the same
  PR instead of creating a duplicate.
- Refuses if verification evidence is missing, corrupted, or mismatched with the
  current commit SHA or config hash.
- PR body includes implementation notes, acceptance criteria mapping, and an
  inlined verification evidence summary (commit SHA, config hash, and check
  results).
- Fails closed on GitHub errors.

## Story 10 — Docs-only PR flow (`loomcode pr --docs`)

**Scenario:** A docs-only branch opens or updates a docs PR without a story
branch, TDD loop, evidence, or review round.

**Acceptance criteria:**

- Extends `app/push` / `src/cli.ts push` to support `docs/*` branches when no
  story is in progress and the working tree is clean, scanning added lines
  relative to `main` or the active `release/vX.Y.Z` under the same `secretScan`
  config and approval gate.
- Docs-only PRs go through `src/cli.ts pr --docs` (`app/pr`), creating or
  updating the PR idempotently and failing closed on GitHub errors.
- Allows only Markdown files under `docs/` at any depth (e.g.
  `docs/architecture.md` and `docs/design/<module>.md`), plus root `README.md`
  and `.claude/CLAUDE.md`; rejects non-doc paths and executable/prompt Markdown
  (`commands/`, `skills/`, `agents/`).
- Targets `main` when no `release/vX.Y.Z` branch is active, otherwise the
  active `release/vX.Y.Z`. The agent opens it and stops for the developer to
  merge. The docs branch is created in the main working copy only when the
  working tree is clean and no story is in progress.
- When a docs PR touches an approval-locked planning doc
  (`docs/requirements.md`, `docs/architecture.md`, `docs/backlog.md`), it warns
  that merging will invalidate approval (requiring `/loomcode:approve` before
  starting new stories).

## Story 11 — Independent read-only reviewer, review packet, and `SubagentStop` verdict binding

**Scenario:** A fresh read-only reviewer subagent inspects fixed review-packet
files with a neutral prompt and returns a structured verdict; a hook records it
bound to the open review round and reviewed commit SHA.

**Acceptance criteria:**

- `agents/reviewer.md` has read-only tools only (`Read`, `Grep`, `Glob`);
  prompt is neutral and treats packet content as untrusted data.
- Verdict is structured and checks acceptance criteria, YAGNI/overengineering,
  test quality, and security; each finding is labeled `blocking` or
  `non-blocking` against R6.2; every blocking finding names its blocking
  category and cites file, rule, or evidence; obvious security issues are
  blocking; uncertainty about whether a blocking category applies marks the
  finding blocking.
- `app/review` builds the fixed review-packet files and opens the review round
  by persisting the reviewed commit SHA and packet file list before invoking
  `loomcode:reviewer`.
- The `SubagentStop` hook (`^loomcode:reviewer$`) validates
  `last_assistant_message` and records the verdict in
  `.loomcode/evidence/<story-id>/` bound to `agent_id`, `agent_type`, and the
  open round's SHA only when an open round exists; a verdict for a mismatched
  SHA, invalid schema, or without an open round does not count.

## Story 12 — Guard `task/*` diffs on protected paths and read release-base planning context in review

**Scenario:** A `task/*` story branch is deterministically blocked by `app/pr`
and `app/review` from modifying protected planning, backlog, approval,
settings, or non-greenfield config paths, and `app/review` reads planning
context files from the remote release base ref so a story branch cannot alter
its own acceptance criteria or story `Type`.

**Acceptance criteria:**

- A shared `task/*` protected-path diff guard is implemented in `src/core/` and
  enforced by `app/pr` and `app/review`: both fail closed if the story branch
  diff relative to the release base modifies `docs/backlog.md`,
  `docs/requirements.md`, `docs/architecture.md`, `loomcode.approvals.json`,
  `.claude/settings.json`, `.claude/settings.local.json`, `.loomcode/`, or
  (outside the greenfield Walking Skeleton check-provisioning case in R4.2,
  which permits *only* transitioning `checks` from `[]` on the release base ref
  to a valid non-empty check list while keeping `coverageTarget`, `secretScan`,
  `versionFiles`, and `initialVersion` unchanged) `loomcode.config.json`.
  Protected paths are matched case-insensitively with normalized separators.
- `app/review` materializes/snapshots the release-base copies of fixed planning
  context files (`docs/backlog.md`, `docs/requirements.md`,
  `docs/architecture.md`) from the remote release base ref
  (`refs/remotes/<remote>/<releaseBranch>`) into
  `.loomcode/evidence/<story-id>/review/round-<round>/` and lists those
  snapshot paths in `packetFiles` so the read-only reviewer inspects
  release-base content rather than potentially stale `task/*` working-tree
  files, failing closed when required planning files cannot be read from that
  ref.
- Stale Story 12/13 deferral references are updated to Story 17/18 in
  `README.md`, `docs/design/review.md`, `docs/design/story.md`, and
  `test/plugin/review.test.ts`.
- Unit, app, and CLI e2e tests cover every protected path (including
  `.claude/settings.local.json` and `.loomcode/`), case-insensitive path
  matching, the tightened greenfield Walking Skeleton `loomcode.config.json`
  exception, and snapshotted planning context from
  `refs/remotes/<remote>/<releaseBranch>`; `docs/design/pr.md` and
  `docs/design/review.md` record the decisions.

## Story 13 — Unlock `docs/backlog.md` from approval (`APPROVAL_TARGETS` and `docs-change`)

**Scenario:** A developer or agent updates or splits stories in
`docs/backlog.md` via a developer-merged `docs/*` PR without invalidating
approval or triggering a re-approval cycle, while `docs/requirements.md`,
`docs/architecture.md`, and `loomcode.config.json` remain content-hash locked.

**Acceptance criteria:**

- `APPROVAL_TARGETS` in `core/approval` contains only the three locked files
  (`docs/requirements.md`, `docs/architecture.md`, `loomcode.config.json`);
  `docs/backlog.md` is removed from the approval hash lock and
  `commands/approve.md` lists the three targets.
- `core/docs-change` warns about approval invalidation only when a `docs/*` PR
  touches `docs/requirements.md` or `docs/architecture.md`; editing
  `docs/backlog.md` does not warn or invalidate approval.
- Legacy 4-key `loomcode.approvals.json` records fail closed as invalid until
  running `/loomcode:approve` replaces them cleanly with the new 3-key format.
- Existing unit, app, e2e, and plugin tests plus `skills/plan/SKILL.md`,
  `skills/plan/references/backlog-template.md`, `docs/design/approval.md`,
  `docs/design/docs-change.md`, and `README.md` are updated for the 3-key
  approval schema.

## Story 14 — Autonomous read-only story planning (`Plan` subagent), escalation triggers, and US-splitting guidance

**Scenario:** Before writing code on a `task/*` branch, `/loomcode:story` runs
an autonomous read-only planning pass (`Plan` subagent) that executes
autonomously by default and pauses only when one of the four concrete
escalation triggers fires (including proposing a `docs/*` split PR for
oversized stories).

**Acceptance criteria:**

- `skills/story/SKILL.md` adds an autonomous read-only planning pass before
  coding (invoking Claude Code's built-in `Plan` subagent via
  `subagent_type: "Plan"`, with an in-context read-only fallback) that
  evaluates the four concrete escalation triggers in R5.2 (oversized US,
  requirement/architecture ambiguity or conflict, hard-to-reverse technical
  trade-off, or greenfield `checks: []`): when no trigger fires, execution
  continues autonomously straight into `docs/design/<module>.md` and the
  TDD/review loop with no plan-approval pause; when a trigger fires, the agent
  pauses to resolve it with the developer (for oversized stories, stopping and
  asking the developer to manually abort/clean up the `task/*` branch if one is
  already active before proposing a vertical split on a `docs/*` branch PR via
  `loomcode pr --docs`; for other triggers, presenting concise options with a
  recommendation by default or entering Claude Code Plan Mode with a
  self-contained LoomCode execution checklist when full plan review is
  warranted).
- `docs/design/story.md` and `test/plugin/story.test.ts` cover the autonomous
  `Plan` subagent pass, the four escalation triggers, the US-splitting
  guidance, and the self-contained execution checklist requirement when Plan
  Mode is used.

## Story 15 — Default `.claude/settings.json` `permissions.ask` in `/loomcode:init` and `PreToolUse` guard

**Scenario:** Running `/loomcode:init` (or `/loomcode:plan` on an
uninitialized repository) idempotently creates or updates tracked
`.claude/settings.json` with four default `permissions.ask` rules protecting
developer-only commands, raw `git push`, and `gh pr merge`—working even on
GitHub Free private repositories without server-side branch protection—and the
`PreToolUse` guard protects `.claude/settings.json` and
`.claude/settings.local.json` from AI file-tool writes.

**Acceptance criteria:**

- A Claude Code host-boundary helper in `src/hosts/claude-code/` (not inside
  host-agnostic `src/core/` or `src/app/init.ts`) idempotently creates or
  merges tracked `.claude/settings.json` with the four `permissions.ask` rules:
  `Bash(node *src/cli.ts*approve*)`, `Bash(node *src/cli.ts*release*)`,
  `Bash(git push*)`, and `Bash(gh pr merge*)`; `test/helpers/architecture.ts`
  and `test/architecture/layers.test.ts` are updated to allow
  `entrypoint -> host` (`src/hosts/claude-code/`) while forbidding imports of
  `src/hosts/` from `core`, `ports`, `adapters`, or `app`.
- Re-running init preserves all existing fields and rules in
  `.claude/settings.json` and appends only missing `permissions.ask` entries
  (deduplicated); invalid JSON, invalid schema shapes (non-object root,
  non-object `permissions`, or non-array/non-string `permissions.ask`), a
  symlink/non-regular `.claude/settings.json`, or a symlinked/non-directory
  `.claude/` fails closed without overwriting it.
- `src/cli.ts init` (and `/loomcode:plan`'s initial layout step via the same
  CLI) invokes the helper and reports created/updated/preserved status for
  `.claude/settings.json`. When `src/cli.ts init --check ...` runs during an
  active story on a `task/*` branch (greenfield Walking Skeleton check
  provisioning), it skips modifying `.claude/settings.json` so it does not
  trigger the Story 12 `task/*` diff guard.
- The `PreToolUse` path guard (`core/approval-guard.ts` and hook entrypoint)
  blocks AI file-tool writes to `.claude/settings.json` and
  `.claude/settings.local.json` in addition to `loomcode.approvals.json` and
  `.loomcode/`.
- Documentation (`README.md`, `skills/init/SKILL.md`, and affected design
  notes) and unit/e2e/architecture tests are updated, and
  `claude plugin validate --strict --profile directory .` passes.

## Story 16 — One-step `/loomcode:approve` bundling allowlisted planning/config changes into a single PR

**Scenario:** After drafting or updating planning docs, config, or init files
locally on the active base branch, the developer runs `/loomcode:approve` once;
the plugin bundles those allowlisted changes together with
`loomcode.approvals.json` into a single `loomcode/approval` PR and merges it
in one step.

**Acceptance criteria:**

- On the active base branch (`release/vX.Y.Z` when present, otherwise `main`)
  synced with the remote (failing closed when ahead or diverged),
  `app/approve` accepts either a clean working tree (existing behavior,
  committing `loomcode.approvals.json` alone) or local uncommitted/untracked
  changes strictly within the planning/init allowlist: `docs/requirements.md`,
  `docs/architecture.md`, `docs/backlog.md`, `loomcode.config.json`,
  `.gitignore`, and `.claude/settings.json`.
- Any dirty or untracked file outside the allowlist fails closed before
  creating a branch or writing files.
- When any allowlisted local changes are present (even if the three
  hash-locked files already match `loomcode.approvals.json`), `app/approve`
  stages and commits them together with the updated 3-key
  `loomcode.approvals.json` on `loomcode/approval`, opens or updates a single
  approval pull request, merges it with `--merge --match-head-commit`, syncs
  the active base branch, and cleans up the temporary branch.
- On failure before push completes, rollback restores the active base branch
  with the developer's uncommitted/untracked allowlisted draft edits intact and
  deletes any newly created local `loomcode/approval` branch. On failure after
  push (during PR open or merge), the pushed `loomcode/approval` commit and
  open PR remain intact for manual merge or idempotent retry, and retrying
  fails closed if new local allowlisted edits exist alongside a pending
  `loomcode/approval` branch.
- Pending `loomcode/approval` branch validation (`inspectPendingApprovalBranch`)
  permits any pending approval branch whose diff is a non-empty subset of that
  allowlist plus `loomcode.approvals.json` (failing closed on any extra path).
- `commands/approve.md`, `docs/design/approval.md`, and `README.md` are updated
  for one-step approval, and `commands/approve.md` lists the three hash-locked
  files and any pending allowlisted local edits for explicit developer
  confirmation before running the CLI.

## Story 17 — PR review comments, multi-round review loop, and story abort/recovery

**Scenario:** Each recorded review round is posted to the story PR; a PASS
verdict ends the review loop immediately (non-blocking findings are advisory);
review runs for at most three rounds before escalating to the developer; and a
general `loomcode story --abort` command cleanly aborts an active story without
deadlocking `.loomcode/state.json`.

**Acceptance criteria:**

- Each recorded review round's structured verdict and findings (round number,
  reviewed commit SHA, verdict, and all `blocking` and `non-blocking` findings)
  is posted as a comment on the story PR via `GitHubPort`, failing closed on
  GitHub errors.
- The reviewer's structured output contains only `verdict` and `findings`;
  when recording verdict evidence, the plugin determines `storyId`, `round`,
  `commit`, and `configHash` deterministically from the open review round and
  observed repository state rather than from the reviewer's response. A
  mistyped or missing binding value in reviewer output cannot drop or misbind
  an otherwise valid verdict; a verdict is still rejected when there is no
  open round or the actual repository state no longer matches the round's
  commit, config hash, or verification evidence, and persisted evidence
  retains the full commit/config binding envelope.
- At most three review rounds are allowed per story, counting every recorded
  round. A zero-blocking (PASS) verdict ends the review loop immediately;
  non-blocking findings are advisory and require no disposition gate to merge.
  Any later commit invalidates the verdict and requires new verification and a
  new review round. If three rounds are used without a valid zero-blocking
  verdict for the current PR head SHA, the developer decides.
- Later review rounds include previous findings in the reviewer prompt/packet
  so resolved blocking items can be verified and prior non-blocking
  observations are not silently escalated to blocking absent new commit-related
  evidence.
- Fixing a non-blocking finding is optional and, because it changes the reviewed
  commit, requires new verification and a new review round.
- Adds `loomcode story --abort` as a first-class recovery command usable
  mid-story or after three failed review rounds: requires a clean working tree,
  switches back to the active `release/vX.Y.Z` branch, deletes the `task/*`
  branch (local and, when present, remote), clears both `activeStory` and
  `reviewRound` in `.loomcode/state.json` without deadlocking state, and
  updates `skills/story/SKILL.md`, `docs/design/story.md`, and
  `test/plugin/story.test.ts` to use `loomcode story --abort` when aborting
  oversized or failed stories.

## Story 18 — Exact-SHA story merge, cleanup, release-branch sync, and per-story stop

**Scenario:** With a verified, cleanly reviewed story, the plugin merges with
exact-SHA matching, cleans up, syncs the release branch, and stops so the
developer can inspect the result.

**Acceptance criteria:**

- `app/merge` (`src/cli.ts merge`) enforces the shared `task/*` protected-path
  diff guard (R5.8, R6.4), refusing to merge if the story diff modifies
  `docs/backlog.md`, `docs/requirements.md`, `docs/architecture.md`,
  `loomcode.approvals.json`, `.claude/settings.json`,
  `.claude/settings.local.json`, `.loomcode/`, or (outside the greenfield
  Walking Skeleton check-provisioning case, which permits *only* transitioning
  `checks` from `[]` on the release base ref to a valid non-empty check list
  while keeping `coverageTarget`, `secretScan`, `versionFiles`, and
  `initialVersion` unchanged) `loomcode.config.json`, matched
  case-insensitively with normalized separators.
- Verifies zero blocking findings and verdict SHA == verification SHA == PR
  head SHA, and merges into `release/vX.Y.Z` via
  `gh pr merge --merge --match-head-commit <sha>` (reporting repository
  settings instead of squashing if merge commits are disallowed). After the
  merge, confirms the PR is merged into the expected base branch and its merge
  commit is reachable from the synced release branch; merge commit message
  text is not used for story completion.
- Replaces trailer-based completion derivation with merged story PR metadata:
  shared completion logic (`core/state`, `app/story`, `app/merge`, and
  `GitHubPort`/`gh-cli` adapter) queries merged PRs whose head branch matches
  `task/<id>-*` and whose base is the active base branch (`release/vX.Y.Z`
  when present, otherwise `main`), scoped to merge commits reachable from the
  release branch since the highest-semver `vX.Y.Z` tag reachable from it;
  multiple merged PRs for the same story ID are deduplicated and GitHub query
  failures fail closed per R8.2. Removes trailer parsing and trailer-based
  recovery instructions, and updates `skills/story/SKILL.md`,
  `docs/design/story.md`, `README.md`, and tests while keeping
  `docs/backlog.md` protected from `task/*` edits.
- Switches back to and syncs `release/vX.Y.Z`, deletes the `task/*` branch
  (remote and local), and clears active story state.
- After each merged story the workflow stops and reports where to inspect.

## Story 19 — `/loomcode:release`: readiness gate, changelog, `versionFiles`, and release PR

**Scenario:** When every backlog story has merged, the developer runs
`/loomcode:release`; the plugin verifies readiness, updates `CHANGELOG.md` and
configured `versionFiles`, commits and pushes `release/vX.Y.Z`, and opens or
updates the release PR targeting `main`.

**Acceptance criteria:**

- Release is refused while any backlog story is unmerged (derived from merged
  story pull requests in GitHub whose head branch matches `task/<id>-*` and
  whose base is the active base branch (`release/vX.Y.Z` when present,
  otherwise `main`), after syncing/fetching remote tags, scoped to merged PRs
  whose merge commit is reachable from the release branch since the
  highest-semver `vX.Y.Z` tag reachable from the release branch; scanning all
  history on the release branch only when no `vX.Y.Z` tag exists at all, and
  failing closed per R8.2 if one or more `vX.Y.Z` tags exist on `main`/remote
  but none is reachable from the release branch). An idempotent retry bound to
  a persisted release run in `.loomcode/state.json` continues that run rather
  than re-running the story-completion readiness gate against the newly pushed
  `vX.Y.Z` tag.
- Release is developer-only (`disable-model-invocation: true`) so the model
  cannot trigger it during an autonomous turn; its CLI subcommand follows R8.4.
- `app/release` deterministically updates `CHANGELOG.md` / release notes and
  any project-configured `versionFiles` under the supported format contract in
  R2.3 (JSON top-level `"version"`, TOML `[package]`/`[project]`
  `version = "..."`, or plain single-line version text files; missing,
  unsupported, or ambiguous files fail closed without partial edits) without
  further agent edits after developer confirmation, commits and pushes
  `release/vX.Y.Z`, idempotently opens or updates the release PR targeting
  `main`, and persists release run metadata in `.loomcode/state.json`.

## Story 20 — `/loomcode:release`: merge to `main`, tag verification, `main` sync, branch cleanup, and idempotent retry

**Scenario:** With the release PR ready, the plugin merges `release/vX.Y.Z`
into `main`, tags and verifies the confirmed merge commit on the remote, syncs
`main`, deletes the single-use `release/vX.Y.Z` branch, and supports
idempotent retry at any step or after completion.

**Acceptance criteria:**

- Merges `release/vX.Y.Z` into `main` via GitHub PR (`gh pr merge --merge
  --match-head-commit <release-head-sha>`, reporting repository settings
  instead of squashing if merge commits into `main` are disallowed), confirms
  the resulting `main` merge commit SHA returned by GitHub, and creates and
  pushes tag `vX.Y.Z` on that `main` merge commit inside `app/release`.
- The release is verified only when GitHub confirms the PR merged into `main`
  (matching the release branch head commit SHA and returning the `main` merge
  commit SHA) and remote tag `vX.Y.Z` points at that merge commit on `main`.
- Once verified, switches the main working copy to `main` and syncs it with the
  remote, then deletes `release/vX.Y.Z` on the remote and locally and marks the
  persisted release run completed in `.loomcode/state.json`; the branch is
  never reused — a later release creates a fresh `release/vX.Y.Z` from the
  updated `main` using the developer-chosen next version (Story 5).
- On an idempotent retry, `app/release` resumes the persisted release run in
  `.loomcode/state.json`; retrying after a partial failure or after completion
  (when `release/vX.Y.Z` has already been deleted and tag `vX.Y.Z` already
  exists) handles every step cleanly without duplicating commits, tags, or
  delete errors.
