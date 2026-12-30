---
description: Start the next uncompleted backlog story on a task branch and run its TDD loop
---

Follow the `loomcode:story` skill to start the next uncompleted backlog story on a dedicated `task/<id>-<slug>` branch targeting the active `release/vX.Y.Z` branch, then run that story's just-in-time design, red-test evidence, green, and mandatory refactor steps.

Optional arguments, such as a developer-supplied release version for a later release cycle (`--version vX.Y.Z`):

$ARGUMENTS

If the arguments are empty, the skill decides from the repository state whether a version must be requested from the developer. Never approve planning documents or start a release; continue with the story TDD loop after starting a story, and stop after reporting that all backlog stories are complete.
