# Design: `/loomcode:story` branch lifecycle and merged-PR progress (Stories 5 and 18)

This note records the non-obvious decisions for starting the next backlog
story: gates, `release/vX.Y.Z` and `task/*` branch lifecycle, deterministic
backlog parsing, completion derived from merged story pull requests, and local
state.

## Module split and surfaces

- `core/version` owns strict `vX.Y.Z` parsing
  (`^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$`, rejecting leading zeros and
  requiring safe-integer components), numeric semver comparison,
  `release/vX.Y.Z` parsing/derivation, and next-version validation against
  existing tags. `core/config` reuses the same validator for `initialVersion`
  so config and tag rules cannot diverge. It imports no I/O.
- `core/state` owns pure story rules: backlog table parsing, merged pull
  request completion rules (`task/<id>-*` head parsing, validation of merged PR
  records against the active base branch, non-null merge commit and
  cross-repository fail-closed checks, deduplication), completion base-tag
  selection, next-story selection, task branch slugging, and the
  `.loomcode/state.json` schema with canonical serialization. The former
  `LoomCode-Story` trailer parser and merge-commit message filtering were
  removed in Story 18.
- `app/story` orchestrates `FsPort`, `GitPort`, and `GitHubPort`: gates, fetch,
  branch creation/sync, merged-PR completion via the shared
  `app/story-completion` helper, state write and rollback. `GitPort` gained
  only the Git operations the story lifecycle needs (`getRemoteTags`,
  `resolveRef`, `isAncestor`, local branch create/switch/delete, remote branch
  deletion, and `syncBranchFromRemote`), implemented by `GitCli`;
  `GitPort.getFirstParentCommits` was removed in Story 18 because completion no
  longer scans commit messages.
- Remote selection was extracted from `app/approve` into the shared
  `app/github-remote` module so both use the same unique GitHub remote rule.
  `app/story` resolves the remote and repository slug through
  `resolveGitHubRepository`, requiring the selected remote's fetch and push URLs
  to identify one repository; the same repository is queried through
  `GitHubPort.listMergedPullRequests`. Other GitHub pull request operations live
  in `app/approve`, `app/pr`, `app/review`, and `app/merge` (Story 18).
- `commands/story.md` is a thin wrapper directing the agent to read
  `skills/story/SKILL.md` directly with the Read tool instead of invoking the
  Skill tool (see `docs/design/init.md`), and `skills/story/SKILL.md` holds the
  agent procedure. The skill asks the developer for `--version` only when the
  CLI is in a later release cycle without an active release branch, invokes
  the story CLI, reports the result, and then continues with the autonomous
  planning pass and story TDD loop (just-in-time design, red-test evidence,
  green, and mandatory refactor) when a story was started. It never calls
  approve/release subcommands and, during the `task/*` story workflow, never
  writes state, branches, approvals, planning docs, or evidence files directly.
  The only exception is the Story 14 vertical split on a dedicated `docs/*`
  branch after the developer cleans up the task branch: the skill creates the
  docs branch, edits only `docs/backlog.md`, pushes through `loomcode push`,
  and opens the PR with `loomcode pr --docs` for the developer to merge.

## Backlog parsing contract

- `docs/backlog.md` must contain exactly one Markdown table whose header row
  has the required columns `#`, `Story`, and `Type` (each exactly once, any
  order); extra columns such as `Scope` are allowed so both the repository's
  5-column backlog and the 4-column template parse. The header row must be
  followed by a separator row (`---`, `:---`, `---:`, `:---:`) with the same
  column count. A blank line or any non-table line without a `|` ends the
  table; a pipe-bearing line that is not a valid pipe-bounded row fails closed
  so a truncated row cannot silently end the table.
- Rows support CRLF, escaped pipes (`\|`), and escaped backslashes (`\\`) in
  cells, with escaped backslashes unescaped without consuming a following
  delimiter. Leading/trailing pipes are required on every table row; cell text
  is trimmed. Story IDs must be positive safe integers, unique, and strictly
  increasing by backlog row position; titles must be non-empty; types must be
  `behavior`, `refactor`, or `docs`.
