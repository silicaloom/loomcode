"""Backlog slice sections: status, notes, next slice, and status updates."""

from __future__ import annotations

import re
from dataclasses import dataclass

from loom.project import LoomError, Project

BACKLOG_PATH = "docs/backlog.md"
SLICE_STATUSES = ("Todo", "In progress", "Done")

_SLICE_RE = re.compile(r"^## (S\d+):(.*)$")
_STATUS_RE = re.compile(r"^Status:\s*(.*)$")
_CRITERIA_RE = re.compile(r"^Acceptance criteria:\s*(.*)$")
_BULLET_RE = re.compile(r"^-\s+(.*)$")
_NOTES_RE = re.compile(r"^Notes:\s*(.*)$")
_STATUS_ALIASES = {
    "todo": "Todo",
    "in progress": "In progress",
    "done": "Done",
}


class BacklogError(LoomError):
    """The backlog has an unusable slice section or status change."""


@dataclass(frozen=True)
class Slice:
    """One slice section of `docs/backlog.md`."""

    id: str
    title: str
    status: str
    notes: str | None
    criteria: tuple[str, ...] = ()


@dataclass(frozen=True)
class _Section:
    id: str
    title: str
    status: str
    notes: str | None
    criteria: tuple[str, ...]
    status_index: int


def _line(raw: str) -> str:
    return raw.rstrip("\r\n")


def _sections(text: str) -> tuple[list[_Section], list[str]]:
    lines = text.splitlines(keepends=True)
    starts: list[tuple[int, str, str]] = []
    seen: set[str] = set()
    problems: list[str] = []
    for index, raw in enumerate(lines):
        match = _SLICE_RE.match(_line(raw))
        if not match:
            continue
        slice_id = match.group(1)
        if slice_id in seen:
            problems.append(f"{BACKLOG_PATH}: duplicate slice '{slice_id}'")
            continue
        seen.add(slice_id)
        starts.append((index, slice_id, match.group(2).strip()))

    sections: list[_Section] = []
    for start, slice_id, title in starts:
        end = len(lines)
        for following in range(start + 1, len(lines)):
            if lines[following].startswith("## "):
                end = following
                break
        statuses = [
            (index, _STATUS_RE.match(_line(lines[index])))
            for index in range(start + 1, end)
            if _STATUS_RE.match(_line(lines[index]))
        ]
        if not statuses:
            problems.append(f"{BACKLOG_PATH}: slice '{slice_id}' is missing a status line")
            continue
        if len(statuses) > 1:
            problems.append(f"{BACKLOG_PATH}: slice '{slice_id}' has more than one Status line")
            continue
        status_index, status_match = statuses[0]
        assert status_match is not None
        status = status_match.group(1).strip()
        if status not in SLICE_STATUSES:
            problems.append(
                f"{BACKLOG_PATH}: slice '{slice_id}' has invalid status '{status}': "
                f"expected {', '.join(SLICE_STATUSES)}"
            )
            continue
        notes = _notes(lines, start + 1, end)
        criteria = _criteria(lines, start + 1, end)
        sections.append(_Section(slice_id, title, status, notes, criteria, status_index))
    return sections, problems


def _notes(lines: list[str], start: int, end: int) -> str | None:
    for index in range(start, end):
        match = _NOTES_RE.match(_line(lines[index]).strip())
        if not match:
            continue
        content = [match.group(1).strip()]
        content.extend(_line(raw).rstrip() for raw in lines[index + 1 : end])
        return "\n".join(content).strip()
    return None


def _criteria(lines: list[str], start: int, end: int) -> tuple[str, ...]:
    criteria: list[str] = []
    collecting = False
    current: str | None = None
    for index in range(start, end):
        line = _line(lines[index])
        match = _CRITERIA_RE.match(line)
        if match:
            collecting = True
            tail = match.group(1).strip()
            current = tail or None
            continue
        if not collecting:
            continue
        stripped = line.strip()
        if stripped.startswith("## ") or _NOTES_RE.match(stripped):
            break
        bullet = _BULLET_RE.match(line)
        if bullet:
            if current is not None:
                criteria.append(" ".join(current.split()))
            current = bullet.group(1).strip()
        elif stripped and current is not None:
            current = f"{current} {stripped}"
    if current is not None:
        criteria.append(" ".join(current.split()))
    return tuple(criteria)


def _read(project: Project) -> str:
    document = project.file(BACKLOG_PATH)
    if not document.is_file():
        raise BacklogError(f"{BACKLOG_PATH}: missing")
    return document.read_text(encoding="utf-8")


def _slices(project: Project) -> list[_Section]:
    sections, problems = _sections(_read(project))
    if problems:
        raise BacklogError(problems[0])
    return sections


def slices(project: Project) -> list[Slice]:
    """Read every slice section, failing loudly on an unusable status line."""

    return [
        Slice(section.id, section.title, section.status, section.notes, section.criteria)
        for section in _slices(project)
    ]


def problems(project: Project) -> list[str]:
    """Every slice-section problem, in document order; a missing backlog is not one."""

    document = project.file(BACKLOG_PATH)
    if not document.is_file():
        return []
    _parsed, problems = _sections(document.read_text(encoding="utf-8"))
    return problems


def next_slice(project: Project) -> Slice | None:
    """The first slice that is not Done, or None when the backlog has no work left."""

    for item in slices(project):
        if item.status != "Done":
            return item
    return None


def notes_naming(project: Project, slice_id: str) -> list[tuple[str, str]]:
    """Slice notes that name `slice_id`, in backlog order."""

    pattern = re.compile(rf"(?<![A-Za-z0-9]){re.escape(slice_id)}(?![A-Za-z0-9])")
    found: list[tuple[str, str]] = []
    for item in slices(project):
        if item.notes and pattern.search(item.notes):
            found.append((item.id, item.notes))
    return found


def _normalize_status(value: str) -> str:
    key = " ".join(value.strip().lower().replace("-", " ").replace("_", " ").split())
    status = _STATUS_ALIASES.get(key)
    if status is None:
        raise BacklogError(f"invalid status '{value}': expected {', '.join(SLICE_STATUSES)}")
    return status


def set_status(project: Project, slice_id: str, status: str) -> Slice:
    """Rewrite one slice's status line after checking the backlog invariants."""

    status = _normalize_status(status)
    text = _read(project)
    sections, problems = _sections(text)
    if problems:
        raise BacklogError(problems[0])

    target = next((section for section in sections if section.id == slice_id), None)
    if target is None:
        raise BacklogError(f"{BACKLOG_PATH}: slice '{slice_id}' not found")

    if status == "Done" and not (target.notes and target.notes.strip()):
        raise BacklogError(
            f"{BACKLOG_PATH}: slice '{slice_id}' cannot be Done without a Notes: subsection"
        )
    if status == "In progress":
        for section in sections:
            if section.id != slice_id and section.status == "In progress":
                raise BacklogError(
                    f"{BACKLOG_PATH}: slice '{section.id}' is already In progress; "
                    f"mark it Done before starting '{slice_id}'"
                )

    lines = text.splitlines(keepends=True)
    raw = lines[target.status_index]
    newline = raw[len(raw.rstrip("\r\n")) :]
    lines[target.status_index] = f"Status: {status}{newline}"
    project.file(BACKLOG_PATH).write_text("".join(lines), encoding="utf-8")
    return Slice(target.id, target.title, status, target.notes, target.criteria)
