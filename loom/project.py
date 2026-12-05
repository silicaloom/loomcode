"""Project discovery and plain-text document state."""

from __future__ import annotations

import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

MARKER = ".loom"

GATED_DOCUMENTS = (
    "docs/requirements.md",
    "docs/architecture.md",
    "docs/backlog.md",
)

DOC_STATUSES = ("Draft", "Approved")

STAGE_NAMES = ("spec", "design", "build", "fix", "release")
THINKING_SETTING = "thinking"
THINKING_LEVELS = ("off", "minimal", "low", "medium", "high")
THINKING_DEFAULT = "medium"

DEFAULTS = {
    "language": "English",
    "ci": "yes",
    "stop-after-slice": "yes",
}
BOOLEAN_SETTINGS = ("ci", "stop-after-slice")
CONTEXT_SETTING = "context"
CONTEXT_KEYS = ("compaction-trigger", "keep-recent")
SECTION_KEYS = (CONTEXT_SETTING, THINKING_SETTING)

_STATUS_RE = re.compile(r"^Status:\s*(.*)$")


class LoomError(Exception):
    """A project-state problem the human must fix."""


class DocumentError(LoomError):
    """A gated document is missing or carries an unusable status line."""

    def __init__(self, path: str, problem: str) -> None:
        self.path = path
        self.problem = problem
        super().__init__(f"{path}: {problem}")


def _context_form(value: str) -> str | None:
    """Whether a context value is a `(0, 1)` window fraction or a token count."""

    try:
        number = float(value)
    except ValueError:
        return None
    if not math.isfinite(number):
        return None
    if 0 < number < 1:
        return "fraction"
    if number >= 1 and number.is_integer():
        return "count"
    return None


def _parse_context_setting(
    number: int,
    key: str,
    value: str,
    full: str,
    values: dict[str, str],
    forms: dict[str, str],
    problems: list[str],
) -> None:
    if key not in CONTEXT_KEYS:
        problems.append(f".loom: line {number}: unknown setting '{full}'")
        return
    form = _context_form(value)
    if form is None:
        problems.append(
            f".loom: line {number}: invalid value for '{full}': "
            "expected a fraction between 0 and 1 or a positive token count"
        )
    elif key in values and forms[key] == form:
        problems.append(f".loom: line {number}: duplicate setting '{full}'")
    elif form == "count" or key not in values:
        values[key] = value
        forms[key] = form


def _parse_thinking_setting(
    number: int,
    key: str,
    value: str,
    full: str,
    values: dict[str, str],
    problems: list[str],
) -> None:
    if key not in STAGE_NAMES:
        problems.append(f".loom: line {number}: unknown setting '{full}'")
    elif value not in THINKING_LEVELS:
        problems.append(
            f".loom: line {number}: invalid value for '{full}': "
            f"expected one of {', '.join(THINKING_LEVELS)}"
        )
    elif key in values:
        problems.append(f".loom: line {number}: duplicate setting '{full}'")
    else:
        values[key] = value


def _parse_settings(
    text: str,
) -> tuple[list[tuple[str, str]], dict[str, dict[str, str]], list[str]]:
    entries: list[tuple[str, str]] = []
    sections: dict[str, dict[str, str]] = {
        CONTEXT_SETTING: {},
        THINKING_SETTING: {},
    }
    forms: dict[str, str] = {}
    problems: list[str] = []
    seen: set[str] = set()
    section: str | None = None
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
        if raw[:1].isspace():
            if section is None:
                problems.append(f".loom: line {number}: unexpected indented setting '{key}'")
                continue
            full = f"{section}.{key}"
            if not key:
                problems.append(f".loom: line {number}: empty key")
            elif not value:
                problems.append(f".loom: line {number}: empty value for '{full}'")
            elif section == CONTEXT_SETTING:
                _parse_context_setting(number, key, value, full, sections[section], forms, problems)
            else:
                _parse_thinking_setting(number, key, value, full, sections[section], problems)
            continue
        section = None
        if not key:
            problems.append(f".loom: line {number}: empty key")
        elif key not in DEFAULTS and key not in SECTION_KEYS:
            problems.append(f".loom: line {number}: unknown setting '{key}'")
        elif key in seen:
            problems.append(f".loom: line {number}: duplicate setting '{key}'")
        elif key in SECTION_KEYS:
            if value:
                problems.append(f".loom: line {number}: '{key}' must start a section")
            else:
                section = key
                seen.add(key)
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
    return entries, sections, problems