- Every malformed table or row fails closed: missing or multiple story tables
  and an empty table report their own error, while bad separator, wrong column
  count, malformed pipe-bearing row, invalid/duplicate/out-of-order ID, empty
  title, and invalid type errors include a line number. The approval gate runs
  before this parser, but `docs/backlog.md` is not approval-locked, so a
  user-edited backlog does not fail as stale approval; a backlog with an
  incompatible template fails as a parse error rather than being guessed at.
  `test/core/state.test.ts` covers the template shapes and error cases.

## Story completion from merged story pull requests (Story 18)

- After fetching the selected remote (branches and tags), the completion base
  is the highest-semver `vX.Y.Z` tag on that remote reachable from the active
  base branch commit (`release/vX.Y.Z` when an active release branch exists,
  otherwise synced `main`), checked with `git merge-base --is-ancestor`
  (equality short-circuits). Only remote tags count (R5.1/R7.1): local-only
  tags are preserved locally by fetch but ignored for version selection,
  fail-closed checks, and base selection, so a stale local tag cannot block a
  first cycle or hide completed history. If remote version tags exist but none is reachable
  from the active base branch, the command fails closed (R8.2)
  instead of scanning unrelated history. When no remote `vX.Y.Z` tag exists at
  all, all merged story PR history on the active base branch is in scope. When
  no release branch exists, tag and reachability scope is evaluated against
  synced `main`.
- `GitCli.getRemoteTags` reads `git ls-remote --tags <remote>` and resolves
  annotated tags to their peeled `^{}` commit while ignoring local refs;
  non-version tags are ignored for base selection. Tag names are parsed from
  the full `refs/tags/` ref so a same-named branch cannot rewrite them.
- Completion comes only from GitHub merged pull request metadata for the same
  repository whose head branch matches `task/<id>-*` and whose base is the
  active base branch (`release/vX.Y.Z` when present, otherwise `main`),
  queried through `GitHubPort.listMergedPullRequests`. `app/story` resolves the
  repository slug through `app/github-remote.resolveGitHubRepository` so the
  queried repository is consistent with the selected unique GitHub remote.
  `GhCli.listMergedPullRequests` runs
  `gh pr list --repo <repository> --base <base> --state merged --json ... --limit 1000`
  and fails closed when the full 1000-entry explicit limit is returned
  (truncated/incomplete results), on `gh` errors, invalid JSON, or malformed
  payloads.
- Response validation fails closed per R8.2: every returned entry must be an
  object with a positive integer number, a GitHub URL inside the repository
  matching that number, `state` `MERGED`, non-empty head and base branch names,
  boolean `isCrossRepository` set to `false`, and a non-null `mergeCommit`
  object with a 40-lowercase-hex `oid`. Cross-repository results, base branch
  mismatches, null or invalid merge commits, and malformed entries fail closed.
  `core/state` applies the same validation regardless of adapter so malformed
  port data is rejected before completion is derived.
- Pure rules in `core/state` extract the story ID from `task/<id>-*` heads
  (positive safe integers without leading zeros); non-task head branches are
  ignored. Multiple merged PRs for the same story ID are deduplicated, and
  completed IDs are sorted.
- Each candidate merge commit must be reachable from the synced active base
  branch head (`git.isAncestor`, equality short-circuiting) and, when a
  completion base tag exists, must not be reachable from the base tag commit.
  Git ancestry failures fail closed.
- The shared `app/story-completion.deriveCompletedStories` helper implements
  this derivation once for `app/story`, `app/merge` (post-merge completion
  confirmation), and the later Story 19 release readiness check. Completion is
  never derived from commit messages, trailers, or local `.loomcode/` state,
  and merge commit message text is not used for completion. The next story is
  the first backlog row whose ID is not in the completed set; if none, the CLI
  reports all-complete with exit 0. All validation and completion checks run
  before any new branch is created, so an all-complete new cycle creates no
  release branch; an existing release branch may have been synced from the
  remote, but the original checkout branch is restored and no task branch or
  state is written.

