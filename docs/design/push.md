# Design: pre-push secret scan and `loomcode push` (Story 8)

This note records the non-obvious module-level decisions for the basic push
guard: scanning lines added by a story branch before pushing it.

## Scope and positioning

- `loomcode push` is a workflow gate inside the story loop, not a general
  secret scanner. It is a basic safety net to stop obvious credentials from
  being pushed on the story branch; it is not a replacement for GitHub push
  protection, gitleaks, trufflehog or other dedicated scanners. Projects that
  already run their own scanner can set `secretScan: false`.
- The scan is default on and controlled by the existing `secretScan` boolean in
  `loomcode.config.json` (already parsed by `core/config`). When disabled, the
  push proceeds with no diff query and no release-branch requirement, only
  after approval of the current config is confirmed (see `app/push`), and the
  CLI reports the scan as disabled.
- Story 8 pushes the active story branch only. Story 10 extends `app/push`
  to also push `docs/*` branches when no story is in progress (R5.9); see the
  "Docs branches (Story 10)" section below.
- Pushing does not record evidence, does not use a clock, and does not write
  `.loomcode/`; the diff and findings are reported only on stdout/stderr.
  No Git hook is installed; the CLI is the single push path used by the
  story skill.

## `core/secret-scan`

- Pure module with no I/O. `scanDiff(diff)` parses a unified zero-context diff
  and runs secret rules over added lines only; `parseAddedLines(diff)` is
  exported for tests. Findings are `{ ruleId, path, line }` and never contain
  matched text, characters of the secret, or source lines, so neither the scan
  result nor CLI output can echo a secret.
- Diff parsing relies on the exact format produced by `git diff` with
  `--no-color --no-ext-diff --no-textconv --no-renames --ignore-submodules=all
--unified=0 --src-prefix=a/ --dst-prefix=b/` and `core.quotePath=false`:
  paths come from `+++ ` headers (C-style unquoted when quoted, stripped of the
  trailing tab used for paths with spaces, then `b/` prefix removed); hunk
  headers `@@ -a,b +c,d @@` set the added-line cursor; `+` lines advance it,
  `-` lines, `\ No newline at end of file` and binary notices do not produce
  findings. A `+++` or `---` line after a hunk is not a header because headers
  are only read outside hunks.
- Rules use gitleaks semantics: the first non-empty capture group is the
  secret (or the whole match when there is no group); Shannon entropy is
  computed over the secret and a finding whose entropy is `<=` the rule
  threshold is skipped; keywords are lowercased and a rule is skipped when none
  of its keywords occurs on the lowercased line; rule allowlists check path
  regexes against the file path and secret regexes against the secret. A
  global allowlist skips lockfiles, vendored/bundled assets, `node_modules`,
  binaries/images/fonts/documents, `vendor` trees and placeholder values
  (repeated single characters, `$VAR`, `${VAR}`, `{{...}}`, `%VAR%`,
  `true|false|null` and placeholder paths such as `/Users/...` strings). The
  global path and placeholder lists are a simplified subset of gitleaks'
  global allowlist; no line or match targets, commit allowlists, stopword
  matching, per-rule stopwords or decoding passes are implemented. Each rule
  reports at most one finding per line, and the blocked-push message escapes
  control characters in reported paths so a filename cannot inject lines.
- Rule data is a fixed snapshot ported from gitleaks' default configuration
  (MIT, Copyright (c) 2019 Zachary Rice; see `THIRD_PARTY_NOTICES.md`): a
  curated subset of 56 high-confidence anchored-token rules with their
  keywords, entropy thresholds, path filters and allowlists, converted from Go
  RE2 syntax to JavaScript (`[[:alnum:]]`, `\z`, named groups `(?P<x>...)`,
  inline `(?i)`/`(?-i:...)` modifiers). The subset covers common provider
  tokens (GitHub, GitLab, Slack, AWS, GCP, Azure, Stripe, npm, PyPI, OpenAI,
  Anthropic, private-key headers and similar) and deliberately omits
  lower-signal rules to keep the gate basic and predictable. Excluded on
  purpose: the context-window rules (assignment/value patterns requiring
  surrounding context, including `generic-api-key`), generic password
  detection and broad entropy-only rules, because they are noisy for a basic
  gate. The `private-key` rule is reduced to matching the
  `-----BEGIN ... PRIVATE KEY-----` header line (the line-based scan has no
  multiline body matching).
- The rule table is maintained as a pinned snapshot; it is not automatically
  synced with upstream gitleaks. The curated subset lives in
  `src/core/secret-rules.ts`; refreshing it is a deliberate edit of that file
  (and of `THIRD_PARTY_NOTICES.md` if attribution or scope changes) that
  applies the documented conversions and runs the rule tests: every pattern
  and allowlist entry must compile in Node, rule IDs must be unique, every
  rule must detect a representative sample, and placeholder and allowlisted
  path boundaries must stay quiet. There is no separate snapshot
  version/date metadata. Static patterns do not break when upstream changes;
  a missed new provider is only a coverage gap, not a false positive.

## Ports and adapters

