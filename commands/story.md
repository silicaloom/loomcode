---
description: Start the next uncompleted backlog story on a task branch, run its autonomous read-only planning pass, and run its TDD loop
---

Read the `/loomcode:story` skill instructions directly from `${CLAUDE_PLUGIN_ROOT}/skills/story/SKILL.md` with the Read tool and follow them exactly (do not invoke the Skill tool). Because Read returns the raw file, replace any `CLAUDE_PLUGIN_ROOT` plugin-root placeholder in the skill text with the plugin root directory `${CLAUDE_PLUGIN_ROOT}`, and resolve relative skill references against `${CLAUDE_PLUGIN_ROOT}/skills/story/`. Start the next uncompleted backlog story on a dedicated `task/<id>-<slug>` branch targeting the active `release/vX.Y.Z` branch. Run the story's autonomous read-only planning pass, which continues without a plan-approval pause when none of the four escalation triggers fires, then continue with the story TDD loop after starting a story: just-in-time design, red-test evidence, green, and mandatory refactor steps.

Optional arguments, such as a developer-supplied release version for a later release cycle (`--version vX.Y.Z`):

$ARGUMENTS

If the arguments are empty, the skill decides from the repository state whether a version must be requested from the developer. Never approve planning documents or start a release; continue with the story TDD loop after starting a story, and stop after reporting that all backlog stories are complete.
