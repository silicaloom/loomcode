---
description: Clarify an idea into draft requirements, thin architecture, and a vertical backlog
---

Read the `/loomcode:plan` skill instructions directly from `${CLAUDE_PLUGIN_ROOT}/skills/plan/SKILL.md` with the Read tool and follow them exactly (do not invoke the Skill tool). Because Read returns the raw file, replace any `CLAUDE_PLUGIN_ROOT` plugin-root placeholder in the skill text with the plugin root directory `${CLAUDE_PLUGIN_ROOT}`, and resolve relative skill references against `${CLAUDE_PLUGIN_ROOT}/skills/plan/`. Turn the developer's idea into draft `docs/requirements.md`, `docs/architecture.md`, and `docs/backlog.md`.

The developer's idea may be provided as command arguments:

$ARGUMENTS

If that is empty, ask the developer for the idea before starting. Stop after presenting the drafts for developer review; never approve the drafts.
