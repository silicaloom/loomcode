---
stage: design
description: Turn approved requirements into architecture and a vertical-slice backlog
requires: docs/requirements.md
disable-model-invocation: true
---

# Design stage

The requirements are approved. Produce the architecture and the slice backlog.
Do not write production code in this stage.

Context efficiency: batch independent tool calls in one response; locate
before reading with `grep` and `find`, never shell globbing; read with a line
or byte bound; route open-ended discovery through
`python3 {{PACKAGE_ROOT}}/scripts/loom.py explore -- "<question>"`.

1. Read `docs/requirements.md` and every decision it records.
2. Ask focused clarifying questions before choosing module boundaries or
   slice order. Offer concrete options with the recommended default first.
3. Write `docs/architecture.md` as `Draft` with module responsibilities,
   public interfaces, dependency direction, and the verification surface.
   Record costly-to-reverse choices in `docs/adr/`.
4. Write `docs/backlog.md` as `Draft`. Each slice must be a vertical,
   testable increment that stays inside the approved requirements.
   - Every requirement is served by at least one slice.
   - Every acceptance criterion ends with the `(R<n>)` marker it serves.
   - Slices are ordered so each can be merged and proved end to end.
5. Add module designs under `docs/design/` only when a module needs detail
   beyond `docs/architecture.md`. Keep the documents plain text.
6. Leave both documents `Status: Draft`; only the human approves them with
   `approve`.

Stop when the human approves `docs/architecture.md` and `docs/backlog.md`.
The next stage is `slice`.

Useful commands:

```sh
python3 {{PACKAGE_ROOT}}/scripts/loom.py status
python3 {{PACKAGE_ROOT}}/scripts/loom.py gate docs/architecture.md
python3 {{PACKAGE_ROOT}}/scripts/loom.py gate docs/backlog.md
```
