# Design: `/loomcode:story` branch lifecycle and Git-derived progress (Story 5)

This note records the non-obvious decisions for starting the next backlog
story: gates, `release/vX.Y.Z` and `task/*` branch lifecycle, deterministic
backlog parsing, completion derived from Git trailers, and local state.

## Module split and surfaces

- `core/version` owns strict `vX.Y.Z` parsing
  (`^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$`, rejecting leading zeros and
  requiring safe-integer components), numeric semver comparison,
  `release/vX.Y.Z` parsing/derivation, and next-version validation against
  existing tags. `core/config` reuses the same validator for `initialVersion`
  so config and tag rules cannot diverge. It imports no I/O.
- `core/state` owns pure story rules: backlog table parsing, `LoomCode-Story`
  trailer parsing and merge-commit filtering, completion base-tag selection,
  next-story selection, task branch slugging, and the `.loomcode/state.json`
  schema with canonical serialization.
- `app/story` orchestrates `FsPort` and `GitPort`: gates, fetch, branch
  creation/sync, history scan, state write and rollback. `GitPort` gained only
  the Git operations this story needs (`getTags`, `resolveRef`, `isAncestor`,
  `getFirstParentCommits`, local branch create/switch/delete, and
  `syncBranchFromRemote`), implemented by `GitCli`.
- Remote selection was extracted from `app/approve` into the shared
  `app/github-remote` module so both use the same unique GitHub remote rule.
  Story 5 uses `git fetch`/`git push` only and introduces neither `gh` nor
  `GitHubPort`; GitHub API operations belong to a later story.
- `commands/story.md` is a thin wrapper and `skills/story/SKILL.md` holds the
  agent procedure. The skill asks the developer for `--version` only when the
  CLI is in a later release cycle without an active release branch, invokes
  the story CLI, reports the result, and stops. It never calls approve/release
  subcommands and never writes state, branches, approvals or planning docs.

## Backlog parsing contract

- `docs/backlog.md` must contain exactly one Markdown table whose header row
  has the required columns `#`, `Story`, and `Type` (each exactly once, any
  order); extra columns such as `Scope` are allowed so both the repository's
  5-column backlog and the 4-column template parse. The header row must be
  followed by a separator row (`---`, `:---`, `---:`, `:---:`) with the same
  column count. A blank line or any non-table line ends the table.
- Rows support CRLF and escaped pipes (`\|`) in titles. Leading/trailing pipes
  are required; cell text is trimmed. Story IDs must be positive safe
  integers, unique, and stay ordered by backlog position; titles must be
  non-empty; types must be `behavior`, `refactor`, or `docs`.
- Every malformed case fails closed with a line number: missing or multiple
  story tables, bad separator, wrong column count, invalid/duplicate ID, empty
  title, invalid type, or zero stories. The approval gate runs before this
  parser, so a user-edited unapproved backlog fails as stale approval first;
  an approved backlog with an incompatible template still fails as a parse
  error rather than being guessed at. `test/core/state.test.ts` covers the
  template shapes and error cases.

## Story completion from Git history

- After fetching the selected remote (branches and tags), the completion base
  is the highest-semver `vX.Y.Z` tag reachable from the release branch commit,
  checked with `git merge-base --is-ancestor` (equality short-circuits). If
  version tags exist anywhere but none is reachable from the release branch,
  the command fails closed (R8.2) instead of scanning unrelated history. When
  no `vX.Y.Z` tag exists at all, all first-parent history on the release
  branch is scanned.
- `GitCli` lists tags with
  `for-each-ref --format=%(refname:lstrip=2)%00%(*objectname)%00%(objectname)`
  so tag names are never rewritten as `tags/...` by a same-named branch and
  annotated tags resolve to their peeled commit; non-version tags are ignored
  for base selection.
- `GitCli.getFirstParentCommits` reads
  `git log -z --first-parent --format=%H%x00%P%x00%B <base>..<releaseHead>`
  (or `<releaseHead>` with no base) and parses the NUL-separated triplets.
  Only commits with at least two parents (merged story PR merge commits)
  contribute completed IDs; a `LoomCode-Story` trailer on a normal commit or
  a feature-branch commit is ignored.
