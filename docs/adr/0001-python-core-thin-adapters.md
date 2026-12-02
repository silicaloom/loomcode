# 0001: Python 3 standard-library core with thin adapters

Status: Accepted

## Context

Workflow rules and document/traceability checks must run on developer
machines and in CI with no external package installation (R17), while
supporting multiple coding-agent harnesses written in different languages
(R16).

## Decision

All deterministic logic and workflow rules live in `loom/` (Python 3,
standard library only), invoked via `scripts/loom.py`. Each harness adapter
under `adapters/<harness>/` is thin: it translates native events to the
protocol, surfaces decisions natively, registers commands, and runs the
independent reviewer.

## Consequences

- Zero install step for core rules and checks on macOS, Linux, and CI.
- Rules live in one place and are unit-tested once.
- Each hook event pays one short Python process launch (~20 ms).