- `ports/git` gains `getDiff(cwd, fromRef, toRef): Promise<string>` returning
  the zero-context diff of `fromRef...toRef` (merge-base diff). `adapters/git-cli`
  runs `git -c core.quotePath=false diff --no-color --no-ext-diff
--no-textconv --no-renames --ignore-submodules=all --unified=0
--src-prefix=a/ --dst-prefix=b/ <fromRef>...<toRef> --` and fails closed on a
  non-zero exit.
- `ports/git` also gains `readFileAtRef(cwd, ref, relativePath): Promise<string
| null>` (implemented via `git ls-tree -z` and `git cat-file blob`, returning
  `null` for missing entries, directories, symlinks, or submodules) so
  `app/push` can inspect the approved baseline config on `releaseBranch` when
  evaluating the greenfield Walking Skeleton exception.

## `app/push`

- `pushBranch(deps, cwd)` resolves the repository root, requires an active
  story in `.loomcode/state.json`, rejects an incomplete release run recorded
  in `.loomcode/state.json`, requires the current branch to equal the active
  story branch (no detached HEAD), requires a clean working tree, reads and
  parses `loomcode.config.json`, and selects exactly one GitHub remote via
  `selectGitHubRemote`. Any failed Git/FS query fails closed and nothing is
  pushed.
- The scan base is the state's `releaseBranch` (`release/*...HEAD` via
  `getDiff`), so only lines added on the story branch relative to the release
  base are scanned; a missing `releaseBranch` fails closed when the scan is
  enabled. Before scanning, when `secretScan` is false, `checkApproval` must
  report `approved` for the current `loomcode.config.json` and approval-locked
  planning docs (`docs/requirements.md`, `docs/architecture.md`);
  an unapproved or stale config (for example a config edit disabling the scan)
  fails closed and nothing is pushed. Exception (greenfield Walking Skeleton,
  R4.2/R8.1): when approval is `stale` with only `loomcode.config.json` drifted
  and a `releaseBranch` is recorded, the push is allowed if all three approval
  targets are committed clean, the committed `loomcode.config.json` on
  `releaseBranch` matches the recorded approved hash and parses with
  `secretScan: false` and `checks: []`, and the current config only populates
  `checks` with `secretScan: false`, `coverageTarget`, `versionFiles`, and
  `initialVersion` unchanged. When `secretScan` is enabled the diff is
  scanned before `git.pushBranch(root, remote, branch)`; any finding blocks
  the push with a non-zero exit and a message listing `ruleId path:line`
  without echoing the secret. When the diff or push fails, the error
  propagates as a failure.
- Success returns `{ root, remote, branch, scan: "enabled" | "disabled" }`;
  the CLI prints `Pushed <branch> to <remote>` and the scan status. Blocked
  pushes exit 1 with `Push blocked: ...` on stderr.

## Docs branches (Story 10)

- `pushBranch` routes on `.loomcode/state.json`: an active story keeps the
  story path unchanged; with `activeStory: null` the docs path runs
  `app/docs-gate`. A non-`docs/*` branch with no active story fails with a
  message that names both "No active story" and the `docs/*` branch
  requirement, so the story-loop error wording stays recognizable.
- `app/docs-gate` resolves the repository root, state (no active story, no
  in-progress release run), current branch (`docs/<name>` matching
  `^docs/[A-Za-z0-9][A-Za-z0-9._-]*$`, no detached HEAD), clean working tree,
  `HEAD`, valid `loomcode.config.json`, the unique GitHub remote/repository,
  fetches the remote, derives the active base branch with
  `findActiveReleaseBranch` over local plus remote-tracking branches after the
  fetch (a unique `release/vX.Y.Z`, otherwise `main`; multiple release
  branches fail closed), and requires the base to exist on the remote as
  `refs/remotes/<remote>/<base>`. The state's `releaseBranch` cache is never
  used as the docs base, and no state is written.
- With `secretScan` enabled the docs branch is scanned over
  `getDiff(refs/remotes/<remote>/<base>, refs/heads/<docs branch>)` (the same
  merge-base diff shape as story pushes), so added lines relative to `main` or
  the active release branch are scanned and findings block the push without
  echoing the secret. With `secretScan` disabled the approval record must be
  `approved` for the current config and approval-locked planning docs; the greenfield Walking
  Skeleton exception does not apply to docs branches. Docs pushes do not
  validate the docs-only path allowlist; that gate belongs to `loomcode pr
--docs` so a docs branch can be pushed for inspection and the PR is refused
  when it is not docs-only.

## CLI and tests

- `src/cli.ts push` rejects all options (no `--force` or flags), calls
  `pushBranch` with the Node adapters, and reports the result.
- Tests cover the rule engine and diff parser (`test/core/secret-scan.test.ts`),
  including unique rule IDs, compilable patterns, representative samples for
  every rule, placeholder and allowlisted-path boundaries, the `GitCli.getDiff`
  adapter, `app/push` gates with in-memory ports (`test/app/push.test.ts`), CLI
  e2e runs against real temporary repositories (`test/cli/push.e2e.test.ts`),
  and README/skill/design/attribution guards (`test/plugin/push.test.ts`). Test
  secrets are built at runtime from fragments so the current test sources and
  diffs contain no complete token literal.
