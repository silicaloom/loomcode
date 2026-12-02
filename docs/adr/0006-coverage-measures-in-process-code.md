# 0006: Coverage floor measures in-process Python code

Status: Accepted

## Context

`scripts/loom.py` and `scripts/check-docs.py` are thin CLI wrappers invoked
as subprocesses by end-to-end tests rather than imported in-process by unit
tests. Including them in unit-test coverage artificially depresses or skews
the floor.

## Decision

The 85% unit-test coverage floor in `make check` measures in-process Python
code (`loom/` and `templates/check-docs.py`). The thin CLI wrappers under
`scripts/` are verified by `make e2e`.

## Consequences

- Coverage accurately reflects unit-tested core logic without artificial
  exclusions or brittle subprocess-coverage hacks.
- Architecture and tooling configuration agree from S01 onward.