## Release branch and version selection

- Branches are read from local branches plus the selected remote's pruned
  remote-tracking branches after `fetchRemote`. `GitCli.fetchRemote` uses
  `git fetch --prune <remote> +refs/heads/*:refs/remotes/<remote>/* --tags`,
  which prunes stale remote-tracking branches, refreshes every remote branch,
  fetches remote tags, and preserves local-only tags even with `--prune`.
  Version and completion checks still use only remote tags via `getRemoteTags`,
  so preserved local tags never affect selection. A unique `release/vX.Y.Z`
  branch is the active release branch; more than one fails closed as ambiguous.
- Approval, config and backlog validation always run against the target
  branch's working tree after that branch has been synced from the remote and
  checked out, not against whatever branch happened to be checked out at
  invocation. This prevents starting from a stale approval or config that was
  only fixed on the remote release branch or remote `main`.
- With no release branch (new cycle): `main` is synced from the remote and
  checked out; config, approval and backlog are validated there. If no version
  tags exist, the version is `config.initialVersion` and `--version` is
  optional but must match if given; if remote version tags exist, `--version`
  is required and must be valid and strictly greater than the highest existing
  remote version tag. The release head is resolved from synced `main`, progress
  is derived and the next story and task-branch availability are checked before
  any new release/task branch exists. Only then is the release branch created
  locally from `main`, pushed, and used as the base for the new task branch.
  Any failure before a release branch is created restores the original checkout
  branch and creates no release or task branch (syncing the target may have
  created or fast-forwarded the local `main` or existing release ref). A failed
  push deletes the new local release branch; a task-branch creation or
  state-write failure deletes the new local and remote release branches and
  restores the original branch. Cleanup failures are included in the error. An
  ambiguously failed push may still have created the remote branch; it is left
  in place because the CLI cannot distinguish it from a concurrent branch, and
  a retry adopts it as the existing release branch after the already-validated
  version check.
- With an existing release branch: `--version` may be omitted; if supplied it
  must be a valid `vX.Y.Z` matching the active branch, allowing retries of the
  same command after an earlier failure. The branch is synced from the remote
  and checked out, then config, approval, backlog, progress and task-branch
  availability are checked before creating the task branch. Any failure after
  switching restores the original checkout branch.
- `syncBranchFromRemote` is fast-forward only: a missing local branch is
  created at the remote commit; a behind local branch is updated with
  `merge --ff-only` when checked out or `branch -f` otherwise; a local branch
  ahead of or diverged from the remote fails closed. Missing remote branches
  fail closed. This prevents silently discarding local release commits.

## Task branch, state and rollback

- The task branch is `task/<id>-<slug>`: the title is lowercased, NFKD
  normalized with combining diacritics stripped, runs of non-`[a-z0-9]`
  collapsed to `-`, trimmed, truncated to 60 characters, with fallback
  `story` when empty. Existing local or remote task branches fail closed.
- `.loomcode/state.json` is local gitignored state with the schema
  `{ schemaVersion: 1, releaseBranch, activeStory, releaseRun, reviewRound }`,
  where `reviewRound` is `null` or the open review round object documented in
  `docs/design/review.md` (bound to the active story). State files written
  before Story 11 that omit `reviewRound` parse as `reviewRound: null`, while
  serialization always writes the field explicitly. Unknown or missing other
  fields, wrong versions, invalid release branches, malformed active
  story/branch pairs, invalid release run statuses, and invalid `reviewRound`
  values fail closed. The file is written canonically with two-space
  indentation and a trailing newline. `readState` treats a missing `.loomcode/`
  or missing file as the empty state; non-directory `.loomcode/` or non-file
  state fails closed.
- Starting a story refuses when approval is not approved, the tree is dirty,
  HEAD is detached, `activeStory` is set, or `releaseRun.status` is
  `in-progress`. A `completed` release run record is replaced by the new
  state (`releaseRun: null`) and reported by the CLI.
