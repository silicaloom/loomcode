---
description: Initialize LoomCode in the current Git repository with a GitHub remote (config, local state layout, .gitignore)
---

Initialize LoomCode in the current project.

Run exactly this command from the project working directory, without shell
chaining, redirection, or subshells:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" init
```

Then report the created or kept layout from the command output:

- `loomcode.config.json` (created with defaults or kept unchanged)
- `.loomcode/` local state/evidence directories
- `.gitignore` entry for `.loomcode/`

If the command fails (not a Git repository, missing GitHub remote, invalid
existing config, or filesystem error), report the failure reason and stop. Do
not create or edit `loomcode.config.json`, `.loomcode/`, or `.gitignore` by
hand; the plugin CLI owns these files.
