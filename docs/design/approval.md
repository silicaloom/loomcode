# Design: `/loomcode:approve` and drift detection (Story 4)

This note records the non-obvious module-level decisions for content-hash
approval, the story-start approval gate, and the simple AI write guard.

## Approval record (`core/approval`)

- The approval record lives in the tracked `loomcode.approvals.json` at the
  repository root. It has exactly `{ schemaVersion: 1, files }` where `files`
  maps the four approval targets (`docs/requirements.md`,
  `docs/architecture.md`, `docs/backlog.md`, `loomcode.config.json`) to their
  content hashes. Unknown fields, unknown/missing paths, and non-lowercase
  64-character hex values are rejected; invalid JSON and schema errors fail
  closed rather than being treated as draft.
- Hashes are SHA-256 of the UTF-8 file content with CRLF (`\r\n`) line endings
  normalized to LF (`\n`) — no config reserialization — so checkout line-ending
  conversion (such as `core.autocrlf`) does not invalidate approval across
  clones. `core/hash` provides `sha256Hex`, `normalizeLineEndings`, and
  `sha256NormalizedHex`; `core/config` exports `hashConfig` using the
  normalized hash for the config hash used by both approval and later
  verification evidence.
- Serialization is canonical: fixed target order, two-space indentation, and a
  trailing newline. The record contains no timestamp, so re-running approval
  on unchanged files produces identical bytes and needs no new commit. The
  idempotency check compares the existing record after CRLF normalization so a
  CRLF checkout (such as `core.autocrlf=true`) is also treated as unchanged.
- Derived state is computed by comparing recorded hashes to current file
  contents: no record means `draft`, all four hashes matching means `approved`,
  and any mismatch or missing target file means `stale` with the drifted paths
  listed. Planning documents are never edited to carry a status field.

## `app/approve` and CLI surfaces

- `approveProject` resolves the repository root, then selects the unique GitHub
  remote from the effective Git config (local, global, and included files;
  `getRemotes` first verifies the directory is inside a repository): every
  configured fetch URL and push URL (all repeated `url` and `pushurl` values)
  must pass `isGitHubRemoteUrl`, and zero or multiple candidates fail closed
  before writing. Raw configured URLs are read with
  `git config --includes --get-regexp` rather than `git remote -v` so included
  or global push destinations cannot hide a non-GitHub destination. Transport
  time `url.*.insteadOf` rewrites are trusted local Git configuration (the e2e
  suite uses them to route GitHub URLs to local bare repositories) and are not
  validated. The selected remote is fetched with `--prune`, an explicit
  `+refs/heads/*:refs/remotes/<remote>/*` refspec and `--tags` (fail closed on
  error) so single-branch clones and remotes without a wildcard fetch refspec
  still see every remote branch, remote tags are refreshed, and local-only tags
  are not deleted by prune; remote branch names are parsed by stripping the
  exact `refs/remotes/<remote>/` prefix so remote names containing `/` work. The base
  branch is then resolved from local branches and pruned remote refs scoped to
  that remote: a unique `release/vX.Y.Z` branch wins, otherwise `main`;
  release branch names are matched with `core/version`'s `parseReleaseBranch`
  (so invalid versions such as leading zeros are not treated as release
  branches, keeping approve and story selection identical); multiple release
  branches fail closed as ambiguous. Approval must run on the
  active base branch (detached HEAD and other branches are rejected) with a
  clean working tree, so approved hashes always correspond to committed
  content visible to clones.
- All four targets must be regular files, must not traverse a symlinked
  directory component, and must already be tracked by Git (ignored or
  untracked targets fail closed so approval is visible to clones);
  `loomcode.config.json` must pass `parseConfig` before anything is written.
  The existing `loomcode.approvals.json` must be absent or a regular file.
  Symlinks and non-regular entries at the record or target path are rejected
  without following or overwriting them. The record is written, committed alone
  as `chore: record LoomCode approval`, and pushed to
  `<selected remote> <base branch>`.
- Idempotent retry: if the existing tracked record already equals the desired
  record (ignoring CRLF vs LF line endings), no write or commit happens and
  the push is retried. An
  existing untracked record (including an ignored one) fails closed before any
  write or push; non-ignored untracked files already fail the clean-tree gate.
  If pushing fails after a commit, the local commit remains and a retry only
  pushes. If the commit fails, the previous record bytes are restored (or the
  new file is removed) before failing, and `adapters/git-cli` unstages the path
  so the clean-tree precondition holds for the retry.
- `checkApproval` is the read-only gate used by story start (Story 5) and by
  the plan skill. When a record exists it must be tracked and its worktree blob
  hash must equal the `HEAD` blob hash (`rev-parse --verify HEAD:<path>` versus
  `hash-object --path=<path>`, which applies checkout filters and ignores
  `assume-unchanged`/`skip-worktree` index flags), otherwise the check fails
  closed so a local-only record cannot report approval that clones would not
  see. It is exposed as
  `loomcode approval-status`: it prints the derived state and drifted files and
  exits 0 only for `approved`. It is kept separate from the developer-only
  `loomcode approve` subcommand so agent flows can call it without triggering
  developer confirmation rules and never call `approve`.
- Greenfield exception: whether checks are recorded during the Walking
  Skeleton changes `loomcode.config.json`, so approval becomes `stale` and
  blocks starting the next story until re-approval. Approval is a story-start
  gate only and does not block the in-progress story from completing; Story 5
  consumes `checkApproval` at story start.

## Developer-only command and permissions

