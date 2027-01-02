# Design: exact-SHA story merge, merged-PR completion, cleanup, and release sync (Story 18)

This note records the module-level decisions for `app/merge` (`loomcode merge`)
and the shared merged-PR completion helper used by `app/story`, `app/merge`,
and later release readiness (Story 19).

## Module split

- `core/state` owns pure merged-PR completion rules: extracting a story ID from
  a `task/<id>-*` head branch, validating merged pull request records against
  the expected base branch, failing closed on cross-repository or malformed
  records and missing merge commits, selecting the completion base tag, and
  deduplicating completed story IDs. The trailer parser and
  `GitCommit`/`getFirstParentCommits` Git history path were removed; completion
  never reads commit-message trailers or local `.loomcode/` files.
- `ports/github` gains `getPullRequest` and `listMergedPullRequests`.
  `adapters/gh-cli` implements them with `gh pr view` and
  `gh pr list --base <base> --state merged --limit 1000`, validates every
  response field (repository URL and number, state, branch names, 40-hex OIDs,
  booleans, nullability), fails closed on cross-repository entries, base
  mismatches, missing merge commits, malformed JSON/payloads, truncated results
  (the full 1000-entry limit was returned), and `gh` errors.
- `app/story-completion` owns the shared orchestration
  `deriveCompletedStories`: it selects the highest-semver remote `vX.Y.Z` tag
  reachable from the active base branch commit, resolves the base tag commit,
  queries `GitHubPort.listMergedPullRequests` for the repository slug resolved
  consistently with the selected remote, validates the records through
  `core/state`, checks each candidate merge commit with `GitPort.isAncestor`
  against the active base branch head, excludes merge commits reachable from the
  base tag commit, and returns sorted, deduplicated completed story IDs.
  `app/story` and `app/merge` both call this helper; `app/story` resolves the
  remote and repository through `app/github-remote.resolveGitHubRepository` so
  fetch/push URLs must identify one repository slug.
- `app/merge` orchestrates gates, exact-SHA GitHub merge, post-merge release
  sync and confirmation, branch cleanup, and state clearing. It accepts no CLI
  options.
- `core/evidence.validateReviewVerdictEvidence` remains the single review
  binding rule. `app/review` exports its recorded-review loader
  (`loadRecordedReviews`) so `app/merge` reuses the same strict directory,
  parsing, story, and round checks instead of duplicating them.

## Merged-PR completion rules

- Head branches matching `task/<id>-*` map to story ID `<id>` only when the ID
  is a positive safe integer without leading zeros; non-task head branches are
  ignored. A story completed by multiple merged PRs is counted once.
- Every merged PR record must have a positive safe integer number, non-empty
  head/base branch names, a boolean `isCrossRepository`, and a non-null
  40-lowercase-hex merge commit. `isCrossRepository` must be `false` and the
  base branch must equal the expected active base branch (`release/vX.Y.Z` when
  an active release branch exists, otherwise `main`); anything else fails
  closed per R8.2.
- A candidate merge commit counts only when it is reachable from the synced
  active base branch head (`isAncestor`, with equality short-circuiting) and,
  when a completion base tag exists, is not reachable from that tag's commit.
  Git ancestry failures fail closed. When no release branch exists, the active
  base branch is synced `main`, so tag reachability and merge-commit reachability
  are both evaluated against `main`.
- Only remote version tags count for base-tag selection, preserving Story 5's
  fail-closed behavior when remote version tags exist but none is reachable
  from the active base branch. When no remote `vX.Y.Z` tag exists at all, all
  history reachable from the active base branch is in scope.
- `listMergedPullRequests` uses an explicit limit of 1000; receiving the full
  limit is indistinguishable from truncation, so the adapter fails closed with
  an incomplete-results error. Pagination or an explicit sufficient limit is
  required by R5.1.

## `app/merge` gates

- `loadActiveStoryGate` runs first with command `loomcode merge`: repository
  root, parseable `.loomcode/state.json`, active story, no in-progress release
  run, recorded `release/vX.Y.Z`, checked-out task branch, clean working tree,
  resolvable HEAD, and valid config with at least one check.
- Verification evidence must be valid and bound to HEAD and the current config
  hash; `behavior` stories also require valid red-test evidence whose red commit
  is an ancestor of HEAD and whose failing test check is still configured.
