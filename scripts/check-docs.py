#!/usr/bin/env python3
"""Standalone, vendored loom document checker.

Runs in CI with no plugin installed. Keep in sync with `loom/project.py`;
`tests/e2e/test_docs_parity.py` proves both implementations agree (ADR 0004).
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

CHECK_DOCS_VERSION = "1"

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


def _parse_settings(text: str) -> list[str]:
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
        if key in DEFAULTS:
            seen.add(key)
    return problems


def _document_status(text: str, path: str) -> list[str]:
    statuses: list[str] = []
    for raw in text.splitlines():
        if raw.startswith("## "):
            break
        match = _STATUS_RE.match(raw)
        if match:
            statuses.append(match.group(1).strip())
    if not statuses:
        return [f"{path}: missing 'Status: Draft' or 'Status: Approved'"]
    if len(statuses) > 1:
        return [f"{path}: more than one Status line"]
    value = statuses[0]
    if value not in DOC_STATUSES:
        return [f"{path}: invalid status '{value}': expected Draft or Approved"]
    return []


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


def check(root: str | Path) -> list[str]:
    """Return every document-contract problem under `root`, in stable order."""

    root = Path(root)
    problems: list[str] = []
    marker = root / MARKER
    if not marker.is_file():
        problems.append(".loom: missing")
    else:
        problems.extend(_parse_settings(marker.read_text(encoding="utf-8")))
    for path in GATED_DOCUMENTS:
        document = root / path
        if not document.is_file():
            problems.append(f"{path}: missing")
            continue
        text = document.read_text(encoding="utf-8")
        problems.extend(_document_status(text, path))
        if path == "docs/backlog.md":
            problems.extend(_slice_problems(text, path))
    return problems


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if "--version" in args:
        print(f"check-docs.py {CHECK_DOCS_VERSION}")
        return 0
    if len(args) > 1:
        print("usage: check-docs.py [--version] [root]", file=sys.stderr)
        return 2
    root = Path(args[0]) if args else Path.cwd()
    problems = check(root)
    for problem in problems:
        print(problem, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
