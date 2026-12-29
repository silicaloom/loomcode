---
description: Start the next uncompleted backlog story on a task branch
---

Follow the `loomcode:story` skill to start the next uncompleted backlog story on a dedicated `task/<id>-<slug>` branch targeting the active `release/vX.Y.Z` branch.

Optional arguments, such as a developer-supplied release version for a later release cycle (`--version vX.Y.Z`):

$ARGUMENTS

If the arguments are empty, the skill decides from the repository state whether a version must be requested from the developer. Never approve planning documents or start a release; stop after reporting the started story (or that all stories are complete).
