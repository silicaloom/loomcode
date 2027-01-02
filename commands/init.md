---
description: Initialize LoomCode in the current repository
---

Read the `/loomcode:init` skill instructions directly from `${CLAUDE_PLUGIN_ROOT}/skills/init/SKILL.md` with the Read tool and follow them exactly (do not invoke the Skill tool). Because Read returns the raw file, replace any `CLAUDE_PLUGIN_ROOT` plugin-root placeholder in the skill text with the plugin root directory `${CLAUDE_PLUGIN_ROOT}`, and resolve relative skill references against `${CLAUDE_PLUGIN_ROOT}/skills/init/`. Initialize the LoomCode layout in the current Git repository. Run from the target project, record only developer-confirmed checks, and stop after reporting the result. Do not approve planning documents.
