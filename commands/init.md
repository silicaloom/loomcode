---
description: Initialize LoomCode in the current repository
---

Initialize the LoomCode layout in the current Git repository by running the plugin CLI:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" init
```

- Run the command from the target project. LoomCode resolves the repository root through Git.
- If the command exits non-zero, show the error and stop. Do not create or edit `loomcode.config.json`, `.gitignore`, or `.loomcode/` yourself; the CLI owns the layout.
- Report the created/preserved layout from the command output to the developer.
