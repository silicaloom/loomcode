"""Per-turn token usage ledger and per-step human-readable totals."""

from __future__ import annotations

import contextlib
import json
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from loom.backlog import slices
from loom.project import LoomError, Project

TOKEN_FIELDS = ("input", "output", "cache_read", "cache_write", "reasoning")
FIELDS = (*TOKEN_FIELDS, "cost")
CONTEXT_FIELDS = ("input", "cache_read", "cache_write")
BUDGET_COLUMNS = ("turns", "mean_ctx")
LEDGER_PATH = ".git/loom/usage.jsonl"
PIN_PATH = ".git/loom/active-step"
REPORTED_PATH = ".git/loom/usage-reported"
DEFAULT_ROLE = "builder"

_ALIASES = {
    "input": "input",
    "output": "output",
    "cache_read": "cache_read",
    "cacheRead": "cache_read",
    "cache_write": "cache_write",
    "cacheWrite": "cache_write",
    "reasoning": "reasoning",
    "cost": "cost",
}
FIELD_ALIASES = dict(_ALIASES)


class UsageError(LoomError):
    """Usage data cannot be recorded or read."""


def pin_step(project: Project, step: str) -> None:
    """Remember the step that just finished so its first closing turn reports it.

    `set-status <slice> Done` pins the finished slice. The pin is consumed by
    exactly one usage record -- the first turn after the slice closed -- so a
    slice's closing turn is not misfiled under the slice that has not started
    yet. Once consumed, later turns belong to whatever the backlog says is
    active, so an idle conversation after a finished slice never accrues to it.
    """

    try:
        path = project.file(PIN_PATH)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(step, encoding="utf-8")
    except (LoomError, OSError):
        pass


def unpin_step(project: Project) -> None:
    """Forget the pin so later turns are attributed from the backlog again."""

    with contextlib.suppress(LoomError, OSError):
        project.file(PIN_PATH).unlink(missing_ok=True)


def report_once(project: Project, key: str) -> bool:
    """Claim the one usage report for `key`, returning False once it was taken.

    The build stage shows its table at the first settle that closes the slice.
    Later settles in the same session -- an idle question, a second review pass
    -- must not print it again, so the claim is stored next to the ledger.
    """

    try:
        path = project.file(REPORTED_PATH)
    except LoomError:
        return True
    with contextlib.suppress(OSError):
        if path.is_file() and path.read_text(encoding="utf-8").strip() == key:
            return False
    with contextlib.suppress(LoomError, OSError):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(key, encoding="utf-8")
    return True


def _pinned_step(project: Project) -> str | None:
    try:
        path = project.file(PIN_PATH)
    except LoomError:
        return None
    if not path.is_file():
        return None
    try:
        value = path.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return value or None


def active_step(project: Project) -> str:
    """The current workflow step: the active slice during build, else the stage."""

    stage = project.stage()
    if stage != "build":
        return stage
    backlog = slices(project)
    for item in backlog:
        if item.status == "In progress":
            return item.id
    pinned = _pinned_step(project)
    if pinned is not None:
        for item in backlog:
            if item.id == pinned and item.status == "Done":
                return pinned
    pending = next((item.id for item in backlog if item.status == "Todo"), None)
    if pending is not None:
        return pending
    return stage


