# Design: docs-only change rules (`core/docs-change`, Story 10)

This note records the non-obvious module-level decisions for the pure rules
used by the docs-only flow (R5.9): which paths count as a documentation-only
change, which branches are docs branches, when approval is affected, and the
deterministic docs PR title/body.

## Scope and boundaries

- `core/docs-change` is pure: no I/O, no clock, no `node:fs`/`process`. It
  owns the docs-only allowlist, executable/prompt Markdown rejection, the
  `docs/<name>` branch name rule, approval-locked planning doc detection, and
  deterministic title/body rendering. `app/docs-gate`, `app/push`, and
  `app/pr` consume it; `src/cli.ts` only maps `pr --docs`.
- Path validation runs in `loomcode pr --docs`, not in `loomcode push`. The
  push gate is the same secret-scan/approval gate as story pushes; the PR gate
  refuses non-docs-only diffs before calling GitHub. No CLI merge of docs PRs is
  added, and no `/loomcode:docs` command or skill is introduced.

## Allowlist

- Allowed paths are exactly: Markdown files under `docs/` at any depth
  (prefix `docs/`, suffix `.md`, basename not `.md`), root `README.md`, and
  `.claude/CLAUDE.md`. Everything else is rejected, including non-Markdown
  files under `docs/`, nested `README.md`/`CLAUDE.md` outside root/docs, any
  other `.claude/` file, absolute paths, backslashes, empty path segments,
  `.`/`..` segments, and control characters.
- Executable or prompt Markdown (`commands/`, `skills/`, `agents/`) is
  rejected with its own error wording rather than a generic allowlist error,
  because R5.9 names it explicitly. Since the allowlist is positive, these
  directories can never pass even if files are `.md`.
- `validateDocsOnlyChange` rejects an empty changed-path set (a docs branch
  with no diff relative to the base), deduplicates and sorts paths, and lists
  every rejected path. Paths in messages and PR bodies escape control
  characters so a filename cannot inject lines or Markdown structure. Paths in
  the PR body are rendered as inline code with a backtick delimiter longer
  than any backtick run in the path, matching `core/pr-body`'s code span
  approach.
- A deletion or rename is represented by its changed path set from
  `git diff --name-only --no-renames`; deletions of allowed docs paths are
  accepted, additions outside the allowlist are rejected.

## Branch name rule

- A docs branch matches `^docs/[A-Za-z0-9][A-Za-z0-9._-]*$`: starts with
  `docs/` plus a single non-empty segment, rejects `docs/`, `.`/`..`, hidden
  leading dots, whitespace, slashes, and control characters. This is a strict
  documentation of the `docs/*` contract without introducing the task branch
  slugger.

## Base branch and approval

- The docs base is derived from Git refs after fetch, never from
  `.loomcode/state.json`'s `releaseBranch` cache: a unique `release/vX.Y.Z`
  across local plus remote-tracking branches wins, otherwise `main`; multiple
  release branches fail closed. Both the push scan diff and the PR changed
  paths use `refs/remotes/<remote>/<base>`.
- `approvalLockedDocsTouched` intersects changed paths with the two
  approval-locked planning docs (`docs/requirements.md`,
  `docs/architecture.md`); `docs/backlog.md` is not approval-locked and does
  not warn or invalidate approval. `loomcode.config.json` is approval-locked
  but not a docs path, so it cannot appear in a docs-only change. Touching an
  approval-locked planning doc is advisory: the PR opens and reports a warning
  that merging makes approval stale and `/loomcode:approve` is needed before
  the next story.
- A disabled `secretScan` still requires an `approved` record for docs pushes
  (no Walking Skeleton exception, which is task-branch specific).

## Deterministic PR rendering

- `docsPullRequestTitle(branch)` is `Docs: <name>` where the `docs/` suffix's
  `-` and `_` runs collapse to single spaces.
- `renderDocsPullRequestBody(paths)` re-validates paths, then renders a fixed
  Summary, a Changed files list, and (only when approval-locked planning docs
  are touched) an Approval impact section ending with the `/loomcode:approve`
  reminder. Editing `docs/backlog.md` alone produces no Approval impact
  section and no warning. It
  contains no timestamps or environment data, so the same paths always render
  the same bytes and idempotent re-runs update the same PR with stable content.

## CLI and tests

- `src/cli.ts pr` accepts exactly `--docs` or `--notes-file <path|->`; the two
  are mutually exclusive, duplicates and unknown options are rejected. In
  `--docs` mode the CLI calls `openDocsPullRequest`, prints Created/Updated
  pull request number and URL, repository, `head -> base`, commit, and any
  warnings.
- Tests cover `core/docs-change` pure rules (`test/core/docs-change.test.ts`),
  docs paths in `app/push` and `app/pr` with in-memory ports
  (`test/app/push.test.ts`, `test/app/pr.test.ts`), CLI e2e runs against real
  temporary repositories with fake `gh` (`test/cli/push.e2e.test.ts`,
  `test/cli/pr.e2e.test.ts`), and README/design guards (`test/plugin/docs.test.ts`).
