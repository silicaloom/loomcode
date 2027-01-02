---
description: Record content-hash approval of the locked planning documents and config
disable-model-invocation: true
---

Developer-only approval command. Do not call this command or the `approve` CLI subcommand from autonomous agent turns, other skills, or other commands.

Work from the target repository root. Before running the CLI, list the three locked files whose content hashes will be recorded (`docs/requirements.md`, `docs/architecture.md`, `loomcode.config.json`), note that `docs/backlog.md` is not approval-locked, show the active base branch, and list any pending allowlisted local edits (`docs/requirements.md`, `docs/architecture.md`, `docs/backlog.md`, `loomcode.config.json`, `.gitignore`, `.claude/settings.json`) that will be bundled with `loomcode.approvals.json` into the approval pull request, then wait for explicit developer confirmation. Determine the active base branch from the repository's current branch and remote refs: the selected GitHub remote's unique `release/vX.Y.Z` branch takes precedence over `main`.

After confirmation, run the approval CLI as a normal Bash command so Claude Code's `ask` permission rule prompts the developer:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" approve
```

Show the command output or error and stop. The CLI owns `loomcode.approvals.json`, the `loomcode/approval` branch, the approval commit, the push, and opening, updating, and merging the approval pull request into the active base branch through the GitHub CLI; never edit `loomcode.approvals.json` or the planning documents yourself. Local changes outside the planning/init allowlist fail closed before any branch or file write. Re-running approval after a confirmed change replaces the recorded hashes; a legacy four-key record is replaced cleanly with the three-key format. If the pull request cannot be merged automatically (for example, branch protection requires review), merge the reported pull request and re-run approval.
