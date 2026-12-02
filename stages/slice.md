---
stage: slice
description: Select and confirm one vertical slice before implementation
requires: docs/requirements.md, docs/architecture.md, docs/backlog.md
disable-model-invocation: true
---

# Slice stage

Prepare exactly one vertical slice for the build stage.

Context efficiency: batch independent tool calls in one response; locate
before reading with `grep` and `find`, never shell globbing; read with a line
or byte bound; route open-ended discovery through
`python3 {{PACKAGE_ROOT}}/scripts/loom.py explore -- "<question>"`.

1. Run `python3 {{PACKAGE_ROOT}}/scripts/loom.py next` to read the next slice
   and the notes from completed slices.
2. Re-read the slice section in `docs/backlog.md` and the requirements it
   serves. Ask the human only when a criterion is ambiguous or conflicts with
   the approved design; surface the ambiguity instead of guessing.
3. Confirm every acceptance criterion is testable, ends with its `(R<n>)`
   marker, and stays inside this slice's scope. Do not add criteria from
   later slices or unrequested capabilities.
4. List the proving test names that will cover each criterion and the files
   expected to change. Keep the plan minimal.
5. Mark the slice `In progress`:
   `python3 {{PACKAGE_ROOT}}/scripts/loom.py set-status <Snn> "In progress"`
6. Stop. The next stage is `build` in the same warm session.
