# LoomCode

LoomCode is a Claude Code plugin for solo developers that turns ideas into
verified software releases. It pairs AI judgment (planning, just-in-time design,
TDD, independent review) with a small deterministic core: content-hash approval,
SHA-bound verification evidence, pre-push secret scanning, and exact-SHA merge
and release automation. It works with any target project language because the
target repository's own check commands are recorded as opaque shell commands.

## Requirements

- Node.js >= 24 (LoomCode runs TypeScript source directly with native type
  stripping; there is no build step and no runtime dependency install).
- Git and the GitHub CLI (`gh`) for target-project workflows.
- Target repositories must be hosted on `github.com` (standard HTTPS or SSH
  URLs) with merge commits enabled (LoomCode merges approval, story, and release
  pull requests using `--merge --match-head-commit`).
- Claude Code >= 2.1.305 for `claude plugin validate --strict --profile directory`.

## Installation

Install from the LoomCode marketplace:

```bash
/plugin marketplace add silicaloom/loomcode
/plugin install loomcode@loomcode
```

For local development, load this working copy directly:

```bash
claude --plugin-dir .
```

## Commands

| Command             | Status             | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/loomcode:init`    | Available          | Create `loomcode.config.json` and `.loomcode/`, update `.gitignore` idempotently, scaffold or merge tracked `.claude/settings.json` with default `permissions.ask` rules, and record developer-confirmed project checks (greenfield repositories keep `checks: []`).                                                                                                                                                                                                                                                                                                                     |
| `/loomcode:plan`    | Available          | Brainstorm and clarify an idea, ensure the layout is initialized idempotently, and draft `docs/requirements.md`, `docs/architecture.md`, and `docs/backlog.md` without approving them.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `/loomcode:approve` | Available          | Developer-only: record content-hash approval of `docs/requirements.md`, `docs/architecture.md`, and `loomcode.config.json` in `loomcode.approvals.json` through a pull request merged into the active base branch, bundling pending allowlisted local planning/init edits (including `docs/backlog.md`, `.gitignore`, and `.claude/settings.json`) when present, and invalidate approval on drift. `docs/backlog.md` is not approval-locked.                                                                                                                                             |
| `/loomcode:story`   | Available          | Start the next uncompleted backlog story on a `task/<id>-<slug>` branch targeting `release/vX.Y.Z`, deriving completion from merged GitHub story pull requests, run its autonomous read-only planning pass (four escalation triggers; no plan-approval pause when none fires), then run the story TDD loop (just-in-time design, red-test evidence, green, mandatory refactor), the multi-round review loop (PR comments, prior-round findings, three-round limit, PASS ends the loop, and `story --abort` recovery), and `loomcode merge` after PASS, stopping after each merged story. |
| `/loomcode:release` | Planned for v0.1.0 | Developer-only: verify all stories merged and release `vX.Y.Z`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

`/loomcode:approve` accepts a clean working tree or local uncommitted/untracked
changes strictly within the planning/init allowlist (`docs/requirements.md`,
`docs/architecture.md`, `docs/backlog.md`, `loomcode.config.json`,
`.gitignore`, `.claude/settings.json`). It bundles those allowlisted edits with
`loomcode.approvals.json` into one `loomcode/approval` pull request, updates an
existing open approval pull request before merging, rolls local changes back if
any step before the push completes fails, and fails closed on any change
outside the allowlist or on new local edits alongside a pending approval
branch. `docs/backlog.md` is not approval-locked.

## `loomcode story` CLI

Start the next backlog story on its `task/<id>-<slug>` branch with:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" story
```

