# LoomCode v0.1.0 Backlog

Status: Draft — pending developer approval

Stories are ordered, vertical, and each delivers one observable result the
developer can verify right after its PR merges. Every story targets
`release/v0.1.0`. Requirement references map to `docs/requirements.md`;
"[plugin]" and "[target]" echo the requirement scope defined there (plugin =
LoomCode itself, target = any project LoomCode is used on).

| # | Story | Type | Requirements |
| --- | --- | --- | --- |
| 1 | Walking Skeleton: loadable plugin, project docs and license, fail-closed `main` push guard | behavior | R1.1–R1.5, R8.1, R8.4 |
| 2 | `/loomcode:init`: project layout and config | behavior | R2.1, R2.3, R2.4 |
| 3 | `/loomcode:init`: scaffold standard checks and secret-scan default | behavior | R2.2, R2.5, R5.7 |
| 4 | Protected files and nested-Claude guardrails | behavior | R4.3, R8.2, R8.5 |
| 5 | `/loomcode:plan`: clarified requirements, thin architecture, backlog | behavior | R3.1–R3.3 |
| 6 | `/loomcode:approve`: content-hash approval and invalidation | behavior | R4.1, R4.2, R8.3 |
| 7 | `/loomcode:story`: isolated worktree, `task/*` branch, serial state | behavior | R5.1 |
| 8 | Story TDD loop: red test evidence and verification bound to SHA | behavior | R5.2–R5.6, R8.4, R8.5 |
| 9 | Pre-push secret scan | behavior | R5.7 |
| 10 | Idempotent PR open/update with implementation notes, evidence and docs-only PRs | behavior | R5.8, R5.9 |
| 11 | Independent read-only reviewer and `SubagentStop` verdict binding | behavior | R6.1–R6.3 |
| 12 | Review rounds, exact-SHA merge, cleanup and per-story stop | behavior | R6.4, R6.5 |
| 13 | `/loomcode:release`: changelog, merge to `main`, tag, delete release branch, idempotent retry | behavior | R7.1–R7.5 |

## Story 1 — Walking Skeleton: loadable plugin, project docs and license, fail-closed `main` push guard

**Scenario:** The developer loads the plugin from the repository and Claude
Code's `Bash` tool attempts a direct push, merge, tag, force-push or deletion
on `main`; the plugin denies it, and allows ordinary commands.

**Acceptance criteria:**

- The repository exposes itself as a plugin and a marketplace; loading it with
  `claude --plugin-dir .` makes the plugin active.
- The repository root contains `README.md` (what LoomCode is, install, command
  overview), `CLAUDE.md` (repository layout, conventions, verification
  commands) and an MIT `LICENSE`.
- `PreToolUse` on `Bash` inspects the command; direct push, merge, tag,
  force-push or deletion targeting `main` is denied with a reason.
- Any hook error, malformed input or timeout denies the tool call (fail
  closed).
- Ordinary commands and pushes to non-`main` branches are allowed.
- Automated tests cover the hook decision table and the installed hook
  entrypoint, run with `node --test` on Node >= 24 with no build step and no
  runtime dependencies.
- `plugin.json` / `marketplace.json` are valid per Claude Code conventions.

**Bootstrap note:** Until stories 4 and 6 exist, this story's own gate evidence
is recorded manually per R9.1.

## Story 2 — `/loomcode:init`: project layout and config

**Scenario:** The developer runs `/loomcode:init` in a Git repo with a GitHub
remote; LoomCode creates `loomcode.config.json` and `.loomcode/` and reports
the created layout.

**Acceptance criteria:**

- Creates `loomcode.config.json` with defaults: coverage target 90, secret
  scan on, check commands, release version start `v0.1.0`.
- Creates `.loomcode/` state/evidence structure.
- Re-running is safe and never overwrites existing config or evidence.
- Fails clearly when the directory is not a Git repository or has no GitHub
  remote.

