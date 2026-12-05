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

## Context policy

`.loom` carries an optional context section that states the compaction
policy as a fraction of whichever model window the human selected, so a 128K
user and a 1M user share one checkout (R14, R16):

```yaml
context:
  compaction-trigger: 0.15
  keep-recent: 20000
```

Each key accepts either a whole-window fraction between 0 and 1 or a
positive absolute token count. An unknown key, a fraction outside `(0, 1)`,
a non-positive count, a duplicate of the same form, or an empty value fails
with a `.loom` line-naming error. When both forms of one key are present, the
absolute count wins.

Absent keys use the documented default fraction (`0.15`) for the trigger and
`20,000` recent tokens. The default trigger resolution is
`clamp(0.15 * window, 60,000, 150,000)`; `keep-recent` is `30,000` once the
unclamped fraction reaches the trigger cap and `20,000` below it:

| Model window | Trigger | keep-recent |
|---|---|---|
| 128,000 | 60,000 | 20,000 |
| 200,000 | 60,000 | 20,000 |
| 400,000 | 60,000 | 20,000 |
| 1,000,000 | 150,000 | 30,000 |

A value the human sets explicitly is reported as `.loom` and is never
replaced by the floor, cap, or default; an absolute token count also works on
a large window. Only a default value is clamped, and the report line names
the clamp. `python3 scripts/loom.py context --window <tokens>` prints the
resolved trigger, keep-recent, their source, and the free context above the
trigger. `context --json` returns the same policy as data for an adapter.

`make check` runs `context --check`, which resolves at the smallest supported
window (`128,000`) and fails when the trigger leaves less than `64,000` free
context, naming the offending `.loom` key. The built-in default leaves
`68,000`, so a human cannot configure a policy that starves the next turn
without the check saying so.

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

Usage reporting is scoped to a slice's closing turn, not to every settle. A
`turn_end` report is produced only when that turn consumes the
`.git/loom/active-step` pin left by `set-status <slice> Done`. The finished
slice therefore owns exactly one turn -- its closing record -- and the table
prints once, at that settle. Later settles carry no `report`, so a question
the human asks after the slice closed neither reprints the table nor accrues
to the slice that already closed. Adapters display `report` to the human
(screen notification) and never inject it into the agent's conversation.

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
