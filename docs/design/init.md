# Design: `/loomcode:init` and config checks (Stories 1-2)

This note records the non-obvious module-level decisions made for the Walking
Skeleton and the confirmed-check flow. Everything else follows
`docs/architecture.md`; details needed only by later stories are deliberately
absent (for example `.loomcode/state.json` is introduced by the first
state-writing story).

## `core/config`

- `loomcode.config.json` is a JSON object with exactly these fields in this
  version:
  - `checks`: array of check entries (see below)
  - `coverageTarget`: finite number in `[0, 100]`
  - `secretScan`: boolean
  - `versionFiles`: array of unique POSIX repository-relative paths (rejecting
    empty strings, leading/trailing whitespace, control characters, backslashes,
    absolute/drive paths, empty/`.`.`..` segments, and duplicates)
  - `initialVersion`: string matching `vX.Y.Z`
- Unknown fields and missing fields are rejected so typos fail closed.
- A check entry has exactly `{ name, kind, command }`:
  - `kind` is one of `test`, `lint`, `format`, `typecheck`, `coverage`;
  - `name` and `command` are non-empty strings; both are trimmed on validation;
  - `name` must not contain control characters;
  - names are unique within `checks`;
  - unknown fields on an entry are rejected;
  - `checks: []` is valid only before checks have been provisioned (for
    example a greenfield repository awaiting its Walking Skeleton);
  - non-empty `checks` requires at least one `test` entry.
- `validateChecks(entries)` is exported as a pure validator returning normalized
  `Check[]` or an error string, so both `parseConfig` and `app/init` enforce the
  same rules. There is no language/toolchain recipe table and no command is
  executed or parsed by LoomCode at init; the only contract is that a command
  exits non-zero on failure.
- `createDefaultConfig()` returns fresh arrays and the defaults
  (`coverageTarget: 90`, `secretScan: true`, `checks: []`, `versionFiles: []`,
  `initialVersion: "v0.1.0"`).
- `serializeConfig()` always emits the canonical field order above (check
  entries in `name`, `kind`, `command` order), two-space indentation and a
  trailing newline.
- Existing config files that init does not modify are preserved byte-for-byte,
  never round-tripped through parse/serialize. Populating previously empty
  `checks` is the one intentional rewrite: it serializes the existing settings
  values canonically with the new checks, preserving all settings and evidence
  values.
- Config hashing is provided by `core/config.hashConfig` (SHA-256 of the config
  text with CRLF normalized to LF) and is consumed by Story 4 approval;
  verification evidence will reuse it.

## GitHub remote detection (`core/github-remote`)

- Init selects the unique GitHub remote via `app/github-remote`'s
  `selectGitHubRemote` (requiring all configured fetch and push URLs of that
  remote to point at `github.com`), keeping init consistent with `approve`,
  `story`, `push`, and `pr`. Detection is a pure URL check (no network call):
  HTTP(S), `ssh://` and SCP-like `git@github.com:owner/repo` forms, with an
  optional `.git` suffix. Explicit default ports are accepted. `git://` is
  rejected because GitHub no longer serves the unauthenticated git protocol.
  Hosts such as `github.com.evil.example` or `gitlab.com` are rejected.

## `app/init` flow

1. Resolve the repository root via `GitPort.getRepositoryRoot(cwd)`. Not being
   in a Git repository or any Git error fails immediately.
2. Read configured remotes via `GitPort.getRemotes(root)` and require a unique
   GitHub remote whose fetch and push URLs all point at GitHub via
   `selectGitHubRemote`. Online unreachable remotes are not checked.
3. Validate incoming confirmed checks (when any are supplied) via
   `validateChecks`; invalid checks fail closed before any filesystem write.
4. Pre-validate filesystem entry kinds with `FsPort.entryKind` (without
   following symlinks) before any write:
   - `loomcode.config.json`: absent or a regular file (valid JSON and schema);
     symlinks, directories, or invalid configs fail closed;
   - refuse to record incoming checks when the existing config already has
     non-empty `checks`; init never clears or replaces existing checks;
   - `.loomcode/` and `.loomcode/evidence/`: absent or directories (symlinks
     and regular files fail closed);
   - `.gitignore`: absent or a regular file (symlinks and directories fail
     closed).
5. Create or update the layout:
   - config absent: write `loomcode.config.json` with defaults plus the incoming
     checks (or `checks: []` for a greenfield init); report it as `created`;
   - config present with `checks: []` and incoming checks: rewrite the config
     with the confirmed checks while preserving other settings; report it as
     `updated`;
   - config present and no incoming checks: preserve existing config bytes;
   - create `.loomcode/` and `.loomcode/evidence/` directories (recursively,
     idempotently);
   - append `.loomcode/` to `.gitignore` only when no line already ignores it
     (`.loomcode/`, `.loomcode`, `/.loomcode/`, `/.loomcode` count as present),
     preserving existing content and adding a separating newline when needed.
6. All `git` and `fs` operations are wrapped in `try/catch` so unexpected
   failures return `{ ok: false, message }` instead of escaping as unhandled
   rejections.
7. Existing evidence files/directories and other settings are never modified.
8. The result is plain data: `ok: true` with `root`, `created`/`preserved`/
   `updated` layout labels, `recordedChecks` and `gitignoreUpdated`, or
   `ok: false` with a human-readable `message`.
9. No `.loomcode/state.json` is created; the first state-writing story
   introduces its schema.
