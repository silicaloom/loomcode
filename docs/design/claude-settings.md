# Design: `.claude/settings.json` scaffolding and path guard (Story 15)

This note records the non-obvious module-level decisions for the Claude Code
host-boundary settings helper, its init integration, and the extended
`PreToolUse` guard. Everything else follows `docs/architecture.md` §2.1 and
`docs/requirements.md` R2.1/R2.4/R8.4.

## Host boundary (`src/hosts/claude-code/settings.ts`)

- `.claude/settings.json` scaffolding and merging live in
  `src/hosts/claude-code/settings.ts`, never in host-agnostic `src/core/` or
  `src/app/init.ts`. Only entrypoints (`src/cli.ts`) import the host module;
  `core`, `ports`, `adapters`, and `app` may not import `src/hosts/`.
- The helper takes an injected `FsPort` and a repository root and uses the
  shared `entryKind`/`readFile`/`writeFile`/`mkdir` port operations, so unit
  tests use `InMemoryFs`, atomic temp-file + rename writes come from
  `adapters/fs-node`, and symlinks are detected with `lstat` without following
  them. It imports only `ports` types and Node built-ins, no `app`/`adapters`
  or other host modules, so it carries its own small error-detail helper
  instead of importing `app/errors.ts`.
- Default `permissions.ask` rules, in fixed order:
  `Bash(node *src/cli.ts*approve*)`, `Bash(node *src/cli.ts*release*)`,
  `Bash(git push*)`, and `Bash(gh pr merge*)`. They use `ask` (confirmation)
  rather than deny so developer-invoked commands remain usable while
  autonomous turns cannot approve, release, push directly, or self-merge.

## Merge and fail-closed semantics

- `mergeClaudeSettings(existingText)` is pure: parse JSON, validate the shape,
  and return `{ content, changed, addedRules }` or `{ ok: false, error }`.
  - The root must be a JSON object; `permissions` (when present) must be a JSON
    object; `permissions.ask` (when present) must be an array whose entries are
    all strings. Anything else (invalid JSON, array/null/primitive root,
    non-object `permissions`, non-array or non-string `permissions.ask`) is
    rejected without writing.
  - All existing root fields, `permissions` keys, and `ask` entries are
    preserved as-is; missing defaults are appended in default order. Existing
    entries are never removed or deduplicated, and no default is appended
    twice; a file that already contains all four defaults is returned as
    `preserved` with its original bytes untouched (no reserialization).
  - When rules are added, the merged document is serialized with two-space
    indentation and a trailing newline; when `permissions` or `permissions.ask`
    was absent, the missing object/array is added while other keys stay in
    place. A fresh file is the canonical
    `{ "permissions": { "ask": [ <four defaults> ] } }` document (`created`).
- `ensureClaudeSettings(fs, root)` pre-validates before any write:
  `.claude` must be missing or a directory (symlink, file, or other entry fails
  closed); when `.claude` is a directory, `.claude/settings.json` must be
  missing or a regular file (symlink, directory, or other entry fails closed).
  All validation and JSON merging complete before `mkdir`/`writeFile`, and
  filesystem errors are returned as `{ ok: false, message }` rather than
  throwing, so a failed run never overwrites an existing settings file.
- The result is plain data: `{ ok: true, status: "created" | "updated" |
"preserved", path: ".claude/settings.json", addedRules }` or `{ ok: false,
message }`.

## CLI init integration and active-story skip

- `src/cli.ts init` (and therefore `/loomcode:plan`'s initial layout step,
  which calls the same CLI) invokes `ensureClaudeSettings` after `initProject`
  succeeds and reports `created`, `updated`, or `preserved` for
  `.claude/settings.json` alongside the layout labels; helper failures print
  `Error: ...` and exit 1.
- `shouldSkipClaudeSettings({ checksProvided, currentBranch, hasActiveStory })`
  is true only when `--check` was supplied, the current branch name starts with
  `task/`, and `.loomcode/state.json` records a non-null `activeStory`. In that
  greenfield Walking Skeleton check-provisioning case the CLI skips the helper
  entirely (reporting `.claude/settings.json` as preserved with a skipped note)
  so it does not modify a protected path on the `task/*` branch and trip the
  Story 12 protected-path diff guard. A `task/*` branch without `--check`, a
  non-`task/*` branch, or a state file without an active story still updates
  the settings file. Reading the state file while deciding the skip fails
  closed if the state file is invalid.

## Layer test and `PreToolUse` path guard

- `test/helpers/architecture.ts` adds the `host` layer for
  `src/hosts/claude-code/`: hosts may import `ports`, `core`, and Node
  built-ins, but not `app`, `adapters`, entrypoints, or `process`;
  entrypoints may import `host`; `core`, `ports`, `adapters`, and `app` may
  not import `host`.
- `core/approval-guard.ts` extends the protected root-relative paths with
  `.claude/settings.json` and `.claude/settings.local.json` (in addition to
  `loomcode.approvals.json` and `.loomcode/`), using the existing
  case-insensitive, separator/dot-segment normalization. Only repository-root
  settings files are protected, matching the existing approval-file behavior,
  and the hook entrypoint's canonical symlink resolution applies to the new
  paths without additional hook logic. The deny reason names all protected
  paths.

## Documentation

- `README.md` documents that `/loomcode:init` scaffolds and merges the four
  `permissions.ask` rules into tracked `.claude/settings.json` and that the
  `PreToolUse` hook also blocks writes to both Claude settings files.
- `skills/init/SKILL.md` tells agents the CLI owns `.claude/settings.json`
  (never edit it directly), reports created/updated/preserved status, fails
  closed on invalid or symlinked settings, and skips mutation during an active
  story's `--check` run on a `task/*` branch.
