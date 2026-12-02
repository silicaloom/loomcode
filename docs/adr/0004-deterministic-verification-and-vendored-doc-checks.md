# 0004: Deterministic verification and vendored document checks

Status: Accepted

## Context

Projects adopting `loom` must run document and traceability checks in CI even
when the `loom` plugin is not installed, and all verification must run
offline without model calls (R4, R5, R15, R17).

## Decision

1. Vendor `scripts/check-docs.py` from `templates/check-docs.py` as a
   standalone, `--version`-tagged stdlib script duplicating the document
   validation rules; e2e tests run both it and the core on the same project
   to prevent drift.
2. Implement `loom trace` and `loom verify` as pure deterministic Python
   commands run from `make check` and before review.

## Consequences

- CI proves traceability, red-before-green, and anti-weakening with zero
  model cost and zero network access.
- Document rules have a controlled standalone copy kept in sync by e2e tests.