- The CLI switches to the new task branch before writing state (state is
  local and ignored by Git). If writing state fails, it switches back to the
  previous branch and deletes the task branch, plus a release branch created
  and pushed in this run locally and on the selected remote; if that rollback or
  cleanup fails, the error includes the failure. It never writes state when
  reporting all-complete or failing an earlier gate, and all gates run before a
  new release branch is created.
- The CLI accepts only `--version <value>`; unknown options, duplicate
  `--version`, and missing values exit 1 with usage. Started and all-complete
  outcomes exit 0 with human-readable stdout; failures print `Error: ...` to
  stderr and exit 1.

## Review round handoff (Stories 11, 17, and 18)

- After opening or updating the story PR, the skill enters the review loop
  through `loomcode review`: the CLI writes the fixed deterministic review
  packet, the skill invokes `loomcode:reviewer` with a neutral prompt listing
  only the round, story ID, commit SHA, and fixed packet files, and the
  `SubagentStop` hook records a matching verdict bound to the open round and
  posts that round's verdict and findings as a comment on the story PR. The
  skill then runs `loomcode review --status` and reports the verdict and
  findings, or stops on a pending/invalid result without editing `.loomcode/`.
  A `PASS` verdict ends the loop immediately; a `BLOCKING` verdict loops back
  through fix, `verify`, `push`, `pr`, and the next round; three recorded rounds
  without a valid PASS bound to the current head stop for the developer to
  decide. After `PASS`, the skill runs `loomcode merge` (Story 18), which
  requires zero blocking findings, a latest PASS verdict bound to the current
  HEAD commit and config hash, a verified HEAD matching the PR head SHA, the
  shared protected-path guard, exact-SHA merge with an explicit merge commit,
  release sync and confirmation from merged-PR metadata, branch cleanup, and
  state clearing; it then stops and reports where to inspect. Release remains
  Stories 19-20 or separate developer steps. See `docs/design/review.md` and
  `docs/design/merge.md`.

## Story abort and recovery (Story 17)

- `app/story.abortStory` backs `loomcode story --abort`, a first-class recovery
  command usable mid-story or after three failed review rounds. It requires a
  clean working tree and a recorded `activeStory` with a recorded
  `releaseBranch`; it selects the single GitHub remote, switches back to
  `release/vX.Y.Z` when needed, deletes the local `task/*` branch when present
  and the remote `task/*` branch when present (`ls-remote` check), and finally
  writes `activeStory: null` and `reviewRound: null` in one state write.
- Clearing both fields together is required because the `core/state` parser
  rejects a `reviewRound` without an `activeStory`; clearing only one would
  make `.loomcode/state.json` unparseable and deadlock every command.
- The writable step order (switch, local delete, remote delete, state write)
  makes retries idempotent after a partial failure: already-missing local and
  remote branches are tolerated, so re-running `--abort` only performs the
  remaining steps. Local evidence files are preserved for R6.5 inspectability,
  which means an aborted-and-restarted story ID keeps its recorded round count
  under the three-round limit; recovery from a failed review loop normally splits
  the story via a `docs/*` PR with new IDs. The command accepts no `--version`
  and is mutually exclusive with it; duplicate `--abort` fails closed.
- The story skill uses `loomcode story --abort` on a clean tree instead of
  asking the developer to switch branches, delete branches, or edit state by
  hand, then proceeds to the `docs/*` vertical split flow. See
  `docs/design/review.md`.

## Autonomous planning pass (Story 14)

- The planning pass is prompt-only workflow guidance in
  `skills/story/SKILL.md`; Story 14 adds no new `src/` module, port, adapter,
  CLI subcommand, or agent definition (YAGNI). The deterministic core still
  owns gates, backlog parsing, branch creation, verification, push, PR, and
  review; the planning pass only inspects the codebase read-only and routes
  escalation.
- Placement: after the story CLI starts the `task/*` branch and before
  just-in-time design or any code change (`### 5.1 Autonomous read-only
planning pass`); the former TDD sections shift down by one (`5.2`-`5.6`) and
  section references are updated. The pass invokes Claude Code's built-in
  read-only `Plan` subagent through the Agent tool with
  `subagent_type: "Plan"`, providing only story context and asking for the
  minimal Red/Green/Refactor plan and trigger evidence. When the `Plan`
  subagent is unavailable or fails to run it falls back to an equivalent
  in-context read-only pass; neither path may edit files, commit, push, or call
  developer-only commands.
