# Design: `/loomcode:init` layout (Story 1)

This note records the non-obvious module-level decisions made for the Walking
Skeleton. Everything else follows `docs/architecture.md`; details needed only by
later stories are deliberately absent (for example the check-entry schema and
`.loomcode/state.json` are introduced by the stories that first need them).

## `core/config`

- `loomcode.config.json` is a JSON object with exactly these fields in this
  version:
  - `checks`: array (entries remain opaque until Story 2 introduces the check
    schema)
  - `coverageTarget`: finite number in `[0, 100]`
  - `secretScan`: boolean
  - `versionFiles`: array of strings
  - `initialVersion`: string matching `vX.Y.Z`
- Unknown fields and missing fields are rejected so typos fail closed.
- `createDefaultConfig()` returns fresh arrays and the Story 1 defaults
  (`coverageTarget: 90`, `secretScan: true`, `checks: []`, `versionFiles: []`,
  `initialVersion: "v0.1.0"`).
- `serializeConfig()` always emits the canonical field order above, two-space
  indentation and a trailing newline. Existing config files are compared and
  preserved byte-for-byte, never round-tripped through parse/serialize.
- Config hashing is intentionally not introduced until the first story that
  needs it (approval/verification).

## GitHub remote detection (`core/github-remote`)

- Init accepts a repository if _any_ Git remote URL points at `github.com`.
  Detection is a pure URL check (no network call): HTTP(S), `ssh://` and
  SCP-like `git@github.com:owner/repo` forms, with an optional `.git` suffix.
  Explicit default ports are accepted. `git://` is rejected because GitHub no
  longer serves the unauthenticated git protocol. Hosts such as
  `github.com.evil.example` or `gitlab.com` are rejected.

## `app/init` flow

1. Resolve the repository root via `GitPort.getRepositoryRoot(cwd)`. Not being
   in a Git repository fails immediately.
2. Read all remote URLs via `GitPort.getRemoteUrls(root)` and require at least one
   GitHub remote. Online unreachable remotes are not checked in this story.
3. If `loomcode.config.json` already exists, validate it; invalid JSON or schema
   fails closed before any filesystem writes.
4. Create the layout:
   - write `loomcode.config.json` with defaults only when absent;
   - create `.loomcode/` and `.loomcode/evidence/` directories (recursively,
     idempotently);
   - append `.loomcode/` to `.gitignore` only when no line already ignores it
     (`.loomcode/`, `.loomcode`, `/.loomcode/`, `/.loomcode` count as present),
     preserving existing content and adding a separating newline when needed.
5. Existing config bytes and existing evidence files/directories are never
   modified.
6. The result is plain data: `ok: true` with `root`, `created`/`preserved`
   layout labels and `gitignoreUpdated`, or `ok: false` with a human-readable
   `message`.
7. No `.loomcode/state.json` is created in Story 1; the first state-writing
   story introduces its schema.

## Ports and adapters

- `ports/fs.ts`: `exists`, `readFile`, `writeFile`, `mkdir` (recursive).
- `ports/git.ts`: `getRepositoryRoot(cwd)`, `getRemoteUrls(cwd)`.
- `adapters/fs-node.ts` uses `node:fs/promises`; `adapters/git-cli.ts` shells
  out to `git` with `--show-toplevel` and `remote -v`.
- App use cases take plain paths and never import Node built-ins, so tests use
  in-memory fakes.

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