## Story 3 — `/loomcode:init`: scaffold standard checks and secret-scan default

**Scenario:** After init in a fresh repository, the developer can run the
configured test check and see it pass, and the config lists at least one test
check.

**Acceptance criteria:**

- Detects the project stack and scaffolds at least one working test check plus
  matching lint/format/typecheck checks from a stack recipe table (for example
  Node/TypeScript, Rust, Swift, Python, Go), without LoomCode itself depending
  on those toolchains. Unrecognized stacks fall back to developer-provided
  check commands.
- Every check command is recorded in `loomcode.config.json` as a named shell
  command with a kind and runs with a non-zero exit on failure. Any test or
  static-analysis framework is accepted; checks are not tied to `node:test` or
  any LoomCode-specific tooling.
- Config records the default-on pre-push secret-scan setting.
- Tests use fixture target projects in at least one non-JavaScript language
  (for example a Rust and a Swift fixture) to prove no Node/TypeScript
  assumption in the init path.

## Story 4 — Protected files and nested-Claude guardrails

**Scenario:** Claude attempts to edit `loomcode.config.json`, `.loomcode/**`
state/evidence, or the plugin's own installed files, or to run a nested
`claude` process; the action is denied.

**Acceptance criteria:**

- `PreToolUse` denies edits to the gate configuration, LoomCode state and
  evidence, and plugin files across file-writing tools and shell commands.
- `PreToolUse` denies shell commands that spawn a nested `claude` invocation.
- Denials include a clear reason; errors fail closed.
- Tests cover each protected path class and the nested-`claude` matcher.

## Story 5 — `/loomcode:plan`: clarified requirements, thin architecture, backlog

**Scenario:** The developer runs `/loomcode:plan` with an idea; the AI inspects
the repo, asks prerequisite-first questions with recommendations, and writes
draft `docs/requirements.md`, `docs/architecture.md` and `docs/backlog.md`.

**Acceptance criteria:**

- Skill guides prerequisite-first, recommendation-per-item clarification.
- Drafts follow the structure in the plugin's document templates: requirements
  with observable acceptance criteria, thin architecture fixing only
  hard-to-reverse constraints, backlog starting with a Walking Skeleton.
- Planning never approves its own output.

## Story 6 — `/loomcode:approve`: content-hash approval and invalidation

**Scenario:** The developer runs `/loomcode:approve`; the plugin records the
hashes of the planning docs and config. Editing any approved file blocks
starting a new story until re-approval.

**Acceptance criteria:**

- Approval is developer-only; the AI cannot invoke it.
- Records content hashes (e.g. SHA-256) of `docs/requirements.md`,
  `docs/architecture.md`, `docs/backlog.md`, `loomcode.config.json` in
  `.loomcode/`.
- A gate check used by story start reports invalidation when any approved file
  drifts.
- Re-approving over a changed file replaces the recorded hashes.

## Story 7 — `/loomcode:story`: isolated worktree, `task/*` branch, serial state

**Scenario:** The developer runs `/loomcode:story`; the next uncompleted
backlog story starts in a dedicated worktree and `task/*` branch targeting
`release/vX.Y.Z`, and only one story runs at a time.

**Acceptance criteria:**

- Creates/updates `release/vX.Y.Z` and a `task/<id>-<slug>` branch in a
  separate worktree under `.loomcode/`.
- Refuses to start when approval is invalid, a story is already in progress, or
  requirements are malformed.
- Records the active story and branch in `.loomcode/` state.

## Story 8 — Story TDD loop: red test evidence and verification bound to SHA

**Scenario:** Inside a story, the AI records a failing test first, implements
until green, refactors, and the plugin runs the configured checks on a clean
worktree, recording evidence bound to commit SHA and config hash.

**Acceptance criteria:**

- Skill enforces red → green → mandatory refactor and records module-level
  decisions in `docs/design/<module>.md`.
