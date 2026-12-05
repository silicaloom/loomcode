# Stage prompts and prerequisite gates

Design for `loom/stages.py`, the `stage` command, and the five pi `/loom:*`
stage commands (S07, S12, R1, R3, R7, R13, R18). Prompts carry judgment; the
core carries deterministic gates. The adapter only injects the rendered
prompt. Slice selection is folded into `build`, so no separate `slice` stage
or command exists.

## Prompt files

Each stage is one Markdown file under `stages/<name>.md`:

```markdown
---
stage: build
description: Implement one slice with red-before-green TDD and one independent review
requires: docs/requirements.md, docs/architecture.md, docs/backlog.md
disable-model-invocation: true
---

# Build stage
...
```

Frontmatter is plain `key: value` text, not a YAML dependency. `stage` must
match the file name, `description` is non-empty, `requires` lists approved
gates (`none` for `spec`), and `disable-model-invocation` keeps a prompt from
being invoked as an ambient skill even if its directory is discovered.

Prompts stay at or under `PROMPT_LINE_BUDGET` (70) lines. They reference
package files through the `{{PACKAGE_ROOT}}` token, never a relative guess
about where the package lives, and every referenced package file must exist.
They are not placed under a skills directory and do not use `SKILL.md`.

## Rendering and injection

`render(name, request)` strips frontmatter, substitutes `{{PACKAGE_ROOT}}`
with the package root that contains `scripts/loom.py`, and appends the user's
free text under a `## User request` heading. `python3 scripts/loom.py stage
<name> <request>` prints that rendering. The pi command runs the core and
passes the result to `pi.sendUserMessage`, so the stage prompt enters the
agent's context as a user request; the adapter adds no prompt text of its own.

A stage command refuses while pi reports a busy agent, before the core runs,
and shows a core failure to the human instead of injecting an incomplete
prompt.

## Prerequisite gates

`prerequisite_problem(project, name)` checks each declared gate in order. A
closed or missing gate returns a message naming the gate and the prior stage
that produces it:

- `docs/requirements.md` -> `spec`
- `docs/architecture.md` or `docs/backlog.md` -> `design`

`spec` has no gate. `design` requires approved requirements. `build`, `fix`,
and `release` require the three approved gated documents. The command stops
with a non-zero exit before rendering when a prerequisite is closed.

## Build selection

`build` folds in the old slice-selection stop. Its first section runs `loom
next`, re-reads the chosen slice and its requirements, confirms every
criterion is testable and carries its `(R<n>)` marker, lists the proving tests
and files to change, marks the slice `In progress`, then continues in the same
warm session. There is no second stage command or session handoff.

## Prompt contracts

- `spec` reopens `docs/requirements.md` to `Draft` at the start of a new
  requirement round, asks clarifying questions with concrete options and a
  recommended default first, proposes functional and non-functional bars, and
  records decisions while keeping internal design out of
  `docs/requirements.md` (R2, R3).
- `design` reopens `docs/architecture.md` and/or `docs/backlog.md` to `Draft`
  only when they change; unchanged documents stay `Approved` (R2).
- `build` enforces the slice's acceptance criteria and refuses unrequested
  scope, warm-session red-before-green TDD, batched checks, one independent
  review after the deterministic gate, one batched fix commit and exactly one
  re-review, Notes recorded with the core `note` writer before `Done` (so the
  approved backlog is not reopened), and then `deliver` to open or reuse the
  pull request, watch the required checks, and squash-merge to `main` (R7, R8,
  R14, R18, R20).
- `fix` and `release` describe their own stage work and point at the same core
  commands and plain-text documents (R1, R13).