def _preamble_status_values(text: str) -> list[str]:
    statuses: list[str] = []
    for raw in text.splitlines():
        if raw.startswith("## "):
            break
        match = _STATUS_RE.match(raw)
        if match:
            statuses.append(match.group(1).strip())
    return statuses


def _document_status(text: str, path: str) -> tuple[str | None, list[str]]:
    statuses = _preamble_status_values(text)
    if not statuses:
        return None, [f"{path}: missing 'Status: Draft' or 'Status: Approved'"]
    if len(statuses) > 1:
        return None, [f"{path}: more than one Status line"]
    value = statuses[0]
    if value not in DOC_STATUSES:
        return None, [f"{path}: invalid status '{value}': expected Draft or Approved"]
    return value, []


def _set_status(text: str, status: str) -> str:
    """Rewrite the first preamble status line, preserving line endings."""

    lines = text.splitlines(keepends=True)
    for index, raw in enumerate(lines):
        if raw.startswith("## "):
            break
        if _STATUS_RE.match(raw):
            newline = raw[len(raw.rstrip("\r\n")) :]
            lines[index] = f"Status: {status}{newline}"
            break
    return "".join(lines)


def _edited_text(text: str, edits: Any) -> str | None:
    """Apply native edit blocks to `text`, or return None when they cannot apply."""

    if not isinstance(edits, list):
        return None
    for edit in edits:
        if not isinstance(edit, Mapping):
            return None
        old_text = edit.get("oldText")
        new_text = edit.get("newText")
        if not isinstance(old_text, str) or not isinstance(new_text, str) or not old_text:
            return None
        if old_text not in text:
            return None
        text = text.replace(old_text, new_text, 1)
    return text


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
        entries, _sections, problems = _parse_settings(marker.read_text(encoding="utf-8"))
        if problems:
            raise LoomError(problems[0])
        values = dict(DEFAULTS)
        values.update(dict(entries))
        return values

    def context(self) -> dict[str, str]:
        """The raw `context:` settings, validated; empty when the section is absent."""

        marker = self.root / MARKER
        if not marker.is_file():
            raise LoomError(".loom: missing")
        _entries, sections, problems = _parse_settings(marker.read_text(encoding="utf-8"))
        if problems:
            raise LoomError(problems[0])
        return sections[CONTEXT_SETTING]

    def thinking(self) -> dict[str, str]:
        """The raw `thinking:` settings, validated; empty when the section is absent."""

        marker = self.root / MARKER
        if not marker.is_file():
            raise LoomError(".loom: missing")
        _entries, sections, problems = _parse_settings(marker.read_text(encoding="utf-8"))
        if problems:
            raise LoomError(problems[0])
        return sections[THINKING_SETTING]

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

    def approve(self) -> list[str]:
        """Approve every gated document still waiting as Draft, naming those changed."""

        approved: list[str] = []
        for path in self.gated():
            if self.status_or_none(path) != "Draft":
                continue
            document = self.file(path)
            if not document.is_file():
                continue
            document.write_text(
                _set_status(document.read_text(encoding="utf-8"), "Approved"),
                encoding="utf-8",
            )
            approved.append(path)
        return approved

    def attempted_status(
        self, tool: str, tool_input: Mapping[str, Any]
    ) -> tuple[str, str | None] | None:
        """The gated path a write would touch and the Approved status it would leave.

        Returns None when the tool call targets no gated document or when the
        native input cannot be applied, so the caller only blocks a write that
        would actually mark a gated document Approved.
        """

        path = self._gated_path(tool_input.get("path"))
        if path is None:
            return None
        document = self.file(path)
        current = document.read_text(encoding="utf-8") if document.is_file() else ""
        if tool == "write":
            content = tool_input.get("content")
            if not isinstance(content, str):
                return None
            after = content
        elif tool == "edit":
            after = _edited_text(current, tool_input.get("edits"))
            if after is None:
                return None
        else:
            return None
        status = "Approved" if "Approved" in _preamble_status_values(after) else None
        return path, status

    def _gated_path(self, raw: object) -> str | None:
        if not isinstance(raw, str) or not raw:
            return None
        try:
            relative = self.file(raw).relative_to(self.root).as_posix()
        except (LoomError, ValueError):
            return None
        return relative if relative in GATED_DOCUMENTS else None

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
            problems.extend(_parse_settings(marker.read_text(encoding="utf-8"))[2])
        for path in GATED_DOCUMENTS:
            document = self.root / path
            if not document.is_file():
                problems.append(f"{path}: missing")
                continue
            text = document.read_text(encoding="utf-8")
            problems.extend(_document_status(text, path)[1])
        return problems
