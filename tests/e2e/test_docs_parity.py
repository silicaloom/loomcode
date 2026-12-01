from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest

from loom.backlog import problems as backlog_problems
from loom.project import Project

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / "templates" / "check-docs.py"
VENDORED = ROOT / "scripts" / "check-docs.py"

spec = importlib.util.spec_from_file_location("vendored_check_docs", TEMPLATE)
assert spec is not None and spec.loader is not None
check_docs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_docs)

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"
DOC_PATHS = ("docs/requirements.md", "docs/architecture.md", "docs/backlog.md")


def make_project(root: Path, case: str) -> None:
    settings = SETTINGS
    if case == "healthy":
        body_status = "Approved"
        backlog_extra = "## S01: One\n\nStatus: Done\n"
    elif case == "missing_marker":
        body_status = "Approved"
        backlog_extra = ""
    elif case == "bad_settings":
        settings = "ci: sometimes\n"
        body_status = "Approved"
        backlog_extra = ""
    elif case == "bad_status":
        body_status = "draft"
        backlog_extra = ""
    elif case == "bad_slice":
        body_status = "Approved"
        backlog_extra = "## S01: One\n\nNo status here.\n"
    elif case == "missing_docs":
        body_status = None
        backlog_extra = ""
    else:
        raise AssertionError(case)

    if case != "missing_marker":
        (root / ".loom").write_text(settings, encoding="utf-8")
    for path in DOC_PATHS:
        if body_status is None:
            continue
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        text = f"# Document\n\nStatus: {body_status}\n\n"
        if path == "docs/backlog.md":
            text += backlog_extra
        document.write_text(text, encoding="utf-8")


CASES = [
    "healthy",
    "missing_marker",
    "bad_settings",
    "bad_status",
    "bad_slice",
    "missing_docs",
]


def test_the_vendored_checker_is_byte_identical_to_the_template() -> None:
    """Test the vendored checker is byte identical to the template (R18)."""
    assert VENDORED.read_bytes() == TEMPLATE.read_bytes()


@pytest.mark.parametrize("case", CASES)
def test_core_and_vendored_checker_report_identically(tmp_path: Path, case: str) -> None:
    """Test core and vendored checker report identically (R18)."""
    make_project(tmp_path, case)
    project = Project(tmp_path)
    core_problems = project.document_problems() + backlog_problems(project)
    assert core_problems == check_docs.check(tmp_path)


@pytest.mark.parametrize("case", CASES)
def test_vendored_checker_exit_matches_core_problems(tmp_path: Path, case: str) -> None:
    make_project(tmp_path, case)
    template = subprocess.run(
        [sys.executable, str(TEMPLATE), str(tmp_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    vendored = subprocess.run(
        [sys.executable, str(VENDORED), str(tmp_path)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert template.stdout == vendored.stdout
    assert template.stderr == vendored.stderr
    assert template.returncode == vendored.returncode
    assert vendored.returncode == (1 if check_docs.check(tmp_path) else 0)
