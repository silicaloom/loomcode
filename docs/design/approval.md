# Design: `/loomcode:approve` and drift detection (Story 4)

This note records the non-obvious module-level decisions for content-hash
approval, the story-start approval gate, and the simple AI write guard.
Story 13 removed `docs/backlog.md` from the approval hash lock so backlog
refinements do not invalidate approval or require re-approval. Story 16 adds
one-step approval bundling of allowlisted local planning/config/init changes.

## Approval record (`core/approval`)

- The approval record lives in the tracked `loomcode.approvals.json` at the
  repository root. It has exactly `{ schemaVersion: 1, files }` where `files`
  maps the three approval targets (`docs/requirements.md`,
  `docs/architecture.md`, `loomcode.config.json`) to their content hashes.
  `docs/backlog.md` is not approval-locked and has no key in the record.
  Unknown fields, unknown/missing paths, and non-lowercase 64-character hex
  values are rejected; invalid JSON and schema errors fail closed rather than
  being treated as draft. A legacy four-key record that still includes
  `docs/backlog.md` fails closed as invalid (unknown path) until
  `/loomcode:approve` replaces it cleanly with the three-key format.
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
  contents: no record means `draft`, all three hashes matching means `approved`,
  and any mismatch or missing target file means `stale` with the drifted paths
  listed. `docs/backlog.md` changes or removal do not affect derived state.
  Planning documents are never edited to carry a status field.

## One-step approval bundling (Story 16)

- `core/approval` exports the exact planning/init allowlist
  (`APPROVAL_BUNDLE_PATHS`: `docs/requirements.md`, `docs/architecture.md`,
  `docs/backlog.md`, `loomcode.config.json`, `.gitignore`, and
  `.claude/settings.json`), `isApprovalBundlePath`, and
  `validatePendingApprovalPaths`. The allowlist is an exact path match (no
  nested paths, case variants, or whitespace variants). A pending approval
  branch is valid when its changed-path set is non-empty and every path is in
  the allowlist or is `loomcode.approvals.json`; a subset does not have to
  include `loomcode.approvals.json`, but any extra path (including an empty
  diff) fails closed with the sorted outside paths.
- `resolveApprovalBase` replaces the clean-only precondition with a working
  tree inspection through `GitPort.getWorkingTreeChanges` (`git status
--porcelain=v1 -z --untracked-files=all --no-renames` parsed by NUL so
  whitespace paths and deletions are exact). Conflicts, and any changed or
  non-ignored untracked path outside the allowlist, fail closed before the
  base sync, branch creation, or any file write. Ignored files outside the
  allowlist (`.loomcode/`, `.claude/settings.local.json`, dependencies) do not
  appear in status and therefore do not block. A clean working tree keeps the
  existing behavior; a non-empty allowlisted change set switches to bundle
  mode.
- Bundle mode snapshots every allowlisted working-tree change before
  switching branches: regular file content or a deleted/missing marker,
  rejected when the entry is a symlink, directory, or other non-regular type
  (symlinked directory components are rejected by the existing file readers).
  Untracked non-ignored allowlisted targets are allowed and hashed from their
  working-tree bytes; ignored untracked allowlisted targets never appear in
  status and still fail closed as not tracked, while ignored untracked
  non-target allowlisted files are not bundled. A tracked target that differs
  from `HEAD` but is not listed in working-tree changes (for example hidden by
  `assume-unchanged`/`skip-worktree`) still fails closed. Deletions of
  non-target allowlisted files are bundled; a deleted required target fails as
  missing. Invalid `loomcode.config.json` still fails before branch creation.
- In bundle mode `loomcode/approval` is created from the base head, which
  carries the dirty and untracked drafts onto the new branch, the record is
  written, and a single `commitPaths` commit stages and commits the sorted
  union of the local allowlisted changed paths and
  `loomcode.approvals.json` (`git add -A -- <paths>` then `git commit --
<paths>`; a commit failure unstages only those paths and leaves the
  worktree intact). The existing early already-approved return is skipped
  whenever allowlisted local changes exist, even if the record bytes already
  match. Any local allowlisted change alongside a pending approval branch
  (local or remote, unmerged `loomcode/approval`) fails closed before switching
  branches, so a retry cannot mix new drafts with a pending approval commit.
- Bundle rollback for any failure before push completes force-switches back to
  the active base branch (`GitPort.forceSwitchBranch`, `git switch --force`),
  restores every snapshotted draft (writing regular files after ensuring the
  parent directory exists and removing draft deletions), and deletes the newly
  created local `loomcode/approval` branch. Staging state is intentionally not
  restored; only the developer's uncommitted/untracked file contents and
  deletions are preserved. Clean-tree mode keeps its existing behavior,
  including retaining the local approval commit after a push failure because
  there are no draft edits to restore. Once push succeeds, failures during PR
  update or merge leave the pushed branch and open PR intact with the base
  branch clean for an idempotent retry.