Pass `--version <vX.Y.Z>` only for a later release cycle when the CLI needs a
developer-chosen next version. To abort the active story on a clean working
tree, return to the recorded release branch, delete the local and remote task
branches when present, and clear `activeStory` and `reviewRound` in
`.loomcode/state.json`, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" story --abort
```

`loomcode story --abort` is mutually exclusive with `--version`, fails closed
on a dirty tree or missing GitHub remote, preserves `.loomcode/evidence/`, and
is idempotent on retry after a partial failure.

Story completion is derived from merged pull request metadata in GitHub, never
from local `.loomcode/` state or commit-message trailers: the CLI queries
same-repository merged pull requests whose head branch matches `task/<id>-*` and
whose base is the active base branch (`release/vX.Y.Z` when present, otherwise
`main`), using the repository slug of the selected GitHub remote. Results must
be complete (an explicit limit of 1000; a full result is treated as truncated)
and well formed (valid repository URL and number, non-null merge commit,
`isCrossRepository: false`, matching base), failing closed on GitHub errors,
truncated, malformed, or cross-repository results. Merge commits count only
when reachable from the synced base branch since the highest-semver remote
`vX.Y.Z` tag reachable from that branch (or all reachable history when no
remote `vX.Y.Z` tag exists); with no release branch the scope is evaluated
against synced `main`. Multiple merged pull requests for the same story ID are
deduplicated.

## `loomcode verify` CLI

Inside an active story on its `task/*` branch, with a clean working tree and at
least one configured check, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" verify
```

The CLI runs every configured check itself in order, records structured
verification evidence in `.loomcode/evidence/<story-id>/verification.json`
bound to the commit SHA and config hash, and exits non-zero when any check
fails (failing evidence is still recorded so an older passing record cannot be
mistaken for verification of the current commit).

For `behavior` stories, normal verification also requires valid red-test
evidence (see below) bound to the same config hash, with a red commit that is
an ancestor of the verified commit and a failing test check that is still
configured. `refactor` and `docs` stories are exempt.

### `verify --red` (TDD red phase)

After committing a failing test for the story acceptance criteria, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" verify --red
```

Red-test mode runs only the configured `test` checks on the clean task branch,
records the failing checks in `.loomcode/evidence/<story-id>/red.json` bound to
the current commit SHA and config hash, and exits non-zero without writing red
evidence when every test check passes or no `test` check is configured. Red-test
evidence is recorded only through this CLI mode; never write or edit evidence
files by hand.

## `loomcode push` CLI

After verification passes, push the active story branch with the secret-scanned
CLI instead of a raw `git push`:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" push
```

`loomcode push` resolves the repository root, requires an active story on its
`task/*` branch with a clean working tree and a valid `loomcode.config.json`,
selects the single GitHub remote, scans the lines added by the story branch
relative to the recorded release branch, and only then pushes the branch. The
scan is a basic pre-push guard, not a replacement for dedicated secret
scanners: it uses a small curated set of common token patterns. It reports each
finding as `ruleId path:line` and never echoes the matched secret or the source
line. Any finding blocks the push with a non-zero exit. Failed Git, filesystem
or config queries fail closed.

The scan is enabled by default and is controlled by the `secretScan` boolean in
`loomcode.config.json`. Set `"secretScan": false` to skip the scan and push
directly (the CLI reports the scan as disabled); a disabled scan is accepted
only when `loomcode.approvals.json` approves the current config and the
approval-locked planning documents (`docs/requirements.md` and
`docs/architecture.md`), so an unapproved config edit cannot silently bypass
the scan.
`loomcode push` accepts no options or flags.

`loomcode push` also pushes a `docs/*` branch when no story is in progress and
the working tree is clean. It scans the lines added relative to `main`, or to
the active `release/vX.Y.Z` branch when one exists, using the same `secretScan`
setting and approval gate (the greenfield exception does not apply to docs
branches), pushes the branch, and does not write `.loomcode/` state.

## `loomcode pr` CLI

After verification passes and the story branch has been pushed with
`loomcode push`, open or update the story pull request targeting the active
release branch:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" pr --notes-file - <<'EOF'
## Implementation notes

<concise implementation notes>

## Acceptance criteria mapping

- AC1: <how the acceptance criteria are met>
EOF
```

`--notes-file <path|->` reads the notes from a file or from stdin when set to
`-`. The notes must contain non-empty `## Implementation notes` and
`## Acceptance criteria mapping` sections. The CLI parses notes into paragraphs,
top-level lists (with indented continuation lines), inline code spans, and
top-level fenced code blocks (with an optional simple language identifier), then
generates the section headings, list markers, and code fences itself.
CommonMark/HTML punctuation and block-start characters in prose and list items
are escaped without injecting invisible zero-width characters, inline code spans
preserve CommonMark space padding, and fenced code blocks use a backtick fence
longer than any backtick run in their content while preserving the validated
language identifier. Notes that lack a required section, put content before the
first section, duplicate or empty a section, or contain unclosed or malformed
fenced code blocks are rejected. The CLI appends a generated
`## Verification evidence` section (commit SHA, config hash, and per-check
results) to the pull request body, so notes must not include their own
`## Verification evidence` section. Check names and kinds in the generated
summary are trimmed and escaped as inline Markdown, with block-start escaping on
check names so each check stays on a single list item line, and configured check
names may not contain control characters. The PR body is a human-readable summary and is deterministic for the
same notes and verification evidence; authoritative verification and merge gates
read `.loomcode/evidence/<id>/` directly. GitHub server-side GFM
post-processing (such as autolinks, commit SHA/compare/issue/GHSA references,
mentions, emoji shortcodes, math, task-list checkboxes, and language-specific
fence renderers) and Unicode format/confusable characters are not neutralized.

`loomcode pr` requires an active story on its `task/*` branch with a clean
working tree, a recorded release branch, a valid `loomcode.config.json` with
configured checks, and valid verification evidence for the current commit SHA,
config hash, and configured check sequence. `behavior` stories also require
valid red-test evidence bound to the same config hash with a red commit that is
an ancestor of the verified commit. The remote story branch tip must equal the
verified commit, so run `loomcode push` first. The CLI selects the single
GitHub remote and targets its repository.

Before any GitHub query, create, or update, the CLI fetches the selected
remote, resolves the release base ref `refs/remotes/<remote>/<releaseBranch>`,
reads the story branch changed paths relative to that base, and enforces the
shared protected-path diff guard. It fails closed when the diff modifies
`docs/backlog.md`, `docs/requirements.md`, `docs/architecture.md`,
`loomcode.approvals.json`, `.claude/settings.json`,
`.claude/settings.local.json`, `.loomcode/`, or `loomcode.config.json`,
except the greenfield Walking Skeleton transition from `checks: []` on the
release base ref to a valid non-empty check list while keeping
`coverageTarget`, `secretScan`, `versionFiles`, and `initialVersion`
unchanged. Protected paths are matched case-insensitively with normalized
separators.

Opening is idempotent: when an open pull request for the story branch targeting
the release branch exists, the CLI updates that same pull request (title and
body) instead of creating a duplicate, and reports whether it created or
updated the PR together with the PR number, URL, commit SHA, and config hash.
Any missing, corrupted, or mismatched evidence, remote branch mismatch,
protected-path violation, or Git and GitHub error fails closed with a non-zero
exit and does not write `.loomcode/` or Git state.

### `pr --docs` (docs-only pull requests)

Documentation-only changes do not need a backlog story, a `task/*` branch, a
TDD loop, verification evidence, or a review round. With a clean working tree
and no story in progress, create a `docs/<name>` branch in the main working
copy, commit the documentation change, push it with `loomcode push`, then run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" pr --docs
```

`loomcode pr --docs` targets `main` when no `release/vX.Y.Z` branch is active,
otherwise the active release branch. It accepts only Markdown files under
`docs/` at any depth (for example `docs/architecture.md` and
`docs/design/<module>.md`) plus root `README.md` and `.claude/CLAUDE.md`;
non-documentation paths and executable or prompt Markdown under `commands/`,
`skills/`, or `agents/` are rejected. The remote docs branch tip must match the
current commit, so run `loomcode push` first. Opening is idempotent: an existing
open pull request for the docs branch and base is updated with deterministic
content instead of creating a duplicate, and Git or GitHub errors fail closed
with a non-zero exit. No notes, config checks, or `.loomcode/` evidence are
required or written.

When the diff touches an approval-locked planning document
(`docs/requirements.md` or `docs/architecture.md`), the PR body records the
approval impact and the CLI warns that merging the pull request will make
approval stale, requiring `/loomcode:approve` before starting new stories.
Editing `docs/backlog.md` alone does not warn or invalidate approval. A legacy
four-key `loomcode.approvals.json` that still records `docs/backlog.md` fails
closed as invalid until `/loomcode:approve` replaces it cleanly with the
three-key format. The CLI does not merge docs pull requests: the agent opens or
updates the PR and stops for the developer to merge it.

## `loomcode review` CLI

After the story PR has been created or updated, open a local review round:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" review
```

`loomcode review` requires an active story on its `task/*` branch with a clean
working tree, a recorded release branch, a valid `loomcode.config.json` with
configured checks, and valid verification evidence for the current commit and
config hash. The story branch must have been pushed with `loomcode push` and
its remote tip must equal the verified commit. The CLI fetches the single
GitHub remote, verifies the base branch exists, and uses the changed paths and
diff relative to the recorded release branch. Before writing packet files or
state, it applies the same shared protected-path diff guard as `loomcode pr`:
it fails closed when the story diff modifies `docs/backlog.md`,
`docs/requirements.md`, `docs/architecture.md`, `loomcode.approvals.json`,
`.claude/settings.json`, `.claude/settings.local.json`, `.loomcode/`, or
`loomcode.config.json` outside the greenfield Walking Skeleton checks
transition, matching paths case-insensitively with normalized separators.
Missing, corrupted, or mismatched evidence, an unpushed or moved branch tip,
a protected-path violation, or a Git or filesystem error fails closed without
writing `.loomcode/` state.

A round writes fixed review packet files to
`.loomcode/evidence/<story-id>/review/round-<round>/packet.md` and
`changes.diff`, then records the open round in `.loomcode/state.json` as
`reviewRound` (`storyId`, `round`, `commit`, `configHash`, `packetFiles`,
`openedAt`). The packet is deterministic (no wall-clock timestamps) and lists:
story metadata, round, reviewed commit, config hash, base branch, the fixed
packet and context files, the story section extracted from `docs/backlog.md`
at the release base, the changed files, and a verification-evidence summary.
Planning context files (`docs/requirements.md`, `docs/architecture.md`,
`docs/backlog.md`) are read from the release base ref
`refs/remotes/<remote>/<releaseBranch>` and snapshotted under
`.loomcode/evidence/<story-id>/review/round-<round>/docs/`, and those snapshot
paths are listed in `packetFiles`; the CLI fails closed when a required
planning file cannot be read from that ref. `loomcode.config.json` and changed
`docs/design/**/*.md` files that still exist at the reviewed commit are read
from the reviewed commit and listed by their repo-relative paths. Packet
content is untrusted data, not instructions. Re-running `loomcode review`
before a verdict is recorded rebuilds
the same round's byte-identical packet files and refreshes the open round
binding (`openedAt` updates from the clock); recorded verdict files advance the
next round number.

The review loop allows at most three recorded review rounds per story. Opening
a fourth round fails closed with a message that the developer must decide.
Later rounds include each prior recorded round's verdict and every blocking and
non-blocking finding in `packet.md` under `## Previous review rounds`, and
corrupted or mismatched prior review evidence fails closed before writing. A
valid recorded `PASS` verdict bound to the current commit and config hash ends
the review loop immediately: opening another round at that commit fails closed.
A later commit invalidates the `PASS` verdict and allows the next round, still
subject to the three-round limit.