- Trailer parsing is paragraph-scoped rather than scanning prose: the message
  is split on blank lines, and only a paragraph where every line is either a
  `LoomCode-Story:` trailer or an indented continuation line is treated as a
  trailer block. This avoids a prose line or quoted example mentioning
  `LoomCode-Story:` from being mistaken for a trailer, while still accepting
  existing Story 1 history where the trailer block is followed by a blank line
  and `Co-Authored-By` (a separate paragraph). Trailer keys match
  `^LoomCode-Story:\s*(.*)$` case-insensitively. Invalid values fail closed
  with the commit SHA. A merge commit may carry multiple trailers; IDs are
  deduplicated and sorted. This also allows the historical Story 3 merge
  (which lacked its trailer) to be recorded without rewriting Git history by
  adding both `LoomCode-Story: 3` and another story's trailer to the merge
  commit message when merged.
- Completion is never read from `.loomcode/` and `docs/backlog.md` is never
  edited to track status. The next story is the first backlog row whose ID is
  not in the completed set; if none, the CLI reports all-complete with exit 0.
  All validation and completion checks run before any new branch is created,
  so an all-complete new cycle creates no release branch; an existing release
  branch may have been synced from the remote, but the original checkout
  branch is restored and no task branch or state is written.

## Release branch and version selection

- Branches are read from local branches plus the selected remote's pruned
  remote-tracking branches after `fetchRemote`. `GitCli.fetchRemote` uses
  `git fetch --prune <remote> +refs/heads/*:refs/remotes/<remote>/* --tags`,
  which prunes stale remote-tracking branches, refreshes every remote branch,
  fetches remote tags and does not delete local-only tags (a regression over an
  explicit `+refs/tags/*` refspec combined with `--prune`). A unique
  `release/vX.Y.Z` branch is the active release branch; more than one fails
  closed as ambiguous.
- Approval, config and backlog validation always run against the target
  branch's working tree after that branch has been synced from the remote and
  checked out, not against whatever branch happened to be checked out at
  invocation. This prevents starting from a stale approval or config that was
  only fixed on the remote release branch or remote `main`.
- With no release branch (new cycle): `main` is synced from the remote and
  checked out; config, approval and backlog are validated there. If no version
  tags exist, the version is `config.initialVersion` and `--version` is
  optional but must match if given; if version tags exist, `--version` is
  required and must be valid and strictly greater than the highest existing
  version tag. The release head is resolved from synced `main`, progress is
  derived and the next story and task-branch availability are checked before
  any new branch exists. Only then is the release branch created locally from
  `main`, pushed, and used as the base for the new task branch. Any failure
  before branch creation restores the original checkout branch (and creates no
  branch); a failed push or task-branch creation deletes the new local release
  branch and restores the original branch.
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
- `.loomcode/state.json` is local gitignored state with the minimal schema
  `{ schemaVersion: 1, releaseBranch, activeStory, releaseRun }`. Unknown or
  missing fields, wrong versions, invalid release branches, malformed active
  story/branch pairs, and invalid release run statuses fail closed. The file
  is written canonically with two-space indentation and a trailing newline.
  `readState` treats a missing `.loomcode/` or missing file as the empty
  state; non-directory `.loomcode/` or non-file state fails closed.
- Starting a story refuses when approval is not approved, the tree is dirty,
  HEAD is detached, `activeStory` is set, or `releaseRun.status` is
  `in-progress`. A `completed` release run record is replaced by the new
  state (`releaseRun: null`) and reported by the CLI.
- The CLI switches to the new task branch before writing state (state is
  local and ignored by Git). If writing state fails, it switches back to the
  previous branch and deletes the task branch (and a release branch created in
  this run); if that rollback also fails, the error includes the rollback
  failure. It never writes state when reporting all-complete or failing an
  earlier gate, and all gates run before a new release branch is created.
- The CLI accepts only `--version <value>`; unknown options, duplicate
  `--version`, and missing values exit 1 with usage. Started and all-complete
  outcomes exit 0 with human-readable stdout; failures print `Error: ...` to
  stderr and exit 1.

## Verification

- `test/core/version.test.ts` and `test/core/state.test.ts` cover pure
  parsing (including leading zeros and trailer-only paragraphs), selection,
  slug and state rules; `test/adapters/git-cli.test.ts` exercises real Git
  tags (including tag/branch name collisions), fetch preserving local-only
  tags, ancestry, first-parent logs, branch operations and fast-forward sync;
  `test/app/story.test.ts` uses in-memory ports for every gate, cycle, rollback
  and failure branch; `test/cli/story.e2e.test.ts` runs the CLI against real
  temporary repositories and bare remotes, including stale approvals discovered
  after syncing the target branch and release-branch cleanup on failure.
- `test/plugin/story.test.ts` checks the command/skill/README/design surfaces
  and the deterministic prohibitions (no approve/release CLI calls, no direct
  state or backlog edits).
