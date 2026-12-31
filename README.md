# LoomCode

LoomCode is a Claude Code plugin for solo developers that turns ideas into
verified software releases. It pairs AI judgment (planning, just-in-time design,
TDD, independent review) with a small deterministic core: content-hash approval,
SHA-bound verification evidence, pre-push secret scanning, and exact-SHA merge
and release automation. It works with any target project language because the
target repository's own check commands are recorded as opaque shell commands.

## Requirements

- Node.js >= 24 (LoomCode runs TypeScript source directly with native type
  stripping; there is no build step and no runtime dependency install).
- Git and the GitHub CLI (`gh`) for target-project workflows.
- Claude Code >= 2.1.305 for `claude plugin validate --strict --profile directory`.

## Installation

Install from the LoomCode marketplace:

```bash
/plugin marketplace add silicaloom/loomcode
/plugin install loomcode@loomcode
```

For local development, load this working copy directly:

```bash
claude --plugin-dir .
```

## Commands

| Command             | Status             | Purpose                                                                                                                                                                                                                                     |
| ------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/loomcode:init`    | Available          | Create `loomcode.config.json` and `.loomcode/`, update `.gitignore` idempotently, and record developer-confirmed project checks (greenfield repositories keep `checks: []`).                                                                |
| `/loomcode:plan`    | Available          | Brainstorm and clarify an idea, ensure the layout is initialized idempotently, and draft `docs/requirements.md`, `docs/architecture.md`, and `docs/backlog.md` without approving them.                                                      |
| `/loomcode:approve` | Available          | Developer-only: record content-hash approval of the planning docs and config in `loomcode.approvals.json` through a pull request merged into the active base branch, and invalidate approval on drift.                                      |
| `/loomcode:story`   | Available          | Start the next uncompleted backlog story on a `task/<id>-<slug>` branch targeting `release/vX.Y.Z`, deriving completion from Git trailers, then run the story TDD loop (just-in-time design, red-test evidence, green, mandatory refactor). |
| `/loomcode:release` | Planned for v0.1.0 | Developer-only: verify all stories merged and release `vX.Y.Z`.                                                                                                                                                                             |

## `loomcode verify` CLI

Inside an active story on its `task/*` branch, with a clean working tree and at
least one configured check, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" verify
```

The CLI runs every configured check itself in order, records structured
verification evidence in `.loomcode/evidence/<story-id>/verification.json`
bound to the commit SHA and config hash, and exits non-zero when any check
fails (failing evidence is still recorded so an older passing record cannot be
mistaken for verification of the current commit).

For `behavior` stories, normal verification also requires valid red-test
evidence (see below) bound to the same config hash, with a red commit that is
an ancestor of the verified commit and a failing test check that is still
configured. `refactor` and `docs` stories are exempt.

### `verify --red` (TDD red phase)

After committing a failing test for the story acceptance criteria, run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" verify --red
```

Red-test mode runs only the configured `test` checks on the clean task branch,
records the failing checks in `.loomcode/evidence/<story-id>/red.json` bound to
the current commit SHA and config hash, and exits non-zero without writing red
evidence when every test check passes or no `test` check is configured. Red-test
evidence is recorded only through this CLI mode; never write or edit evidence
files by hand.

## `loomcode push` CLI

After verification passes, push the active story branch with the secret-scanned
CLI instead of a raw `git push`:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" push
```

`loomcode push` resolves the repository root, requires an active story on its
`task/*` branch with a clean working tree and a valid `loomcode.config.json`,
selects the single GitHub remote, scans the lines added by the story branch
relative to the recorded release branch, and only then pushes the branch. The
scan is a basic pre-push guard, not a replacement for dedicated secret
scanners: it uses a small curated set of common token patterns. It reports each
finding as `ruleId path:line` and never echoes the matched secret or the source
line. Any finding blocks the push with a non-zero exit. Failed Git, filesystem
or config queries fail closed.

The scan is enabled by default and is controlled by the `secretScan` boolean in
`loomcode.config.json`. Set `"secretScan": false` to skip the scan and push
directly (the CLI reports the scan as disabled); a disabled scan is accepted
only when `loomcode.approvals.json` approves the current config and planning
documents, so an unapproved config edit cannot silently bypass the scan.
`loomcode push` accepts no options or flags.

## Recommended Claude Code permission rules

LoomCode keeps its developer-only CLI subcommands out of autonomous AI turns
while leaving the developer-invoked `/loomcode:approve` and `/loomcode:release`
commands usable. Add explicit confirmation (`ask`) rules for their Bash
invocations to your Claude Code `settings.json`:

```json
{
  "permissions": {
    "ask": ["Bash(node *src/cli.ts*approve*)", "Bash(node *src/cli.ts*release*)"]
  }
}
```

The wildcards absorb the plugin install path and shell quoting because
`${CLAUDE_PLUGIN_ROOT}` is not expanded in `settings.json` permission rules.
These rules prompt for confirmation before an autonomous turn can invoke the
developer-only subcommands and also prompt once when the developer-invoked
command runs the CLI; the read-only `approval-status` check does not match
these rules and remains usable for validation. LoomCode also registers a
path-based `PreToolUse` hook that blocks AI file-tool writes to
`loomcode.approvals.json` and `.loomcode/` without inspecting shell commands;
shell-level protection remains delegated to Claude Code permissions and
sandboxing.

## Development

```bash
npm install
npm run verify
```

`npm run verify` runs type checking, linting, formatting check, unit and
end-to-end tests, coverage, and plugin validation
(`claude plugin validate --strict --profile directory .`). See
`.claude/CLAUDE.md` for repository layout and conventions.

## License

[MIT](LICENSE)
