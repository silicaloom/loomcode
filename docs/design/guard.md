# Guard Module Design (`guard`)

Story 1 introduces the fail-closed `main` protection guardrail across the
layered architecture defined in `docs/architecture.md`.

## Layered Split

- `src/core/guard/shell.ts` — Pure, conservative shell lexer and segment
  splitter. Handles single/double quotes, backslash escapes, command separators
  (`;`, `&&`, `||`, `|`, `&`, `\n`), nested command substitutions (`$(...)` and
  backticks), variable-expansion detection (`$...`), leading `KEY=VALUE` env
  assignments, and common wrapper executables (`env`, `command`, `exec`,
  `nohup`, `time`, `sudo`). Unclosed quotes or dangling escapes fail closed.
- `src/core/guard/index.ts` — Pure `main`-protection policy (`inspectShellCommand`
  and `evaluateShellCommand`). Parses `git` global flags before extracting the
  subcommand, tracks simulated active branch changes across chained
  `git checkout` / `git switch` segments, recursively inspects `sh`/`bash`/`zsh -c`
  and `eval` script strings, and denies uninspectable dynamic `eval` / `sh -c`
  commands or dynamic push/branch/update-ref targets.
- `src/ports/git.ts` — Narrow `GitPort` interface exposing only
  `getCurrentBranch(cwd: string): Promise<string | undefined>` for Story 1.
- `src/adapters/git-cli.ts` — Implements `GitPort` via `node:child_process`
  `execFile("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeout: 3000 })`.
  Returns `undefined` on error, empty output, or detached `HEAD`.
- `src/app/guard/index.ts` — `guardToolCall` orchestrates `core/guard` and
  lazy `GitPort` lookup. Returns immediately for decisions that do not depend
  on the current branch; queries `GitPort.getCurrentBranch` only for
  branch-dependent mutating commands (`git merge`, bare/HEAD `git push`,
  mutating `git tag` without an explicit `main` target) and fails closed if
  `cwd` is missing, the branch is `undefined`, or the lookup throws.
- `src/hooks/claude-code/pre-tool-use.ts` — Claude Code `PreToolUse` adapter.
  Strictly validates stdin JSON, invokes `guardToolCall` for `Bash` calls,
  emits `hookSpecificOutput.permissionDecision: "deny"` with exit code `0` on
  any deny or error, and emits empty stdout with exit code `0` on allow.

## Why Lazy Branch Resolution & `needs-branch`

`core/guard` returns a three-way `ShellEvaluation` (`allow`, `deny`, or
`needs-branch`) so pure unit tests stay synchronous and `app/guard` never
spawns `git` for ordinary shell commands (`ls`, `npm test`) or commands whose
target branch is already explicit (`git push origin main`,
`git push origin task/1-foo`). `evaluateShellCommand` collapses `needs-branch`
to `deny` when `currentBranch` is `undefined`, preserving fail-closed purity.

## Conservative `git` Policy (Story 1 Scope)

Story 1 guards `main` only (protected paths, `release/*`, raw `gh pr merge`,
raw non-`main` `git push`, and nested `claude` arrive in Stories 4 and 9):

- **`push`:** denies `--all`, `--mirror`, dynamic `$` refspecs, and any refspec
  or `--delete`/`-d` targeting `main` or `refs/heads/main` (including `:main`
  deletions and `+src:dst` force refspecs). Bare `git push`, `git push <remote>`,
  and `git push <remote> HEAD` depend on the effective branch.
- **`branch`:** denies `-d`/`-D`/`--delete`, `-f`/`--force`, `-m`/`-M`/`--move`,
  and `-c`/`-C`/`--copy` targeting `main` or `refs/heads/main` (or dynamic `$`
  targets with mutating flags).
- **`update-ref`:** denies any argument targeting `main`, `refs/heads/main`, or
  containing dynamic `$` expansion.
- **`merge`:** branch-dependent; denied when effective branch is `main` or
  unknown.
- **`tag`:** read-only invocations (no positional args and no mutating flags, or
  `-l`/`--list`/`-v`/`--verify`) are allowed. Mutating invocations with an
  explicit `main` / `refs/heads/main` target are always denied; otherwise
  branch-dependent (denied when effective branch is `main` or unknown).
- **Chained branch switching:** `git checkout main && git merge feat` and
  `git switch main && git tag v0.1.0` update the simulated effective branch for
  subsequent segments in the same command string, denying the mutation even if
  the repository started on a feature branch.

## Hook Failure Policy

`hooks/hooks.json` declares `"onFailure": "block"` and `"timeout": 10`, and
`pre-tool-use.ts` wraps both stdin reading and evaluation in `try/catch` to emit
an explicit JSON deny decision rather than relying on exit-code behavior alone.
