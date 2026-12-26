# Init Module Design (`init`)

Story 2 introduces `/loomcode:init`: project layout and configuration
(`loomcode.config.json`, `.loomcode/`, `.gitignore`) in a Git repository with a
GitHub remote, based on the module skeleton in `docs/architecture.md`.

## Layered Split

- `src/core/config/index.ts` — Pure config model and validation. Exports
  `defaultConfig()`, `parseConfig(raw)`, and `serializeConfig(config)`.
  `schemaVersion` is `1`; `coverageTarget` defaults to `90` (number 0–100),
  `secretScan` defaults to on (`true`), `checks` defaults to `[]` (entries are
  `{ name, kind, command }` with `kind` in `test | lint | format | typecheck |
coverage`, rejecting unknown keys), `versionFiles` is optional and defaults to
  `[]` (entries must be non-empty strings), and `initialVersion` defaults to
  `v0.1.0` and must be a release version. Unknown top-level fields are rejected
  so typos fail closed.
- `src/core/version/index.ts` — Pure `vX.Y.Z` recognizer
  (`isReleaseVersion`), shared by config validation and later release stories.
- `src/core/remote/index.ts` — Pure GitHub remote URL classifier
  (`isGitHubRemoteUrl`) for HTTPS/HTTP/SSH/Git URLs with host `github.com` or
  `www.github.com` (plus `ssh.github.com` over `ssh:`) and a repository path,
  plus SCP-style `<user>@github.com:owner/repo` and
  `<user>@www.github.com:owner/repo` remotes (`[a-z0-9._-]+@`, optional
  leading/trailing slash; rejects `.`/`..`, whitespace, and backslashes).
- `src/ports/fs.ts` — Narrow `FsPort` (`exists`, `readText`, `writeText`,
  `ensureDir`).
- `src/ports/git.ts` — `GitPort` extended with `findRepositoryRoot(cwd)` and
  `getRemoteUrls(cwd)`.
- `src/adapters/fs-node.ts` — `FsPort` via `node:fs/promises`; `exists` uses
  `lstat` (so dangling symlinks are detected), maps only `ENOENT` to `false`,
  and rethrows other errors.
- `src/adapters/git-cli.ts` — `findRepositoryRoot` via
  `git rev-parse --show-toplevel`; `getRemoteUrls` parses unique tab-delimited
  URLs from `git remote -v`. Both fail closed as `undefined` on Git errors or
  timeouts.
- `src/app/init/index.ts` — `initializeProject({ cwd }, { git, fs })`. Resolves
  the repository root via Git (so nested working directories work), verifies at
  least one configured remote points at GitHub, then idempotently creates or
  keeps:
  - `loomcode.config.json`: created from defaults only when missing; an
    existing file is read and validated but never rewritten (invalid JSON fails
    clearly before any write);
  - `.loomcode/` with `evidence/` and `tokens/` subdirectories (existing
    directories and files are never overwritten; `state.json` is created later
    by the story/review flows when state exists);
  - `.gitignore` with a `.loomcode/` entry (also recognizes `/.loomcode/`,
    `.loomcode`, and `/.loomcode` as already configured, preserving leading
    whitespace and stripping only unescaped trailing spaces per `gitignore(5)`,
    and tracking subsequent negation lines like `!.loomcode/`; otherwise appends
    `.loomcode/` preserving existing content).

  Validation of Git repository, GitHub remote, existing config, `.gitignore`
  readability, and existing `.loomcode/` paths (rejecting file and dangling
  symlink collisions via `lstat` + `ensureDir` on existing entries) happens
  before any write, so failures leave the project untouched. Returns an `ok`
  result with the root path and created/kept flags, or a clear error string.

- `src/cli.ts` — First CLI entrypoint. `loomcode init` invokes
  `initializeProject({ cwd: process.cwd() }, ...)`, reports created vs kept
  items, and exits non-zero with a clear message on failure. Unknown, missing,
  or unexpected extra arguments exit with status `2` and usage guidance.
- `commands/init.md` — Human-facing command that runs the clean plugin CLI
  invocation and reports its output, never editing protected files by hand.

## Why Config Has No `versionFiles` Requirement

`versionFiles` is optional on input and defaults to `[]`, matching R2.3. The
default serializer always writes `versionFiles: []` (and `checks: []`) so the
created `loomcode.config.json` shows the documented default fields explicitly
for the developer to edit.
