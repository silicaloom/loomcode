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
- Hashes are SHA-256 of the exact file content (UTF-8) — no normalization and
  no canonical config reserialization. `core/hash` provides the shared
  `sha256Hex`, and `core/config` exports `hashConfig` for the config hash used
  by both approval and later verification evidence.
- Serialization is canonical: fixed target order, two-space indentation, and a
  trailing newline. The record contains no timestamp, so re-running approval
  on unchanged files produces identical bytes and needs no new commit.
- Derived state is computed by comparing recorded hashes to current file
  contents: no record means `draft`, all four hashes matching means `approved`,
  and any mismatch or missing target file means `stale` with the drifted paths
  listed. Planning documents are never edited to carry a status field.

## `app/approve` and CLI surfaces

- `approveProject` resolves the repository root, then resolves the active base
  branch from local and remote branch names: a unique `release/vX.Y.Z` branch
  wins, otherwise `main`; multiple release branches fail closed as ambiguous.
  Approval must run on the active base branch (detached HEAD and other branches
  are rejected) with a clean working tree, so approved hashes always
  correspond to committed content visible to clones.
- All four files must exist and `loomcode.config.json` must pass `parseConfig`
  before anything is written. The record is written, committed alone as
  `chore: record LoomCode approval`, and pushed to `origin <base branch>`.
- Idempotent retry: if the existing record bytes already equal the desired
  bytes, no write or commit happens and the push is retried. If pushing fails
  after a commit, the local commit remains and a retry only pushes. If the
  commit fails, the previous record bytes are restored (or the new file is
  removed) before failing, and `adapters/git-cli` unstages the path so the
  clean-tree precondition holds for the retry.
- `checkApproval` is the read-only gate used by story start (Story 5) and by
  the plan skill. It is exposed as `loomcode approval-status`: it prints the
  derived state and drifted files and exits 0 only for `approved`. It is kept
  separate from the developer-only `loomcode approve` subcommand so agent
  flows can call it without triggering developer confirmation rules and never
  call `approve`.
- Greenfield exception: whether checks are recorded during the Walking
  Skeleton changes `loomcode.config.json`, so approval becomes `stale` and
  blocks starting the next story until re-approval. Approval is a story-start
  gate only and does not block the in-progress story from completing; Story 5
  consumes `checkApproval` at story start.

## Developer-only command and permissions

- `commands/approve.md` sets `disable-model-invocation: true` in its
  frontmatter and requires the agent to list the four files, show the active
  base branch, and wait for explicit developer confirmation before running
  the CLI. It runs the CLI as a normal Bash command (not via inline `!`
  injection) so the `ask` permission rule prompts the developer.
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
  with the exact matcher `^(Write|Edit|MultiEdit|NotebookEdit)$`. The hook
  receives the event JSON on stdin (there are no event-derived positional
  arguments).
- `src/hooks/claude-code/pre-tool-use.ts` reads stdin, resolves the repository
  root from the payload `cwd` via `GitPort`, and calls the pure path rule in
  `core/approval-guard.ts`. The guard takes `file_path` (or defensively
  `notebook_path` for `NotebookEdit`), normalizes separators and relative
  segments against the repository root, and denies only paths whose
  root-relative path is `loomcode.approvals.json` or
  `.loomcode`/`.loomcode/...`.
- A denial is emitted as one JSON object on stdout with exit 0:
  `hookSpecificOutput.permissionDecision = "deny"` and a reason naming the
  protected paths. Allowed paths, non-write tools, missing paths, malformed
  JSON, and non-object payloads produce no decision and exit 0.
- This is a simple path-based guard for normal AI file-tool use, not a
  sandbox: it does not inspect or parse shell commands (Bash writes are
  delegated to Claude Code permissions/sandboxing) and does not resolve
  symlinks. `Bash` is not matched by the hook registration.

## Ports, adapters, and tests

- `ports/git` gains current-branch, branch-name, clean-tree, single-path
  commit, and branch-push operations; `adapters/git-cli` implements them with
  `git symbolic-ref`, `for-each-ref`, `status --porcelain`, `add` + `commit --
<path>`, and `push <remote> <branch>`. `ports/fs` gains `remove` for commit
  rollback.
- Unit tests use in-memory fakes for deterministic failure/retry cases; CLI
  e2e tests use a temporary repository with a local bare `origin` to verify
  commit/push, fresh-clone visibility, re-approval, dirty-tree rejection, and
  push-failure retry. Hook tests invoke the entrypoint as a subprocess with
  stdin JSON plus pure guard tests. Packaging tests assert the command
  frontmatter, hook registration, README permission rules, and that no other
  skill or command invokes `approve`/`release`.
