---
stage: build
description: Implement one slice with red-before-green TDD and one independent review
requires: docs/requirements.md, docs/architecture.md, docs/backlog.md
disable-model-invocation: true
---

# Build stage
Implement exactly the acceptance criteria of the active slice. Do not add
unrequested capabilities, later-slice work, or speculative abstractions.

## 1. Select and confirm one slice

1. Run `python3 {{PACKAGE_ROOT}}/scripts/loom.py next` to read the next slice
   and the notes from completed slices.
2. Re-read the slice and its requirements. Ask the human only when a criterion
   is ambiguous or conflicts with the approved design; never guess.
3. Confirm every acceptance criterion is testable, ends with its `(R<n>)`
   marker, and stays inside this slice's scope.
4. List the proving tests and the files to change. Keep the plan minimal.
5. Mark the slice `In progress` before writing red tests:
   `python3 {{PACKAGE_ROOT}}/scripts/loom.py set-status <Snn> "In progress"`
6. Continue in this same warm session; no second stage command is needed.

Context efficiency: batch independent tool calls in one response; locate before
reading with `grep` and `find`, never shell globbing; read with a line or byte
bound; route open-ended discovery through `python3 {{PACKAGE_ROOT}}/scripts/loom.py explore -- "<question>"`.

## 2. Red tests

- Write a failing test for every acceptance criterion that proves the real
  behavior through a public interface; put its `(R<n>)` marker in its docstring.
- Commit only the tests as the red test commit, then record it:
  `python3 {{PACKAGE_ROOT}}/scripts/loom.py verify <Snn> --record --test-commit <sha>`
- Never let a test pass at the red commit: `loom verify` fails it as not red-first.

## 3. Green implementation and batched checks

- Implement production code in this same warm session; no cold-start handoff.
- Run `make check` once per batch of changes, not after every edit; run `make e2e` once when behavior crosses the CLI.
- Never skip, delete, or loosen a test, lint rule, or coverage floor.

## 4. Deterministic gate before review

Do not invoke the independent reviewer until, on the final candidate commit:

- `make check` and `make e2e` pass;
- `python3 {{PACKAGE_ROOT}}/scripts/loom.py verify <Snn>` passes: every criterion is red-first and green, with no test, lint rule, or coverage floor weakened;
- every acceptance criterion is self-audited against a test that genuinely proves it.

A failed gate reports the failing check. Never review a red tree.

## 5. One independent review

Run exactly one independent review after the gate passes; the core captures
its usage for the step totals:

```sh
LOOM_REVIEW_COMMAND="pi --mode json --no-session --no-extensions --tools read,grep,find" \
  python3 {{PACKAGE_ROOT}}/scripts/loom.py review <Snn>
```

- Review only the final candidate commit and apply `{{PACKAGE_ROOT}}/docs/design/review.md`.
- If the verdict is `changes_requested`, batch every blocking finding into one fix commit, re-run the gate, then run exactly one re-review.
- Ignore minor findings; never re-review after each finding.

## 6. Record, deliver, and finish

- Record Notes without reopening the approved backlog:
  `python3 {{PACKAGE_ROOT}}/scripts/loom.py note <Snn> "<guidance or problems>"`
- Mark it done (`set-status <Snn> Done`), commit the backlog bookkeeping on the
  feature branch, then run `python3 {{PACKAGE_ROOT}}/scripts/loom.py deliver <Snn>`:
  it pushes, opens or reuses the pull request, watches the required checks,
  squash-merges to `main`, deletes the branch, and fast-forwards local `main`.
  Stop and report a refusal or failed check; never force-push or bypass required checks.
- Report step usage: `python3 {{PACKAGE_ROOT}}/scripts/loom.py usage`