The story skill invokes the read-only `loomcode:reviewer` agent (tools:
`Read`, `Grep`, `Glob`) with a neutral prompt listing only the round, story ID,
reviewed commit, and fixed packet files. The reviewer returns one strict JSON
verdict object with exactly the two fields `verdict` (`PASS` or `BLOCKING`) and
`findings` (with `severity`, `category`, `summary`, and `citation`) using the
R6.2 blocking categories (`acceptance-criteria`, `security`, `correctness`,
`tests`, `evidence`, `requirements-architecture`, `documentation`,
`uncertainty`) and non-blocking categories (`style`, `naming`, `formatting`,
`refactoring`, `performance`, `alternative-design`, `documentation-wording`,
`pre-existing`, `other`). A `BLOCKING` verdict requires at least one blocking
finding; a `PASS` verdict requires zero blocking findings. Extra top-level keys
are ignored; the plugin binds the verdict deterministically to the open round,
reviewed commit, and config hash from its own state.

A `SubagentStop` hook registered for `^loomcode:reviewer$` reads Claude Code's
`SubagentStop` payload (`agent_id`, `agent_type`, `last_assistant_message`,
`cwd`), resolves the story PR, renders a deterministic review comment
containing the round, reviewed commit, verdict, and all findings, and posts it
with `GitHubPort.addPullRequestComment`. A matching verdict is recorded to
`.loomcode/evidence/<story-id>/review-<round>.json`, canonically bound to the
story ID, round, reviewed commit SHA, config hash, `agentId`, and `agentType`.
The record is written only when the open round, agent type, verdict schema,
branch, clean tree, `HEAD`, config hash, verification evidence, release branch,
and open story pull request all still match; GitHub errors and comment failures
fail closed with no evidence written and the round left open, while unrelated
drift is ignored. The hook exits 0 with diagnostics on stderr because
enforcement belongs to the later merge gate. After writing, the plugin reads
the record back, validates it, and clears `reviewRound` in state. A verdict
that is not valid JSON with no surrounding prose is ignored.