- Review gate: state must have no open `reviewRound`; at least one recorded
  review verdict must exist; every recorded round is strictly parsed through the
  shared loader; the latest verdict must be valid for the active story, current
  HEAD commit, and current config hash, and must be `PASS` with zero blocking
  findings. Non-blocking findings with `PASS` are advisory (R6.5) and never
  block the merge. A missing, corrupted, stale, `BLOCKING`, or commit/config
  mismatched verdict fails closed before any GitHub query.
- Remote and PR gate: the single GitHub remote must resolve to one repository
  slug, the remote is fetched, the remote task branch tip must equal HEAD, the
  remote release base ref `refs/remotes/<remote>/<releaseBranch>` must resolve,
  and the changed path list relative to that base must be non-empty.
- Protected-path guard: `enforceTaskProtectedDiff` runs against the release base
  ref and HEAD before any GitHub PR query or merge mutation. It refuses changes
  to `docs/backlog.md`, `docs/requirements.md`, `docs/architecture.md`,
  `loomcode.approvals.json`, `.claude/settings.json`,
  `.claude/settings.local.json`, `.loomcode/`, and `loomcode.config.json`
  outside the greenfield Walking Skeleton checks transition, matching paths
  case-insensitively with normalized separators.
- The open story PR is found with `findOpenPullRequest(head, base)`.
  `getPullRequest` then confirms it is `OPEN`, in the same repository,
  `headRefName` is the task branch, `baseRefName` is the recorded release
  branch, `headRefOid` equals the verified HEAD SHA, and its number and URL
  match the found PR. Any mismatch fails closed before calling
  `mergePullRequest`.
- `mergePullRequest` passes `--merge --match-head-commit <sha>` with the exact
  verified HEAD SHA; LoomCode never squashes. If GitHub rejects the merge
  because repository settings disallow merge commits, the command reports that
  the repository settings must allow merge commits and that LoomCode does not
  squash, then stops without changing PR or state. All pre-merge failures
  mutate neither the PR nor local state.

## Post-merge sync, confirmation, cleanup, and state

- Post-merge work is not transactional once GitHub has merged the PR; failures
  after the merge report the merged PR number/URL and merge commit SHA and the
  remaining steps that failed.
- The remote is fetched again, the working copy switches to `release/vX.Y.Z`
  when needed, and `syncBranchFromRemote` fast-forwards the local release
  branch. The synced release head is resolved from `refs/heads/<releaseBranch>`.
- `getPullRequest` confirms the PR is `MERGED`, in the same repository, has the
  expected story head and release base, `headRefOid` equals the verified HEAD
  SHA, and has a non-null 40-hex merge commit. `isAncestor` confirms the merge
  commit is reachable from the synced release head (equality short-circuits).
- The shared `deriveCompletedStories` helper runs against the synced release
  branch head and remote tags and confirms the story ID is completed from merged
  PR metadata. Merge commit message text is never used for completion.
- The local `task/<id>-<slug>` branch is deleted when present and the remote
  task branch is deleted when present (`ls-remote` check via
  `getRemoteBranchSha`), tolerating already-missing branches so retries report
  the remaining steps idempotently.
- `.loomcode/state.json` is rewritten as `{ ...state, activeStory: null,
reviewRound: null }`, preserving `releaseBranch`, `releaseRun`, and all
  local evidence under `.loomcode/evidence/` (R6.5 inspectability). Clearing
  both fields together avoids the parser deadlock where `reviewRound` exists
  without `activeStory`; `app/story.abortStory` follows the same rule.
- The CLI reports the story, PR number/URL, merge commit, synced release branch
  commit, which task branches were deleted or absent, that state was cleared,
  and where to inspect (`.loomcode/evidence/<story-id>/` and the PR review
  comment). The story skill stops after each merged story and reports where to
  inspect; it never starts the next story automatically (R6.6).

## CLI and tests

- `src/cli.ts merge` accepts no options; unknown options exit 1 with usage.
  Pre-merge gates and merge errors print `Error: ...` to stderr and exit 1;
  successful merges exit 0 with the human-readable report.
- Tests cover `core/state` pure merged-PR rules, `adapters/gh-cli`
  `getPullRequest`/`listMergedPullRequests` argument and validation behavior,
  `test/helpers/fake-gh.ts` merged PR persistence and `pr view`, `app/story`
  merged-PR completion and fail-closed cases, `app/story-completion` tag/scope
  and deduplication behavior, `app/merge` with in-memory ports for every gate,
  protected diff, exact-SHA merge, disallowed merge settings, post-merge
  confirmation, cleanup, state clearing, and non-transactional failures,
  `test/cli/story.e2e.test.ts` with fake `gh` merged PRs, and
  `test/cli/merge.e2e.test.ts` against real temporary repositories.
