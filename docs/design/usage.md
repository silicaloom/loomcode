# Usage Ledger and Per-Step Totals

Design for `loom/usage.py` and the `usage` / `usage-record` commands (S04,
R12). Reporting is deterministic, local, and human-only: it never calls a
model and never enters the agent's context.

## Ledger

Every protocol `turn_end` appends one JSON line to
`.git/loom/usage.jsonl` under the project root:

```json
{"step": "S04", "role": "builder", "input": 12480, "output": 3902,
 "cache_read": 96320, "cache_write": 4118, "reasoning": 1204, "cost": 0.0214}
```

- `input`, `output`, `cache_read`, `cache_write`, `reasoning`, and `cost`
  stay separate. Native camelCase (`cacheRead`, `cacheWrite`) is normalized
  to the ledger's snake case.
- `reasoning` is displayed in its own column and is never added to `output`.
- A field the harness did not report is omitted from the record, never written
  as `0`. A reported zero remains `0`.
- `step` is the slice `In progress` during build, otherwise the first `Todo`
  slice, otherwise the current stage (`spec`, `design`, or `build`).
- `role` is `builder` for normal turns and `reviewer` for spawned review
  sessions recorded by `usage-record`.
- A final close event without usage appends `{"step": ..., "role": ...,
  "final": true}` as a step boundary. Aggregation ignores that marker, so the
  close never turns a complete step into `n/a`.

The ledger is ephemeral local state: it lives under `.git/`, is never
committed, and is safe to delete.

## Aggregation

`steps(project)` groups records by `(step, role)`. A metric total is shown
only when every record in the group reported that metric; otherwise the total
is `None` and renders as `n/a`. This is honest reporting, not an estimate from
partial data.

`total(sources)` applies the same rule across a spawned reviewer's per
turn usage objects: it sums only the fields every response reported, so the
reviewer's recorded totals are read from its event stream, never estimated.

`format_table(rows)` renders role rows, a step `total` row when a step has more
than one role, and a project-wide `all/total` row when more than one step
exists. It returns `No usage recorded.` when the ledger is empty.

## Context budget

Two derived columns make per-slice context cost visible (R12, R14):

- `turns` is the number of records in the `(step, role)` group.
- `mean_ctx` is the mean per-turn context: `input + cache_read + cache_write`.
  It sums only the context classes every turn in the group reported, so a
  class nobody reported is left out rather than counted as zero, and the
  column is `n/a` when no context class was reported. It is never an
  estimate.

`format_summary(rows)` renders the compact per-step budget,
`context_summary(rows)` prefixes it with the offline regression heading, and
`python3 scripts/loom.py budget` prints it. `make check` runs the `budget`
target, whose recipe starts with `-@` so a cost regression is visible without
failing the build.

## Child-session usage

A bounded child session (`loom explore`) or an independent reviewer
(`loom review`) reports usage through the shared `loom/child.py` boundary:
`usage_objects(stream)` returns one usage object per completed response, never
from partial fragments. `total(sources)` then sums only the fields every
object reported, and the result is recorded with role `explorer` or `reviewer`
against the slice step. The child's raw tool output is kept under `.git/loom/`
for audit but never enters the recorded usage or the main context.

## Commands

- `python3 scripts/loom.py usage` prints `format_table(steps(project))`.
- `python3 scripts/loom.py usage-record` records a spawned session against the
  active step with role `reviewer`, unless overridden.

```sh
python3 scripts/loom.py usage-record --role reviewer \
  input=1200 output=300 cacheRead=8000 reasoning=50 cost=0.01
python3 scripts/loom.py usage-record --step S04 --json '{"input": 1200}'
```

`usage-record` also accepts a positional JSON object or `--stdin`. Field names
accept both snake case and native camelCase. Invalid fields or values fail
loudly without writing a record.

## Reporting to the human

Usage reporting is scoped to a slice's closing turn, not to every settle. On
`turn_end` with `final: true` the core returns an `allow` decision whose
`report` holds the active step's table, and it claims that one report per step
in `.git/loom/usage-reported`. A later `final: true` in the same session
reuses the claim and returns an empty `report`, so a question the human asks
after the slice closed never reprints the table. Adapters display `report` to
the human (screen notification) and never inject it into the agent's
conversation.

Attribution follows the same boundary. `set-status <slice> Done` pins the
finished slice in `.git/loom/active-step`, and the next usage record is the
slice's closing record; the pin is consumed by that one record. Every turn
after it is attributed from the backlog, so an idle conversation after a
finished slice accrues to the slice that comes next, not to the one that
closed. A turn that names its step explicitly never consumes the pin.

`mean_ctx` is a mean, not a peak: a slice that began inside a long-running
session carries one large first turn and many small later ones, so report the
peak and the mean separately when comparing slices rather than reading either
as "the" per-turn cost.