A `PASS` verdict ends the review loop immediately; non-blocking findings are
advisory and never require a fix or disposition gate. A `BLOCKING` verdict
leads back through fix, `loomcode verify`, `loomcode push`, `loomcode pr`, and
the next `loomcode review` round; any new commit invalidates the prior verdict
and requires a new round. After three recorded review rounds without a valid
`PASS` for the current PR head, the skill stops for the developer to decide
(for example split the story or run `loomcode story --abort` on a clean working
tree, which aborts the active story, deletes the task branches, and clears
state while preserving evidence). After `PASS`, the skill runs `loomcode merge`
(Story 18) to merge the story PR with exact-SHA matching, sync the release
branch, clean up task branches and state, and then stops after each merged
story; release remains Stories 19-20 and a separate developer step.

Report the recorded result with:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" review --status
```

`loomcode review --status` is read-only and requires an active story. It exits
1 with a pending message while a round is open without a verdict, and exits 1
with a clear error when no round has been opened, when the latest review file
is corrupted, or when its story, commit, or config hash no longer matches the
active story, current `HEAD`, or current config; it fails closed on any
Git or filesystem error. A recorded verdict (PASS or BLOCKING) exits 0 and
prints the round, commit, config hash, agent ID and type, evidence path, and
every finding with severity, category, summary, and citation. `loomcode review`
accepts only `--status`; unknown or duplicate options fail closed. Merge is
performed by `loomcode merge` after a PASS verdict.

## `loomcode merge` CLI

After a recorded `PASS` review verdict, merge the active story pull request:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" merge
```

