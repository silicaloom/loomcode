"""Per-turn token usage ledger and per-step human-readable totals."""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from typing import Any

from loom.backlog import slices
from loom.project import LoomError, Project

TOKEN_FIELDS = ("input", "output", "cache_read", "cache_write", "reasoning")
FIELDS = (*TOKEN_FIELDS, "cost")
LEDGER_PATH = ".git/loom/usage.jsonl"
PIN_PATH = ".git/loom/active-step"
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
    """Remember the step that just finished so a final turn still reports it."""

    try:
        path = project.file(PIN_PATH)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(step, encoding="utf-8")
    except (LoomError, OSError):
        pass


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
    for item in backlog:
        if item.status == "Todo":
            return item.id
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
    """Append one turn record to the local ledger, tagging the active step."""

    if not isinstance(record, Mapping):
        raise UsageError("usage record must be an object")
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
        rows.append(row)
    return rows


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
            table.append((step, str(row["role"]), {field: row.get(field) for field in FIELDS}))
        if len(step_rows) > 1:
            table.append((step, "total", _aggregate(step_rows)))
    if len(grouped) > 1:
        table.append(("all", "total", _aggregate(rows)))

    header = ["step", "role", *FIELDS]
    body = [
        [step, role, *(_format_value(field, values.get(field)) for field in FIELDS)]
        for step, role, values in table
    ]
    widths = [
        max(len(header[index]), *(len(row[index]) for row in body)) for index in range(len(header))
    ]
    lines = [_render(header, widths), *(_render(row, widths) for row in body)]
    return "\n".join(lines)