- `commands/approve.md` sets `disable-model-invocation: true` in its
  frontmatter and requires the agent to list the four files, show the active
  base branch (determined from the current branch and selected remote's
  `release/vX.Y.Z` refs, otherwise `main`), and wait for explicit developer
  confirmation before running the CLI. It runs the CLI as a normal Bash
  command (not via inline `!` injection) so the `ask` permission rule prompts
  the developer.
- `README.md` recommends `permissions.ask` rules
  `Bash(node *src/cli.ts*approve*)` and `Bash(node *src/cli.ts*release*)`.
  Wildcards absorb the install path and quoting because
  `${CLAUDE_PLUGIN_ROOT}` is not expanded in `settings.json` permission rules;
  `ask` rules apply in auto mode and also prompt when the developer-invoked
  slash command runs the CLI. Skills and other commands never invoke the
  developer-only `approve`/`release` CLI subcommands.

## PreToolUse path guard

- `hooks/hooks.json` registers one `PreToolUse` hook in exec form
  (`command: "node"`, `args: ["${CLAUDE_PLUGIN_ROOT}/src/hooks/claude-code/pre-tool-use.ts"]`)
  with the exact matcher `^(Write|Edit|MultiEdit|NotebookEdit)$`, a 10-second
  timeout, and `onFailure: "block"`, so crashes, load failures, and timeouts
  fail closed rather than silently disabling the guard. The hook receives the
  event JSON on stdin (there are no event-derived positional arguments).
- `src/hooks/claude-code/pre-tool-use.ts` reads stdin, resolves the repository
  root from the payload `cwd` via `GitPort`, and calls the pure path rule in
  `core/approval-guard.ts`. `adapters/git-cli.getRepositoryRoot` returns `null`
  only when no `.git` marker exists in the directory or its ancestors and
  throws when Git fails for a directory that has a `.git` marker (such as
  broken repository metadata); if the Git root lookup throws, the hook fails
  closed with a denial; the whole entrypoint is wrapped so any unexpected
  failure still emits a denial (or exits 2 if even that cannot be emitted).
  The guard collects every non-empty `file_path` and `notebook_path` value
  (not just the first), resolves relative paths against the payload `cwd`,
  normalizes separators, dot segments, Windows drive, drive-relative,
  root-relative, UNC, long-path, trailing-dot/space, and stream-suffix forms,
  and compares root-relative paths case-insensitively. It denies paths whose
  root-relative path is `loomcode.approvals.json` or
  `.loomcode`/`.loomcode/...`.
- The entrypoint also canonicalizes the repository root, payload cwd, and each
  target through `realpath` (walking up until an existing ancestor for a target
  that does not exist yet, while preserving the final component; dangling final
  symlinks are detected with `lstat` and resolved with `readlink`, with a
  depth limit that fails closed on link cycles) and applies the same rule to
  the canonical paths, closing symlinked workspace and repository directory
  aliases. It resolves each target's nearest existing ancestor repository root
  and applies the same protection to nested repositories whenever that root
  differs from the current repository root, including when the payload cwd is
  inside an outer Git repository. A denial is emitted as one JSON object on
  stdout with exit 0: `hookSpecificOutput.permissionDecision = "deny"` and a
  reason naming the protected paths. Allowed paths, non-write tools, missing
  paths, malformed JSON, and non-object payloads produce no decision and exit 0.
- This is a simple path-based guard for normal AI file-tool use, not a
  sandbox: it does not inspect or parse shell commands (Bash writes are
  delegated to Claude Code permissions/sandboxing). `Bash` is not matched by
  the hook registration.

## Ports, adapters, and tests

- `ports/git` gains current-branch, remote, fetch/prune, branch-name,
  clean-tree, tracked-file, committed-clean-file, single-path commit, and
  branch-push operations; `adapters/git-cli` implements them with
  `git symbolic-ref`, `git config --includes --get-regexp` after a
  `rev-parse --git-dir` check (returning all configured fetch and push URLs
  per remote across config scopes), `git fetch --prune <remote>
+refs/heads/*:refs/remotes/<remote>/* --tags`, `for-each-ref` scoped to the
  selected remote, `status --porcelain --untracked-files=all`,
  `ls-files --error-unmatch`, `ls-files` + `rev-parse HEAD:<path>` +
  `hash-object --path=<path>` for `isFileCommittedClean`, `add` +
  `commit -- <path>`, and
  `push <remote> <branch>`. `ports/fs` gains
  `entryKind` (via `lstat`, so symlinks are reported without being followed)
  and atomic writes via a unique temporary file and rename, so writing never
  follows a final-component symlink; the temporary file is removed if either
  the write or rename fails, and `remove` supports commit rollback.
- Unit tests use in-memory fakes for deterministic failure/retry cases; CLI
  e2e tests configure a GitHub remote URL rewritten with
  `url.<local-bare>.insteadOf` so push validation passes while transport stays
  local, and verify commit/push, fresh-clone visibility, release branches,
  remote fetch/prune resolution, named remotes, re-approval, dirty-tree
  rejection, symlink rejection, untracked-target and untracked-record
  rejection, extra non-GitHub push URLs, and push-failure retry. Hook tests invoke the entrypoint as a subprocess
  with stdin JSON plus pure guard tests covering case variants, multiple path
  fields, cwd-relative paths, Windows forms, nested repositories, Git lookup
  failures, and symlink aliases. Packaging tests assert the command
  frontmatter, hook registration and fail-closed settings, README permission
  rules, and that no other skill or command invokes `approve`/`release`.