def _non_negative_int(field: str, value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise UsageError(f"{field} must be a non-negative integer")
    return value


def _non_negative_number(field: str, value: Any) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
        raise UsageError(f"{field} must be a non-negative number")
    return value


def _clean_usage(source: Mapping[str, Any]) -> dict[str, int | float]:
    usage: dict[str, int | float] = {}
    for key, value in source.items():
        field = _ALIASES.get(key)
        if field is None:
            continue
        if field == "cost":
            usage[field] = _non_negative_number(field, value)
        else:
            usage[field] = _non_negative_int(field, value)
    return usage


def _step(value: object, project: Project) -> str:
    if value is None:
        return active_step(project)
    if not isinstance(value, str) or not value:
        raise UsageError("step must be a non-empty string")
    return value


def _role(value: object) -> str:
    if value is None:
        return DEFAULT_ROLE
    if not isinstance(value, str) or not value:
        raise UsageError("role must be a non-empty string")
    return value


def append(project: Project, record: Mapping[str, Any]) -> dict[str, Any]:
    """Append one turn record to the local ledger, tagging the active step.

    An explicitly named step is recorded as given. Otherwise the turn lands on
    the active step, and a pin left by `set-status ... Done` is consumed here:
    the finished slice owns this one closing record and nothing after it.
    """

    if not isinstance(record, Mapping):
        raise UsageError("usage record must be an object")
    explicit = record.get("step") is not None
    step = _step(record.get("step"), project)
    role = _role(record.get("role"))
    usage_source = record.get("usage", record)
    if not isinstance(usage_source, Mapping):
        raise UsageError("usage must be an object")
    usage = _clean_usage(usage_source)

    entry: dict[str, Any] = {"step": step, "role": role}
    for field in FIELDS:
        if field in usage:
            entry[field] = usage[field]
    if record.get("final") is True:
        entry["final"] = True

    ledger = project.file(LEDGER_PATH)
    ledger.parent.mkdir(parents=True, exist_ok=True)
    with ledger.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(entry, ensure_ascii=False, sort_keys=True) + "\n")
    if not explicit and _pinned_step(project) == step:
        unpin_step(project)
    return entry