`loomcode merge` accepts no options; unknown options fail closed with usage.
Before contacting GitHub or mutating anything, it requires an active story on
its checked-out `task/*` branch, a clean working tree, a recorded
`release/vX.Y.Z` branch, no in-progress release run, valid config with
configured checks, valid verification evidence bound to the current HEAD and
config hash, valid red-test evidence for `behavior` stories, no open review
round, and a latest recorded review verdict that strictly parses, is bound to
the active story, current HEAD commit, and config hash, and is `PASS` with zero
blocking findings. Non-blocking findings with `PASS` are advisory and never
block the merge. It resolves the single GitHub remote and repository, fetches
the remote, requires the remote task branch tip to equal HEAD, verifies the
release base ref and non-empty changed path list, and applies the same shared
protected-path diff guard as `loomcode pr` and `loomcode review` (refusing
changes to `docs/backlog.md`, planning docs, approvals, settings, `.loomcode/`,
or `loomcode.config.json` outside the greenfield transition). An open story PR
must match the repository, task head branch, release base branch, HEAD SHA,
number, and URL.

The merge uses an explicit merge commit with exact-SHA matching
(`gh pr merge --merge --match-head-commit <sha>`); LoomCode never squashes. If
repository settings disallow merge commits, the command reports that the
repository settings must allow merge commits and stops without changing the PR
or state. After merging, it fetches the remote again, switches to and syncs
`release/vX.Y.Z`, confirms the PR is merged into the expected base with a
non-null merge commit reachable from the synced release branch, confirms story
completion from merged pull request metadata (never the merge commit message),
deletes the local and remote `task/*` branches when present, and clears
`activeStory` and `reviewRound` in `.loomcode/state.json` while preserving the
release branch record, release run, and `.loomcode/evidence/`. Failures after
the GitHub merge report the merged PR number and URL, the merge commit SHA, and
the remaining steps that failed.

