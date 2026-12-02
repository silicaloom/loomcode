# 0005: Per-turn token usage ledger reported per step

Status: Accepted

## Context

Users need accurate per-step token visibility (input, output, cache read,
cache write, reasoning, cost) without spending tokens to generate reports or
polluting agent context (R12).

## Decision

Each `turn_end` appends a JSONL entry to `.git/loom/usage.jsonl` tagged with
the active step (and `usage-record` logs spawned reviewer sessions). On
`final: true`, the core formats a human-only table into the decision's
`report` field. Absent fields are rendered as `n/a`, never `0` or estimated,
and `reasoning` is never summed into `output`.

## Consequences

- Zero token overhead for reporting; agent context never sees usage tables.
- Honest reporting: unreported metrics are visibly `n/a`.
- Local ledger under `.git/loom/` keeps the working tree clean.