def _ledger_records(project: Project) -> list[Mapping[str, Any]]:
    ledger = project.file(LEDGER_PATH)
    if not ledger.is_file():
        return []
    records: list[Mapping[str, Any]] = []
    for number, line in enumerate(ledger.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            raw = json.loads(line)
        except ValueError:
            raise UsageError(f"{LEDGER_PATH}: line {number}: invalid JSON") from None
        if not isinstance(raw, Mapping):
            raise UsageError(f"{LEDGER_PATH}: line {number}: expected a JSON object")
        records.append(raw)
    return records


def _record_step(raw: Mapping[str, Any], number: int) -> str:
    value = raw.get("step")
    if not isinstance(value, str) or not value:
        raise UsageError(f"{LEDGER_PATH}: line {number}: step must be a non-empty string")
    return value


def _record_role(raw: Mapping[str, Any], number: int) -> str:
    value = raw.get("role")
    if not isinstance(value, str) or not value:
        raise UsageError(f"{LEDGER_PATH}: line {number}: role must be a non-empty string")
    return value


def _sum(field: str, values: list[int | float]) -> int | float:
    if field == "cost":
        return round(float(sum(values)), 6)
    return int(sum(values))


def total(sources: Iterable[Mapping[str, Any]]) -> dict[str, int | float]:
    """Sum the fields every usage object reports; a field any one omitted stays absent."""

    usages = [_clean_usage(source) for source in sources]
    totals: dict[str, int | float] = {}
    for field in FIELDS:
        values = [usage.get(field) for usage in usages]
        if not values or any(value is None for value in values):
            continue
        totals[field] = _sum(field, values)  # type: ignore[arg-type]
    return totals


def _aggregate(rows: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    rows = list(rows)
    totals: dict[str, Any] = {}
    for field in FIELDS:
        values = [row.get(field) for row in rows]
        if any(value is None for value in values):
            totals[field] = None
        else:
            totals[field] = _sum(field, values)  # type: ignore[arg-type]
    return totals


def steps(project: Project) -> list[dict[str, Any]]:
    """Aggregate the ledger into one row per step and role, never estimating."""

    groups: dict[tuple[str, str], dict[str, list[int | float | None]]] = {}
    for number, raw in enumerate(_ledger_records(project), 1):
        step = _record_step(raw, number)
        role = _record_role(raw, number)
        try:
            usage = _clean_usage(raw)
        except UsageError as error:
            raise UsageError(f"{LEDGER_PATH}: line {number}: {error}") from None
        if raw.get("final") is True and not any(field in usage for field in FIELDS):
            continue
        values = groups.setdefault((step, role), {field: [] for field in FIELDS})
        for field in FIELDS:
            values[field].append(usage.get(field))

    rows: list[dict[str, Any]] = []
    for (step, role), values in groups.items():
        row: dict[str, Any] = {"step": step, "role": role}
        for field in FIELDS:
            reported = values[field]
            row[field] = (
                None
                if any(value is None for value in reported)
                else _sum(
                    field,
                    reported,  # type: ignore[arg-type]
                )
            )
        row["turns"] = len(values["input"])
        row["mean_ctx"] = _mean_context(values)
        rows.append(row)
    return rows


def _mean_context(values: Mapping[str, Sequence[int | float | None]]) -> int | None:
    """Mean per-turn context (input + cache read + cache write) over reported classes."""

    context = [values[field] for field in CONTEXT_FIELDS]
    reported = [column for column in context if not any(value is None for value in column)]
    turns = len(context[0])  # type: ignore[arg-type]
    if turns == 0 or not reported:
        return None
    return int(sum(sum(column) for column in reported) / turns)  # type: ignore[arg-type]


def _format_value(field: str, value: object) -> str:
    if value is None:
        return "n/a"
    if field == "cost":
        text = f"{float(value):.6f}".rstrip("0").rstrip(".")
        return text or "0"
    return str(int(value))


def _render(cells: list[str], widths: list[int]) -> str:
    parts: list[str] = []
    for index, cell in enumerate(cells):
        parts.append(cell.ljust(widths[index]) if index < 2 else cell.rjust(widths[index]))
    return " ".join(parts).rstrip()


def format_table(rows: Iterable[Mapping[str, Any]]) -> str:
    """Render usage rows as a human-only table, with `n/a` for unreported values."""

    rows = list(rows)
    grouped: dict[str, list[Mapping[str, Any]]] = {}
    for row in rows:
        grouped.setdefault(str(row["step"]), []).append(row)
    if not grouped:
        return "No usage recorded."

    table: list[tuple[str, str, dict[str, Any]]] = []
    for step, step_rows in grouped.items():
        for row in step_rows:
            table.append((step, str(row["role"]), _budget_values(row)))
        if len(step_rows) > 1:
            table.append((step, "total", _aggregate_budget(step_rows)))
    if len(grouped) > 1:
        table.append(("all", "total", _aggregate_budget(rows)))

    header = ["step", "role", *COLUMNS]
    body = [
        [step, role, *(_format_value(field, values.get(field)) for field in COLUMNS)]
        for step, role, values in table
    ]
    widths = [
        max(len(header[index]), *(len(row[index]) for row in body)) for index in range(len(header))
    ]
    lines = [_render(header, widths), *(_render(row, widths) for row in body)]
    return "\n".join(lines)


COLUMNS = (*FIELDS, *BUDGET_COLUMNS)


def _budget_values(row: Mapping[str, Any]) -> dict[str, Any]:
    return {field: row.get(field) for field in COLUMNS}


def _aggregate_budget(rows: list[Mapping[str, Any]]) -> dict[str, Any]:
    values = _aggregate(rows)
    means = [row.get("mean_ctx") for row in rows]
    weights = [row.get("turns") or 0 for row in rows]
    values["turns"] = sum(weights)
    if any(mean is None for mean in means) or not sum(weights):
        values["mean_ctx"] = None
        return values
    weighted = sum(int(mean) * int(weight) for mean, weight in zip(means, weights, strict=True))
    values["mean_ctx"] = int(weighted / sum(weights))
    return values


def format_summary(rows: Iterable[Mapping[str, Any]]) -> str:
    """A compact per-step context budget: turns and mean context per turn, by step."""

    rows = list(rows)
    if not rows:
        return "no usage recorded."
    steps_: list[str] = []
    totals: dict[str, list[Mapping[str, Any]]] = {}
    for row in rows:
        step = str(row["step"])
        if step not in totals:
            steps_.append(step)
            totals[step] = []
        totals[step].append(row)

    header = ["step", "turns", "mean_ctx"]
    body = [
        [step, *(_format_value(column, values.get(column)) for column in BUDGET_COLUMNS)]
        for step, values in ((step, _aggregate_budget(totals[step])) for step in steps_)
    ]
    widths = [
        max(len(header[index]), *(len(row[index]) for row in body)) for index in range(len(header))
    ]
    lines = [_render(header, widths), *(_render(row, widths) for row in body)]
    return "\n".join(lines)


def context_summary(rows: Iterable[Mapping[str, Any]]) -> str:
    """The `make check` regression line for per-slice context cost, never a gate."""

    return f"context budget per step (offline, no model call):\n{format_summary(rows)}"