- An existing open approval PR is updated through
  `GitHubPort.updatePullRequest` with the same deterministic title and body
  before merging with `--merge --match-head-commit`. When a pending branch is
  reused without local edits, the approval record is recomputed from the
  checked-out pending branch content before the commit stage only when the
  pending branch changed an approval target, so retrying a bundled approval PR
  keeps the draft content and its matching 3-key record instead of hashing the
  older base-branch files. A pending branch that changed only non-target
  allowlisted files or `loomcode.approvals.json` keeps the record prepared from
  current base-branch content, so a concurrent base advance on a locked target
  does not become a post-merge stale approval. If that recomputation fails
  after switching to a newly created local copy of a remote-only pending
  branch, approve returns to the base branch, deletes the new local branch,
  and reports cleanup problems.
- `inspectPendingApprovalBranch` uses `validatePendingApprovalPaths` before
  reusing or merging a pending local or remote branch, refusing extra paths
  and empty diffs.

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
  validated. All fetch and push URLs of the selected remote must also resolve
  through `core/github-remote.ts`'s `githubRepositorySlug` to a single
  `owner/repository` slug (compared case-insensitively); that slug is passed to
  every `gh pr` call as `--repo` so `gh` cannot target a different repository
  from the selected remote. The selected remote is fetched with `--prune`, an explicit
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
  clean working tree (existing behavior) or local uncommitted/untracked changes
  strictly within the planning/init allowlist, and the active base branch is
  synced from the selected remote before any approval work (fail closed when
  the local base branch is ahead or diverged), so approved hashes always
  correspond to committed content visible to clones. This also keeps approval
  compatible with PR-only branch protection rules that reject direct pushes to
  `main` and `release/*`.
- The three approval targets must be regular files, must not traverse a
  symlinked directory component, and must be hashed from working-tree bytes;
  `loomcode.config.json` must pass `parseConfig` before anything is written. In
  clean-tree mode targets must already be tracked by Git and match `HEAD`
  (checked with `isFileCommittedClean`, so `assume-unchanged` or
  `skip-worktree` entries cannot smuggle uncommitted bytes into the hashes;
  ignored or untracked targets fail closed so approval is visible to clones).
  In bundle mode dirty or non-ignored untracked allowlisted targets are hashed
  from the working tree bytes that are committed with the record; a target
  that is not committed clean and is absent from working-tree changes still
  fails closed.
  The existing `loomcode.approvals.json` must be absent or a regular file.
  Symlinks and non-regular entries at the record or target path are rejected
  without following or overwriting them.
- Approval is submitted through a pull request on the dedicated branch
  `loomcode/approval`: the record (alone in clean-tree mode, or together with
  allowlisted local drafts in bundle mode) is written and committed as
  `chore: record LoomCode approval` on that branch, the CLI returns to the
  active base branch, pushes `loomcode/approval` to the selected remote, finds
  an existing open pull request for `loomcode/approval -> <base branch>` and
  updates it (`updatePullRequest`) or creates one (`chore: record LoomCode
approval`), and merges it with an explicit merge commit matched to the exact
  approval branch head SHA (`gh pr merge --merge --match-head-commit`), all
  scoped to the selected repository with `--repo`. Before reusing or merging
  any pending local or remote `loomcode/approval` branch, approve inspects
  `git diff --name-only --no-renames --ignore-submodules=none -z <base head>...<branch head> --`
  (NUL-delimited, without trimming or line splitting, so whitespace-bearing
  paths and submodule changes are preserved) and refuses to proceed unless the
  branch's changed path set is a non-empty subset of the planning/init
  allowlist plus `loomcode.approvals.json`; extra paths, an empty diff, and
  diff errors fail closed, so unexpected history on a stale branch cannot be
  merged into the protected base branch. After the
  merge it fetches and syncs the local base branch from the remote, verifies
  that `loomcode.approvals.json` is a regular file whose normalized bytes equal
  the desired record and is committed clean on the base branch, then re-reads
  and re-hashes all three committed-clean targets on the synced base and fails
  closed if the landed record no longer matches them (catching a concurrent
  base-branch advance that makes the approval stale). It then deletes the local
  and remote `loomcode/approval`
  branches best-effort and reports deletion failures as warnings without failing
  approval. Approval branches whose heads are ancestors of the base head are
  treated as already merged regardless of whether best-effort deletion
  succeeds: if the record is current and committed clean, the early idempotent
  return succeeds with warnings rather than retrying a no-op pull request; a
  lingering merged local branch blocks creating a new approval branch until it
  is deleted, while a lingering merged remote branch is safely fast-forwarded
  by the next push.
