---
description: Record content-hash approval of the planning documents and config
disable-model-invocation: true
---

Developer-only approval command. Do not call this command or the `approve` CLI subcommand from autonomous agent turns, other skills, or other commands.

Work from the target repository root. Before running the CLI, list the four files whose content hashes will be recorded (`docs/requirements.md`, `docs/architecture.md`, `docs/backlog.md`, `loomcode.config.json`), show the active base branch, and wait for explicit developer confirmation. Determine the active base branch from the repository's current branch and remote refs: the selected GitHub remote's unique `release/vX.Y.Z` branch takes precedence over `main`.

After confirmation, run the approval CLI as a normal Bash command so Claude Code's `ask` permission rule prompts the developer:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" approve
```

Show the command output or error and stop. The CLI owns `loomcode.approvals.json`, the commit on the active base branch, and the push; never edit `loomcode.approvals.json` or the planning documents yourself. Re-running approval after a confirmed change replaces the recorded hashes.
