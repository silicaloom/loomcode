# Independent Review: PR #9, Round 1

- Pull request: #9 (`task/task-005-github-gateway` -> `release/v0.1.0`)
- Base: `9e35ac7afa47adeff2570126b95f4b18e5fe08e2` (full tree `e7f3cb6d62901ab9b225e6a9c55e53d4cc03327e`; subject tree excluding `.loom/evidence/**` `0be3d45f676b98e830bd114a3f8871310dbb3185`)
- Reviewed head: `6996fbac4e4b73dbd02697e231df38d0330f96d5` (full tree `c77c13b03d25c67f04f959ecc98d28a7ba5b39ab`; subject tree excluding `.loom/evidence/**` `e0a536c8905093ac85743e4adc7deb0ad66d8c6c`)
- Reviewer: fresh-context independent review subagent (`ses_d71b645f0ffe17mxjD2XmuiZK5`), read-only detached worktrees `/private/tmp/opencode/review-pr9-r1` and `/private/tmp/opencode/review-pr9-r1-red`
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. **REST/gh list operations ignore GitHub pagination, breaking complete reads and review/comment reconciliation** — `src/adapters/github-common.ts:593-646`, `784-810`
   - `listPullRequests`, `getPullRequestReviews`, `getPullRequestComments`, `getCommitStatuses`, and `getCheckRuns` issued one request each without `per_page`, page iteration, or `Link` handling.
   - Real GitHub paginates these endpoints at 30 items by default. Read-only probes confirmed GitHub returns 30 of 105 check runs with a `Link: rel="next"` header, and default pagination applies to reviews, issue comments, pull requests, and combined commit statuses.
   - Consequences: `postReview` can miss an existing marker review/comment on a later page and post a duplicate (violating FR-13/US-05 idempotency), and gate/reconciliation reads can silently miss checks, statuses, PRs, or existing reviews/comments. The local fake server always returned complete arrays, masking the defect.
   - Required fix: implement pagination for both `GitHubRestGateway` and `GhCliGateway` (page loop or `Link` handling, `per_page=100`) and add multi-page contract tests proving all records are returned and duplicate prevention holds across pages.

2. **`listPullRequests` forwards plain `head` branch names using semantics real GitHub does not support** — `src/adapters/github-common.ts:610-615`
   - The adapter forwarded `filters.head` verbatim, but GitHub's `GET /repos/{owner}/{repo}/pulls` requires `head` in `user:ref-name` or `organization:ref-name` format.
   - Read-only probes confirmed plain `head=main` returned unfiltered unrelated PRs, while the qualified form filtered correctly per GitHub documentation.
   - The local fake server and tests expected plain branch names to be normalized to `${owner}:${branch}`, so production REST/gh adapters did not match their own test contract. In production, callers passing plain branch names can receive unrelated PRs and corrupt PR lookup/reconciliation and active-work detection.
   - Required fix: normalize plain `head` to `${owner}:${head}` when it has no `namespace:` prefix (or require qualified input and update fake/tests), and add a local-server test using real GitHub `head` semantics.

## Non-blocking suggestions / residual risks

- Validate review state during reconciliation (`APPROVED`/`CHANGES_REQUESTED`/dismissed/pending); marker/ID/commit/digest reconciliation is present and acceptance criteria enumerate those, so state checking was not blocking for task-005.
- Reject `.` and `..` repository path segments in `parseGitHubRepository`; URL normalization can otherwise alter API paths.
- Normalize gateway constructor failures (`GhCliGateway` non-string `ghBinary`; `DefaultGitHubAuthResolver` factory construction outside try/catch).
- Hardening: `getBranchRules` could merge both legacy `contexts` and newer `checks` arrays; consider 404 distinction for branch protection.
- Per-PR `postReview` serialization is per gateway instance; cross-process races rely on later authoritative reconciliation and application-level guard/reconciler planned for later tasks (acceptable for task-005 boundaries).

## Verification summary

- **Refs/worktrees:** detached review worktree `/private/tmp/opencode/review-pr9-r1` at `6996fba` and red worktree `/private/tmp/opencode/review-pr9-r1-red` at `401b4c1`, both with `npm ci`; reviewer made no tracked changes, no GitHub writes, and no `.loom/evidence/**` records.
- **Scope/commit separation:** pass. `7411b99` and `401b4c1` touch only `test/unit/`, `test/e2e/`, `test/helpers/`; `401b4c1` typecheck exits `0`; `de9bdcc` adds implementation files plus `.loom/tasks/task-005/implementation-notes.md`; `6996fba` changes only `.loom/evidence/**` and preserves subject tree `e0a536c8905093ac85743e4adc7deb0ad66d8c6c`.
- **Trees/SHAs independently recomputed:** base `9e35ac7` full `e7f3cb6d...` / subject `0be3d45f...`; `7411b99` full `97a813e4...` / subject `4a1ca241...`; `401b4c1` full `4baac0bb...` / subject `8baa906b...`; `de9bdcc` full `4086c542...` / subject `e0a536c8...`; head `6996fba` full `c77c13b0...` / subject `e0a536c8...`; all match both bootstrap evidence files.
- **Full verification (`npm run verify` at `6996fba`):** exit `0`; format/lint/typecheck pass; unit `104/104`; e2e `48/48`; coverage `152/152` with 100% lines / 99.89% branches / 100% functions (`src/core/github.ts` and `src/core/errors.ts` 100/100/100); smoke `1/1`; changelog up to date. Log: `/private/tmp/opencode/pr9-r1-verify.log`.
- **Independent red run (`401b4c1`):** typecheck exit `0`; unit exit `1` (`tests 104, pass 92, fail 12`); e2e exit `1` (`tests 48, pass 36, fail 12`); genuine missing task-005 modules/error class failures with baseline passing. Logs: `/private/tmp/opencode/pr9-r1-red-{typecheck,unit,e2e}.log`.
- **Secret/trust check:** no trust anchors, private keys, or real credentials found in PR files; only synthetic test token literals in tests/helpers.
- **Independent probes:** local `gh` binary against local server confirmed `gh api --input -` JSON bodies/headers; public GitHub probes confirmed pagination and plain `head` filter behavior behind blocking findings. Worktrees remained clean.