- Pending branch preparation reconciles local and remote `loomcode/approval`
  branches instead of dead-ending retries: equal heads reuse the local branch;
  when the local branch is an ancestor of the remote branch, the remote content
  is validated and the stale local branch is replaced from
  `refs/remotes/<remote>/loomcode/approval`; when the remote branch is an
  ancestor of the local branch, the local branch is reused and the push
  fast-forwards the remote; diverged branches fail closed and instruct the
  developer to delete one. A remote-only pending branch is created locally
  from its remote-tracking ref, and otherwise the branch is created from the
  base branch. Any error after switching to the approval branch (inspecting,
  reading, writing, committing, or resolving the branch head) returns to the
  active base branch, restores the previous record bytes when no commit
  succeeded, deletes a branch created by this run when no commit succeeded, and
  reports cleanup problems. Once a commit succeeds, a branch created by this
  run is kept so push and pull-request retries can resume.
- Idempotent retry: if the existing tracked record already equals the desired
  record (ignoring CRLF vs LF line endings), no unmerged pending approval
  branch remains, no local allowlisted changes exist, and the record is
  committed clean on the base branch, no write, commit, push, or pull request
  happens and the command reports the record as already on the base branch. An
  existing untracked record (including an ignored one) fails closed before any
  write or push; non-ignored untracked files are only accepted when inside the
  allowlist. If pushing fails after a clean-mode commit, the local approval
  branch commit remains (the base worktree stays clean) and a retry only pushes
  and continues with the pull request; bundle mode rolls back to the base branch
  with drafts intact and deletes the new branch. If pull-request lookup,
  creation, update, or merging fails after the push, the branch and any open
  pull request remain for a retry; the merge error names the pull request so
  the developer can merge it manually (for example when branch protection
  requires review) and re-run approval, after which the merged local branch is
  cleaned up and the already-landed record returns idempotently. If the merge
  succeeds but fetching or syncing the base fails, a retry reconciles the base
  branch. If the commit fails in clean mode, the previous record bytes are
  restored (or the new file is removed) before failing, and `adapters/git-cli`
  unstages the path so the clean-tree precondition holds for the retry; a
  branch created by this run is deleted and an existing pending branch is kept.
- Replacing a legacy four-key record is intentionally allowed: `approveProject`
  compares the existing record's normalized bytes with the canonical three-key
  serialization rather than parsing it, so `/loomcode:approve` overwrites the
  legacy record on the approval branch and lands the new format; `checkApproval`
  and every other consumer fail closed on the legacy record in the meantime.
- `checkApproval` is the read-only gate used by story start (Story 5) and by
  the plan skill. When a record exists it must be tracked and its worktree blob
  hash must equal the `HEAD` blob hash (`rev-parse --verify HEAD:<path>` versus
  `hash-object --path=<path>`, which applies checkout filters and ignores
  `assume-unchanged`/`skip-worktree` index flags), otherwise the check fails
  closed so a local-only record cannot report approval that clones would not
  see. When the derived state is `approved`, every target must also pass the
  same committed-clean check, so an untracked or ignored worktree copy cannot
  satisfy the approval gate when the committed target differs; ordinary
  worktree drift still reports `stale`. It is exposed as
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
  frontmatter and requires the agent to list the three locked files
  (`docs/requirements.md`, `docs/architecture.md`, `loomcode.config.json`),
  note that `docs/backlog.md` is not approval-locked, show the active
  base branch (determined from the current branch and selected remote's
  `release/vX.Y.Z` refs, otherwise `main`), list any pending allowlisted local
  edits (`docs/requirements.md`, `docs/architecture.md`, `docs/backlog.md`,
  `loomcode.config.json`, `.gitignore`, `.claude/settings.json`), and wait for
  explicit developer confirmation before running the CLI. It runs the CLI as a
  normal Bash command (not via inline `!` injection) so the `ask` permission
  rule prompts the developer.
- `README.md` documents the `permissions.ask` rules scaffolded by
  `/loomcode:init` into tracked `.claude/settings.json`:
  `Bash(node *src/cli.ts*approve*)`, `Bash(node *src/cli.ts*release*)`,
  `Bash(git push*)`, and `Bash(gh pr merge*)` (see
  `docs/design/claude-settings.md`). Wildcards absorb the install path and
  quoting because `${CLAUDE_PLUGIN_ROOT}` is not expanded in `settings.json`
  permission rules; `ask` rules apply in auto mode and also prompt when the
  developer-invoked slash command runs the CLI. Skills and other commands never
  invoke the developer-only `approve`/`release` CLI subcommands.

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
  root-relative path is `loomcode.approvals.json`, `.claude/settings.json`,
  `.claude/settings.local.json`, or `.loomcode`/`.loomcode/...`.