10. Executing checks is not part of init. `ProcessPort` is introduced by Story 6
    (`app/verify`); init only validates and records the developer-confirmed
    commands.

## CLI `--check` flags

- `loomcode init` accepts repeatable
  `--check <kind>:<name>=<shell command>` arguments.
- The value is split at the first `=`: the right side is the verbatim shell
  command (so it may contain `=`, `:`, spaces and shell syntax); the left side
  is split at the first `:` into kind and name. Malformed values and missing
  values fail with exit code 1 and create no layout files.
- Kind/name/command validation, uniqueness and the required-`test` rule are
  enforced by `core/config`; the CLI only parses the flag syntax into plain
  `CheckInput` data.
- The CLI reports `recorded check <name> (<kind>): <command>` lines alongside
  the layout labels.
- `.claude/settings.json` scaffolding and merging are owned by
  `src/hosts/claude-code/settings.ts` and invoked by `src/cli.ts init` after
  `initProject` succeeds; `src/app/init.ts` stays host-agnostic. See
  `docs/design/claude-settings.md` for the merge/fail-closed rules and the
  active-story `--check` skip on `task/*` branches.

## Agent procedure (`skills/init/SKILL.md`)

- Story 3 moved the shared init procedure from `commands/init.md` into
  `skills/init/SKILL.md`; `commands/init.md` is now a thin wrapper pointing to
  the skill, and `/loomcode:plan` reuses the same procedure when
  `loomcode.config.json` is missing (see `docs/design/plan.md`).
- Thin slash-command wrappers (`commands/init.md`, `commands/plan.md`,
  `commands/story.md`) read their `${CLAUDE_PLUGIN_ROOT}/skills/<name>/SKILL.md`
  file directly with the Read tool and tell the agent not to invoke the Skill
  tool. Claude Code 2.1.356 treated the same-named `/loomcode:init` command
  invocation as the skill already being loaded and skipped injecting the
  SKILL.md body, leaving the agent without the procedure. Direct reads sidestep
  that launcher deduplication; `test/plugin/packaging.test.ts` guards the
  wrapper contract.
- Because Read returns raw Markdown, each wrapper also instructs the agent to
  substitute the expanded plugin-root directory for any `CLAUDE_PLUGIN_ROOT`
  placeholder in the skill text and to resolve relative skill references
  against `${CLAUDE_PLUGIN_ROOT}/skills/<name>/`. Direct Read does not supply
  Claude Code's skill-loader base-directory context, so the wrapper supplies
  it; the plan skill's template references are plugin-root paths after
  substitution.
- The skill instructs the agent to inspect manifests, task runners, CI
  workflows and source layout, propose concrete checks with one recommendation
  per item, and wait for explicit developer confirmation before calling the
  CLI; there is no hardcoded language recipe table.
- A greenfield/empty repository is initialized without `--check` so config
  keeps `checks: []` and no non-working commands are fabricated.
- Re-running with an existing non-empty `checks` does not pass `--check`; an
  empty `checks` may be populated after confirmation.
- The agent never edits `loomcode.config.json`, `.gitignore` or `.loomcode/`
  directly; the CLI owns the layout and the default-on `secretScan` setting.

## LoomCode's own config

- The repository now tracks its own `loomcode.config.json`, created through the
  CLI with the confirmed `npm` checks (`test`, `lint`, `format`, `typecheck`,
  `coverage`), defaults `coverageTarget: 90` / `secretScan: true` /
  `initialVersion: "v0.1.0"`, and `versionFiles: [".claude-plugin/plugin.json"]`
  per `docs/architecture.md` §5. This removes the Story 1 evidence note that
  the own config was deferred to Story 2.

## Ports and adapters

- `ports/fs.ts`: `entryKind`, `readFile`, `writeFile`, `mkdir` (recursive),
  `remove`.
- `ports/git.ts`: `getRepositoryRoot(cwd)`, `getRemotes(cwd)` (the legacy
  `exists` and `getRemoteUrls` methods were removed after migrating `app/init`).
- `adapters/fs-node.ts` uses `node:fs/promises`; `adapters/git-cli.ts` shells
  out to `git` with `--show-toplevel` and `config --includes --get-regexp`.
- App use cases take plain paths and never import Node built-ins, so tests use
  in-memory fakes.

## Fixture tests

- `test/fixtures/rust` and `test/fixtures/swift` prove the init/record path
  accepts non-JavaScript projects; the tests record Rust/Swift commands without
  requiring `cargo` or `swift` to be installed because init never executes
  checks.
- `test/fixtures/custom-toolchain` supplies shell check scripts that are
  recorded and then executed by the test to demonstrate the pass / non-zero
  failure contract, including on a greenfield repository populated by a
  confirmed re-run.

## Layer dependency test

`test/architecture/layers.test.ts` parses every `src/**/*.ts` file with the
TypeScript compiler API and checks module specifiers against the layer table in
`docs/architecture.md` §2.1. Bare (package) imports are rejected everywhere in
`src/`; relative imports must end in `.ts`; `core` may import only itself and
pure built-ins (`node:crypto`); `ports` may import only type-level `core`
modules; `adapters` may import `ports`/`core` and Node built-ins; `app` may
import `app`/`ports`/`core`; entrypoints (`src/cli.ts`) may import
`app`/`adapters`/`ports`/`core` plus Node built-ins. `core`, `ports`,
`adapters` and `app` must not reference `process`. Helper self-tests feed
synthetic violations through the same checker so the rule test is not vacuous.
