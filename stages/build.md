---
stage: build
description: Implement one slice with red-before-green TDD and one independent review
requires: docs/requirements.md, docs/architecture.md, docs/backlog.md
disable-model-invocation: true
---

# Build stage

Implement exactly the acceptance criteria of the active slice. Do not add
unrequested capabilities, later-slice work, or speculative abstractions.

## 1. Red tests

- Write a failing test for every acceptance criterion that proves the real
  behavior through a public interface.
- Put the requirement marker (`(R<n>)`) in each proving test's docstring.
- Commit only the tests as the slice's red test commit, then record it:
  `python3 {{PACKAGE_ROOT}}/scripts/loom.py verify <Snn> --record
  --test-commit <sha>`
- Never let a test pass at the red commit: `loom verify` fails it as not
  red-first.

## Context-efficiency rules

Context cost dominates a slice, so keep each turn small: batch independent
tool calls in one response, locate before reading with `grep` and `find`
(never shell globbing), and read with a line or byte bound. Route open-ended
discovery through a bounded child and keep only its summary:
`python3 {{PACKAGE_ROOT}}/scripts/loom.py explore -- "<question>"`.

## 2. Green implementation and batched checks

- Implement production code in the same warm session; no cold-start handoff.
- Run `make check` once per batch of changes, not after every edit; run
  `make e2e` once when behavior crosses the CLI.
- Never skip, delete, or loosen a test, lint rule, or coverage floor.

## 3. Deterministic gate before review

Do not invoke the independent reviewer until, on the final candidate commit:

- `make check` and `make e2e` pass;
- `python3 {{PACKAGE_ROOT}}/scripts/loom.py verify <Snn>` passes: every
  criterion is red-first and green, and no test, lint rule, or coverage floor
  was weakened;
- every acceptance criterion is self-audited against a test that genuinely
  proves it.

A failed gate reports the failing check. Never review a red tree.

## 4. One independent review

Run exactly one independent review after the gate passes; the core captures
its usage for the step totals:

```sh
LOOM_REVIEW_COMMAND="pi --mode json --no-session --no-extensions --tools read,grep,find" \
  python3 {{PACKAGE_ROOT}}/scripts/loom.py review <Snn>
```

- Review only the final candidate commit and apply
  `{{PACKAGE_ROOT}}/docs/design/review.md`.
- If the verdict is `changes_requested`, batch every blocking finding into
  one fix commit, re-run the gate, then run exactly one re-review.
- Ignore minor findings; never re-review after each finding.

## 5. Record and finish

- Append the slice's `Notes:` subsection to `docs/backlog.md`, recording
  guidance for the next slice or problems encountered.
- Mark it done:
  `python3 {{PACKAGE_ROOT}}/scripts/loom.py set-status <Snn> Done`
- Report step usage:
  `python3 {{PACKAGE_ROOT}}/scripts/loom.py usage`