- The entrypoint also canonicalizes the repository root, payload cwd, and each
  target through `realpath` (walking up until an existing ancestor for a target
  that does not exist yet, while preserving the final component; dangling final
  and intermediate directory symlinks are detected with `lstat` and resolved
  with `readlink`, with a depth limit that fails closed on link cycles) and
  applies the same rule to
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

- `ports/github` defines the minimal GitHub pull request port used by approve:
  find an open pull request by repository/head/base, create a pull request for
  a repository/head/base, and merge a pull request matched to the repository,
  number, and expected head commit. `adapters/gh-cli` implements it through the
  `gh` CLI: `gh pr list --repo <owner/repo> --head <head> --base <base>
--state open --json number,url,headRefName,baseRefName,isCrossRepository
--limit 1000` with exact head/base filtering, cross-repository PR skipping,
  shape validation, and duplicate rejection; `gh pr create --repo <owner/repo>
--base <base> --head <head> --title <title> --body-file -` (with the body passed
  over stdin to avoid command-line length limits) parsing and
  validating that the resulting URL belongs to the target repository; and
  `gh pr merge <number> --repo <owner/repo> --merge --match-head-commit <sha>`.
  It fails closed on non-zero exits or malformed output and does not use
  `process` itself.
- `ports/git` gains current-branch, remote, fetch/prune, branch-name,
  clean-tree, working-tree-change, tracked-file, committed-clean-file,
  single-path and multi-path commit, changed-path queries,
  branch-switch/force-switch/creation/deletion, ref/ancestor queries, remote
  sync, and branch-push operations; `adapters/git-cli` implements them with
  `git symbolic-ref`, `git config --includes --get-regexp` after a
  `rev-parse --git-dir` check (returning all configured fetch and push URLs
  per remote across config scopes), `git fetch --prune <remote>
+refs/heads/*:refs/remotes/<remote>/* --tags`, `for-each-ref` scoped to the
  selected remote, `status --porcelain --untracked-files=all`,
  `status --porcelain=v1 -z --untracked-files=all --no-renames` for
  `getWorkingTreeChanges`, `ls-files --error-unmatch`, `ls-files` +
  `rev-parse HEAD:<path>` + `hash-object --path=<path>` for
  `isFileCommittedClean`, `git diff --name-only --no-renames
--ignore-submodules=none -z <from>...<to> --` for `getChangedPaths`,
  `add -A -- <paths>` + `commit -- <paths>` for `commitPaths` (with commitFile
  delegating to it), `switch --force <branch>` for `forceSwitchBranch`, and
  `push <remote> <branch>`. `ports/fs` gains `entryKind` (via `lstat`, so
  symlinks are reported without being followed) and atomic writes via a unique
  temporary file and rename, so writing never follows a final-component
  symlink; the temporary file is removed if either the write or rename fails,
  and `remove` supports commit rollback.
- Unit tests use in-memory fakes (`InMemoryGit` and `InMemoryGitHub`) for
  deterministic branch/PR failure and retry cases; CLI e2e tests configure a
  GitHub remote URL rewritten with `url.<local-bare>.insteadOf` so push
  validation passes while transport stays local, and prepend a fake `gh`
  executable to `PATH` that maintains pull request state in the repository's
  Git directory and merges PRs into the local bare origin with a merge commit.
  They verify approval branch commit/push/merge, fresh-clone visibility, release
  branches, remote fetch/prune resolution, named remotes, re-approval,
  dirty-tree rejection for outside-allowlist paths, target working-tree
  mismatch rejection, symlink rejection, legacy four-key rejection and clean
  replacement, untracked-target and untracked-record rejection, extra
  non-GitHub push URLs, push-failure retry, bundle rollback restoring
  dirty/untracked/deleted drafts, pending allowlisted subset validation,
  manual-merge rerun, rejecting pending branches with unexpected whitespace
  paths and non-regular record entries, re-approval fast-forwarding a lingering
  merged remote branch, merging a pending PR after the base branch advances,
  persistent remote branch deletion failure idempotency, post-merge
  stale-target rejection, and ahead/diverged base rejection; adapter tests
  verify `gh` command arguments, output parsing, repository URL matching,
  cross-repository filtering, duplicate rejection, exact NUL-delimited
  `getChangedPaths` including whitespace paths and submodule changes under
  diff config, NUL-delimited `getWorkingTreeChanges` kinds including staged
  additions, deletions, and conflicts, multi-path `commitPaths`,
  `forceSwitchBranch`, repository slug parsing, and
  failure handling. Hook tests
  invoke the entrypoint as a subprocess
  with stdin JSON plus pure guard tests covering case variants, multiple path
  fields, cwd-relative paths, Windows forms, nested repositories, Git lookup
  failures, and symlink aliases. Packaging tests assert the command
  frontmatter, hook registration and fail-closed settings, README permission
  rules, and that no other skill or command invokes `approve`/`release`.
