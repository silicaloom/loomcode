# Guard Module Design (`guard`)

Story 1 introduces the fail-closed `main` protection guardrail across the
layered architecture defined in `docs/architecture.md`.

## Layered Split

- `src/core/guard/shell.ts` — Pure, conservative shell lexer and segment
  splitter. Handles single/double quotes, backslash escapes and `\\\n` line
  continuations, command separators (`;`, `&&`, `||`, `|`, `&`, `\n`, subshells
  `(...)`, standalone brace groups `{ ... }`), word-attached brace expansion
  (`{a,b}`, marked with `hasExpansion`), redirections (including `<`/`<<`/`<<<`
  input tracking), nested command and process substitutions (`$(...)`, backticks,
  `<(...)`, `>(...)`), variable-expansion detection (`$...`), leading shell
  keywords (`!`, `if`, `then`, `else`, `elif`, `while`, `until`, `do`, `fi`,
  `done`, `esac`), `KEY=VALUE` env assignments, and common wrapper executables
  (`env` including `-`, `-S`/`--split-string` with split strings re-parsed as
  `env` invocations, short-flag clusters, `-C`/`--chdir`, `-a`, `-P`,
  `command`, `exec`, `nohup`, `time`, `sudo` including `-D`).
  Unclosed quotes or dangling escapes fail closed.
- `src/core/guard/index.ts` — Pure `main`-protection policy (`inspectShellCommand`
  and `evaluateShellCommand`). Parses `git` global flags before extracting the
  subcommand (flagging `-C`, `--git-dir`, and `--work-tree` overrides), tracks
  `cd`/`pushd` directory changes as cwd overrides for branch-dependent commands,
  recognizes `main`, `refs/heads/main`, and `heads/main`, tracks
  separator-aware active branch switches across `git checkout` / `git switch`
  segments (only trusting non-`main` switches chained with `&&` and resetting
  across `;`, `||`, `|`, `&`), recursively inspects `sh`/`bash`/`zsh -c`
  (stopping option scan at the first positional script filename, skipping
  value-taking shell options, handling `-c --`, denying dynamic `-c` and
  piped/redirected shell stdin), and propagates branch/cwd state from `eval`
  and `env -S` invocations.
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

- **`push`:** denies `--all`, `--branches`, `--mirror`, dynamic `$` refspecs,
  and any refspec or `--delete`/`-d` targeting `main`, `refs/heads/main`, or
  `heads/main` (including `:main` deletions and `+src:dst` force refspecs).
  Handles `--repo` / `--repo=` so positional `main` is never dropped as the
  remote. Bare `git push`, `git push <remote>`, matching `:`, and `HEAD`/`@`
  depend on the effective branch.
- **`branch`:** parses both exact flags and short flag clusters (`-Df`, `-fM`,
  etc.) for `d`/`D`/`f`/`m`/`M`/`c`/`C`; denies mutations targeting `main`,
  `refs/heads/main`, or `heads/main` (or dynamic `$` targets). Single-arg
  `-m`/`-M`/`-c`/`-C` depends on the effective branch.
- **`update-ref`:** denies `--stdin`, any argument targeting `main`,
  `refs/heads/main`, or `heads/main`, or dynamic `$` expansion; `HEAD`/`@`
  depends on the effective branch.
- **`merge`:** branch-dependent; denied when effective branch is `main` or
  unknown, or when `-C`/`--git-dir`/`--work-tree` overrides the repository.
- **`tag`:** read-only invocations (no positional args and no mutating flags, or
  `-l`/`--list`/`-v`/`--verify`) are allowed. Mutating invocations with an
  explicit `main`, `refs/heads/main`, or `heads/main`, or dynamic `$` target
  are always denied; otherwise branch-dependent (denied when effective branch
  is `main`, unknown, or overridden via `-C`/`--git-dir`/`--work-tree`).
- **Chained branch switching:** `git checkout main && git merge feat` and
  `git checkout main; git merge feat` mark `main` as possible so subsequent
  branch-dependent mutations are denied. Non-`main` switches are only trusted
  across `&&` chains with literal targets (never `-`, dynamic `$`, or across
  `;`/`||`/`|`/`&`). `eval` (stripping a single leading `--`) and `env -S`
  (re-parsing split strings through `env` option handling) propagate branch and
  cwd state across `&&`, and conservatively reset branch trust across non-`&&`
  separators (`;`, `||`, `|`, `&`, newlines), including empty `eval`. Nested
  `sh`/`bash`/`zsh -c` scripts and command substitutions propagate
  `main`/unknown branch switches conservatively to later segments, while
  child-shell `cd`/`pushd` does not alter the parent shell's cwd or branch.
  Any branch switch (including an unknown switch such as `git checkout -`)
  invalidates trust across later non-`&&` separators even if a chained `&&`
  switches back to the initial branch.

## Hook Failure Policy

`hooks/hooks.json` declares `"onFailure": "block"` and `"timeout": 10`, and
`pre-tool-use.ts` wraps both stdin reading and evaluation in `try/catch` to emit
an explicit JSON deny decision rather than relying on exit-code behavior alone.