- The four escalation triggers map R5.2 directly: an oversized or
  multi-subsystem story, acceptance-criteria ambiguity or conflict with the
  locked `docs/requirements.md` / `docs/architecture.md` boundaries, a
  hard-to-reverse trade-off (public contract, persisted schema, security
  boundary, external dependency) with no clearly dominant choice, and a
  greenfield repository with `checks: []` (routed to the existing greenfield
  scaffolding confirmation, now section 5.3, before any red-test evidence).
  When none of the four fires there is no plan-approval pause; execution
  continues autonomously straight into just-in-time design and the TDD loop.
- When a trigger fires the agent pauses and resolves it with the developer. By
  default it presents concise options with a recommendation in conversation.
  Claude Code Plan Mode is reserved for full plan review when warranted (a
  likely multi-module or multi-contract change, or the developer asks for it),
  and its plan must contain a self-contained LoomCode execution checklist
  (story/branch/base, acceptance-criteria mapping, resolved decisions, files
  and protected paths, red tests, green steps, mandatory refactor,
  verify/push/pr/review commands, and stop points), because generic Plan Mode
  output does not know the LoomCode workflow.
- Oversized-story US-splitting guidance stops the story; when a `task/*` branch
  is already active, the skill runs `loomcode story --abort` on a clean working
  tree (Story 17), and never switches branches, deletes branches, or edits
  `.loomcode/state.json` itself. Clearing the active story is required because
  `loomcode push` and `loomcode pr --docs` refuse to run while a story is
  recorded in progress. The proposed split is a vertical split (independently
  deliverable slices that each deliver one observable result) written to
  `docs/backlog.md` only on a `docs/<name>` branch after the task branch is
  cleaned up, pushed with `loomcode push`, opened with `loomcode pr --docs`,
  and left for the developer to merge; editing `docs/backlog.md` does not
  invalidate approval, and the `task/*` branch never edits `docs/backlog.md`.

## Verification

- `test/core/version.test.ts` and `test/core/state.test.ts` cover pure
  parsing (including leading zeros, escaped backslashes, malformed pipe rows,
  ordered IDs), merged-PR completion rules (task branch ID parsing, base and
  cross-repository validation, non-null merge commits, deduplication), tag
  selection, slug and state rules; `test/adapters/git-cli.test.ts` exercises
  real Git remote tags (including tag/branch name collisions and exclusion of
  local-only tags), fetch preserving local-only tags, ancestry, remote branch
  deletion, branch operations and fast-forward sync; `test/app/story.test.ts`
  uses in-memory ports for every gate, cycle, rollback, merged-PR completion,
  and failure branch; `test/cli/story.e2e.test.ts` runs the CLI against real
  temporary repositories and bare remotes with fake `gh` merged PR metadata,
  including stale approvals discovered after syncing the target branch,
  local-only tag ignorance, remote tag history exclusion, fail-closed
  unreachable tags, malformed/cross-repository GitHub results, and no release
  branch on an all-complete new cycle. Release-branch rollback cleanup is
  covered by in-memory app tests and real remote branch deletion in adapter
  tests.
- `test/plugin/story.test.ts` checks the command/skill/README/design surfaces
  and the deterministic prohibitions (no approve/release CLI calls, no direct
  state edits and no backlog edits on `task/*` branches, with the Story 14
  `docs/*` split flow as the only backlog-edit path). For Story 14 it checks
  the planning-pass guidance structurally: section ordering, the `Plan`
  subagent invocation and fallback, the four escalation triggers, the no-pause
  default, escalation options and the Plan Mode checklist, the US-splitting
  flow, and this design note. Because skill judgment cannot run under
  `node:test`, these structural assertions are the automated limit; a manual
  walkthrough should cover the no-trigger path, each escalation trigger, and an
  oversized-story split.