- `behavior` stories require at least one recorded failing-test check before
  implementation; `docs` and `refactor` stories are exempt.
- Verification is executed by the plugin (not AI-reported) and its evidence
  records commit SHA and config hash.
- Missing checks, failed checks or corrupted evidence stop the story.

## Story 9 — Pre-push secret scan

**Scenario:** Before pushing a story branch, the plugin scans the diff for
secrets; when one is found the push is blocked.

**Acceptance criteria:**

- Default on; disabling is possible in the config.
- Scans added lines for common secret patterns and reports file/line without
  echoing the full secret.
- Non-zero exit / blocked push on detection; clean diff passes.

## Story 10 — Idempotent PR open/update with implementation notes, evidence and docs-only PRs

**Scenario:** After verification and scan pass, the plugin opens or updates
the story PR with concise implementation notes and evidence. Separately, a
docs-only branch opens a docs PR without story worktree, evidence or review.

**Acceptance criteria:**

- Creates the PR once; re-running updates the same PR instead of creating a
  duplicate.
- PR body includes implementation notes, acceptance criteria mapping and
  verification evidence (commit SHA + config hash).
- Fails closed on GitHub errors.
- A diff limited to `docs/**`, `README.md` and `CLAUDE.md` opens a docs PR
  without a release branch, worktree, evidence or review round: it targets
  `main` when no release branch is active, otherwise the active
  `release/vX.Y.Z`. The agent opens it but does not merge it.
- When a docs PR touches an approval-locked planning doc, it reports approval
  invalidated.

## Story 11 — Independent read-only reviewer and `SubagentStop` verdict binding

**Scenario:** A fresh read-only reviewer subagent inspects fixed review-packet
files with a neutral prompt and returns a structured verdict; a hook records it
bound to the reviewed commit SHA.

**Acceptance criteria:**

- Reviewer agent has read-only tools only; prompt is neutral and treats packet
  content as untrusted data.
- Verdict is structured and checks acceptance criteria, YAGNI/overengineering,
  test quality and security; each finding is labeled `blocking` or
  `non-blocking` against the definitions in R6.2; obvious security issues are
  blocking; uncertainty marks a finding blocking.
- `SubagentStop` hook records the verdict with commit SHA; a verdict for a
  mismatched SHA does not count.

## Story 12 — Review rounds, exact-SHA merge, cleanup and per-story stop

**Scenario:** With a verified, cleanly reviewed story, the plugin merges with
exact-SHA matching, cleans up, syncs the release branch, and stops so the
developer can inspect the result.

**Acceptance criteria:**

- At most three rounds; with blocking findings after three rounds the developer
  decides.
- Merge uses `--match-head-commit`; worktree and `task/*` branch are removed;
  `release/vX.Y.Z` is synced after merge.
- After each merged story the workflow stops and reports where to inspect.

## Story 13 — `/loomcode:release`: changelog, merge to `main`, tag, delete release branch, idempotent retry

**Scenario:** When every backlog story has merged, the developer runs
`/loomcode:release`; the plugin updates release notes / `CHANGELOG.md`, merges
`release/vX.Y.Z` into `main`, tags that merge commit `vX.Y.Z` on `main`, and
deletes the single-use `release/vX.Y.Z` branch.

**Acceptance criteria:**

- Release is refused while any backlog story is unmerged.
- Release is developer-only and bound to release branch HEAD SHA; the tag is
  created by this authorized plugin path, while raw agent tag commands on
  `main` remain blocked by `PreToolUse`.
- Merges `release/vX.Y.Z` into `main`, then creates tag `vX.Y.Z` on the `main`
  merge commit only after GitHub confirms the merge.
- Deletes `release/vX.Y.Z` on the remote and locally after the release is
  verified; the branch is never reused — a later release creates a fresh
  `release/vX.Y.Z` from the updated `main`.
- Retrying after a partial failure completes without duplicating commits, tags
  or delete errors (already-deleted branch is treated as done).