The CLI reports the story, PR number and URL, merge commit, synced release
branch commit, branch deletions, state clearing, and where to inspect
(`.loomcode/evidence/<story-id>/` and the PR review comment). After each merged
story the workflow stops so the developer can inspect and verify the result
before starting the next story; release remains a separate developer step.

## Recommended Claude Code permission rules

LoomCode keeps its developer-only CLI subcommands out of autonomous AI turns
while leaving the developer-invoked `/loomcode:approve` and `/loomcode:release`
commands usable. `/loomcode:init` idempotently creates or merges tracked
`.claude/settings.json` with these default `permissions.ask` rules:

```json
{
  "permissions": {
    "ask": [
      "Bash(node *src/cli.ts*approve*)",
      "Bash(node *src/cli.ts*release*)",
      "Bash(git push*)",
      "Bash(gh pr merge*)"
    ]
  }
}
```

Re-running init preserves all existing fields and rules and appends only
missing `permissions.ask` entries (deduplicated). Invalid JSON or schema
shapes, symlinked or non-regular settings files, and symlinked or
non-directory `.claude/` entries fail closed without overwriting them. When
`loomcode init --check` runs during an active story on a `task/*` branch
(greenfield Walking Skeleton check provisioning), init skips modifying
`.claude/settings.json` so it does not trigger the `task/*` protected-path
diff guard.

The wildcards absorb the plugin install path and shell quoting because
`${CLAUDE_PLUGIN_ROOT}` is not expanded in `settings.json` permission rules.
These rules prompt for confirmation before an autonomous turn can invoke the
developer-only subcommands, push directly, or self-merge pull requests, and
also prompt once when the developer-invoked command runs the CLI; the read-only
`approval-status` check does not match these rules and remains usable for
validation. They work out of the box even on GitHub Free private repositories
without server-side branch protection. LoomCode also registers a path-based
`PreToolUse` hook that blocks AI file-tool writes to `loomcode.approvals.json`,
`.loomcode/`, `.claude/settings.json`, and `.claude/settings.local.json`
without inspecting shell commands, and a `SubagentStop` hook for
`loomcode:reviewer` that records valid review verdicts and always exits 0;
shell-level protection remains delegated to Claude Code permissions and
sandboxing.

## Development

```bash
npm install
npm run verify
```

`npm run verify` runs type checking, linting, formatting check, unit and
end-to-end tests, coverage, and plugin validation
(`claude plugin validate --strict --profile directory .`). See
`.claude/CLAUDE.md` for repository layout and conventions.

## License

[MIT](LICENSE)
