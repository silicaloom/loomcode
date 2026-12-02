# 0003: Warm-session TDD plus one fresh independent reviewer

Status: Accepted

## Context

An earlier prototype (`loomcode.bak`) split every slice across four agent
roles: a blind test-author subagent, an implementer, a separate verifier
subagent, and a fresh reviewer. In practice on `deepseek 4.1 flash`, a single
slice (S01) took **84 minutes** wall clock (18 min computing, 66 min waiting)
across 8 role runs, 173 turns, and 305k output tokens. The blind test-author
ran 6 times and still missed 4 behavioral edge cases that were only caught by
the independent read-only reviewer.

## Decision

Collapse test authoring and implementation into one warm main-agent session
(the **Builder**), backed by two safeguards:

1. **Deterministic verification (`loom verify Snn`)**: proves offline with
   zero model calls that tests failed at the slice's red test commit, pass at
   `HEAD`, cover every `(R<n>)` criterion via `loom trace`, and were never
   deleted, skipped, or loosened.
2. **One fresh read-only Independent Reviewer (`loom review Snn`)**: runs in
   an isolated read-only context on the slice diff, criteria, architecture,
   and touched module design, specifically auditing test strength, scope
   adherence, and design integrity. Cached per commit SHA at
   `.git/loom/review-Snn.md`.

## Consequences

- Eliminates cold-start context reloading and blind-API test/code round-trips,
  cutting slice turnaround dramatically on fast/lower-cost models (R14).
- Preserves genuine pre-merge independence where it had the highest signal:
  the fresh read-only reviewer inspecting both tests and code together (R8).
- Mechanical verification is free, deterministic, and repeatable in CI (R15).
- Rejected: splitting test-author, implementer, verifier, and reviewer into
  3-4 separate serial subagent processes per slice.
