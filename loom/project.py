"""Project discovery and plain-text document state."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

MARKER = ".loom"

GATED_DOCUMENTS = (
    "docs/requirements.md",
    "docs/architecture.md",
    "docs/backlog.md",
)

DOC_STATUSES = ("Draft", "Approved")
SLICE_STATUSES = ("Todo", "In progress", "Done")

DEFAULTS = {
    "language": "English",
    "ci": "yes",
    "stop-after-slice": "yes",
}
BOOLEAN_SETTINGS = ("ci", "stop-after-slice")

_SLICE_RE = re.compile(r"^## (S\d+):")
_STATUS_RE = re.compile(r"^Status:\s*(.*)$")


class LoomError(Exception):
    """A project-state problem the human must fix."""


class DocumentError(LoomError):
    """A gated document is missing or carries an unusable status line."""

    def __init__(self, path: str, problem: str) -> None:
        self.path = path
        self.problem = problem
        super().__init__(f"{path}: {problem}")


def _parse_settings(text: str) -> tuple[list[tuple[str, str]], list[str]]:
    entries: list[tuple[str, str]] = []
    problems: list[str] = []
    seen: set[str] = set()
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if ":" not in line:
            problems.append(f".loom: line {number}: expected 'key: value'")
            continue
        key, _, value = line.partition(":")
        key = key.strip()
        value = value.strip()
        if not key:
            problems.append(f".loom: line {number}: empty key")
        elif key not in DEFAULTS:
            problems.append(f".loom: line {number}: unknown setting '{key}'")
        elif key in seen:
            problems.append(f".loom: line {number}: duplicate setting '{key}'")
        elif not value:
            problems.append(f".loom: line {number}: empty value for '{key}'")
        elif key in BOOLEAN_SETTINGS and value not in ("yes", "no"):
            problems.append(
                f".loom: line {number}: invalid value for '{key}': expected 'yes' or 'no'"
            )
        else:
            entries.append((key, value))
        if key in DEFAULTS:
            seen.add(key)
    return entries, problems


def _document_status(text: str, path: str) -> tuple[str | None, list[str]]:
    statuses: list[str] = []
    for raw in text.splitlines():
        if raw.startswith("## "):
            break
        match = _STATUS_RE.match(raw)
        if match:
            statuses.append(match.group(1).strip())
    if not statuses:
        return None, [f"{path}: missing 'Status: Draft' or 'Status: Approved'"]
    if len(statuses) > 1:
        return None, [f"{path}: more than one Status line"]
    value = statuses[0]
    if value not in DOC_STATUSES:
        return None, [f"{path}: invalid status '{value}': expected Draft or Approved"]
    return value, []


def _slice_problems(text: str, path: str) -> list[str]:
    problems: list[str] = []
    seen: set[str] = set()
    lines = text.splitlines()
    for index, raw in enumerate(lines):
        match = _SLICE_RE.match(raw)
        if not match:
            continue
        slice_id = match.group(1)
        if slice_id in seen:
            problems.append(f"{path}: duplicate slice '{slice_id}'")
            continue
        seen.add(slice_id)
        statuses: list[str] = []
        following = index + 1
        while following < len(lines) and not lines[following].startswith("## "):
            status_match = _STATUS_RE.match(lines[following])
            if status_match:
                statuses.append(status_match.group(1).strip())
            following += 1
        if not statuses:
            problems.append(f"{path}: slice '{slice_id}' is missing a status line")
        elif len(statuses) > 1:
            problems.append(f"{path}: slice '{slice_id}' has more than one Status line")
        elif statuses[0] not in SLICE_STATUSES:
            problems.append(
                f"{path}: slice '{slice_id}' has invalid status '{statuses[0]}': "
                f"expected {', '.join(SLICE_STATUSES)}"
            )
    return problems


@dataclass(frozen=True)
class Project:
    """An adopted repository discovered through its `.loom` marker."""

    root: Path

    def __post_init__(self) -> None:
        object.__setattr__(self, "root", self.root.resolve())

    @classmethod
    def find(cls, start: str | Path) -> Project | None:
        current = Path(start).resolve()
        for candidate in (current, *current.parents):
            if (candidate / MARKER).is_file():
                return cls(candidate)
        return None

    def file(self, path: str) -> Path:
        candidate = (self.root / path).resolve()
        try:
            candidate.relative_to(self.root)
        except ValueError:
            raise LoomError(f"{path}: outside project root") from None
        return candidate

    def settings(self) -> dict[str, str]:
        marker = self.root / MARKER
        if not marker.is_file():
            raise LoomError(".loom: missing")
        entries, problems = _parse_settings(marker.read_text(encoding="utf-8"))
        if problems:
            raise LoomError(problems[0])
        values = dict(DEFAULTS)
        values.update(dict(entries))
        return values

    def gated(self) -> list[str]:
        return list(GATED_DOCUMENTS)

    def status(self, path: str) -> str:
        document = self.file(path)
        if not document.is_file():
            raise DocumentError(path, "missing")
        value, problems = _document_status(document.read_text(encoding="utf-8"), path)
        if problems:
            raise DocumentError(path, problems[0].split(": ", 1)[1])
        assert value is not None
        return value

    def status_or_none(self, path: str) -> str | None:
        try:
            return self.status(path)
        except LoomError:
            return None

    def stage(self) -> str:
        if self.status_or_none("docs/requirements.md") != "Approved":
            return "spec"
        if (
            self.status_or_none("docs/architecture.md") != "Approved"
            or self.status_or_none("docs/backlog.md") != "Approved"
        ):
            return "design"
        return "build"

    def document_problems(self) -> list[str]:
        problems: list[str] = []
        marker = self.root / MARKER
        if not marker.is_file():
            problems.append(".loom: missing")
        else:
            problems.extend(_parse_settings(marker.read_text(encoding="utf-8"))[1])
        for path in GATED_DOCUMENTS:
            document = self.root / path
            if not document.is_file():
                problems.append(f"{path}: missing")
                continue
            text = document.read_text(encoding="utf-8")
            problems.extend(_document_status(text, path)[1])
            if path == "docs/backlog.md":
                problems.extend(_slice_problems(text, path))
        return problems
