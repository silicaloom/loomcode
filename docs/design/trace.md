# Requirement-to-test traceability

Design for `loom/trace.py` and the `trace` command (S06, R4). It binds the
project's plain-text requirements, the backlog's acceptance criteria, and the
test suite's requirement markers into one deterministic report.

## Marker contract

Three plain-text markers form the contract:

1. **Requirements.** Every numbered requirement heading in
   `docs/requirements.md` carries its id, such as
   `1. **Human-triggered workflow stages (R1).**`. Functional and
   non-functional requirements use the same form.
2. **Acceptance criteria.** Every `- ` bullet under `Acceptance criteria:` in
   a backlog slice ends with the requirement it serves, such as `(R4)`. A
   bullet may carry more than one marker, such as `(R6, R14)`.
3. **Tests.** Every `test_*` function that proves a requirement carries that
   marker in its own docstring, such as `"""... (R4)."""`. A module docstring
   can document the requirement set, but it does not mark each test in the
   module: proof is per test function so an unmarked test proves nothing.

`backlog.slices(project)` supplies the current slice id, status, and
acceptance criteria, `backlog.archived_slices(project)` supplies the same
from every `docs/backlog/*.md` release archive, and `trace.build(project)`
supplies the rest. No test execution is required, so `make check` can run the
check offline with zero model calls (R15).

## What the trace checks

`build(project)` reads every numbered requirement, every acceptance criterion,
and every test marker, then returns a `Trace` with `requirements`, `criteria`,
`tests`, and the problems it found. `problems(trace)` returns those problems in
stable order and `report(trace)` renders the requirement-to-tests map.

The trace fails when:

- a requirement heading has no `(R<n>)` marker, or an id is duplicated;
- no backlog slice serves a requirement;
- an acceptance criterion has no `(R<n>)` marker;
- a `Done` or `In progress` slice has a criterion whose markers have no
  proving test;
- a test docstring names a requirement that `docs/requirements.md` does not
  state.

Every criterion, including a `Todo` one, must carry its marker now. A `Todo`
criterion is a plan, not a claim: its proving test arrives with the slice that
builds it. Trace therefore requires proof for criteria already claimed as
`Done` or `In progress`, so `make check` stays green as the backlog grows
without ever letting a started or completed slice pass unproved.

## Report and command

`report(trace)` prints one block per requirement with the slices that serve it
and every test that carries its marker; a requirement whose tests are still
planned prints `tests: none yet` (never an estimate). `loom trace` prints the
report only when `problems(trace)` is empty, otherwise it prints each problem
to standard error, names the document, slice, criterion, requirement, or test,
and exits 1.

`make check` depends on the `trace` target, so the same command runs in CI and
locally (R6, R15).
