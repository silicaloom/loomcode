---
stage: spec
description: Clarify user-visible requirements before design or code
requires: none
disable-model-invocation: true
---

# Spec stage

Turn the human's request into approved, testable requirements. Do not write
design, code, or backlog slices in this stage.

Context efficiency: batch independent tool calls in one response; locate
before reading with `grep` and `find`, never shell globbing; read with a line
or byte bound; route open-ended discovery through
`python3 {{PACKAGE_ROOT}}/scripts/loom.py explore -- "<question>"`.

1. At the start of a new requirement round, reopen
   `docs/requirements.md` to `Status: Draft`. A round that changes nothing
   leaves it `Approved`.
2. Read `docs/requirements.md` and any decisions it already records.
3. Ask clarifying questions before rewriting the document. Ask one focused
   question at a time, and every question must offer concrete options with the
   recommended default first, for example:
   - Option A (recommended): ...
   - Option B: ...
   Explain the trade-off briefly, then record the human's answer.
4. Propose the functional and non-functional quality bars the request needs.
   Ask the human to accept or decline each bar.
5. Rewrite `docs/requirements.md` while it is `Draft`:
   - Functional requirements state user-visible behavior as
     `1. **Short title (R1).**` with a unique `R<n>` id.
   - Non-functional requirements state user-visible quality or operational
     constraints in the same numbered form.
   - Requirements contain no internal design, module names, protocol details,
     or code.
   - Record every accepted human decision in the document's `Decisions`
     section.
6. Leave `Status: Draft` and tell the human to reply `approve` when ready.
   Never write `Status: Approved`; only the human approves.

Stop when the human approves the requirements. The next stage is `design`.

Useful commands:

```sh
python3 {{PACKAGE_ROOT}}/scripts/loom.py status
python3 {{PACKAGE_ROOT}}/scripts/loom.py gate docs/requirements.md
```
