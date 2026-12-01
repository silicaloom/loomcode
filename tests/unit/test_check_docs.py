from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

MODULE_PATH = Path(__file__).resolve().parents[2] / "templates" / "check-docs.py"

spec = importlib.util.spec_from_file_location("check_docs", MODULE_PATH)
assert spec is not None and spec.loader is not None
check_docs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check_docs)

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"


def make_project(
    root: Path,
    *,
    settings: str | None = SETTINGS,
    requirements: str | None = "Approved",
    architecture: str | None = "Approved",
    backlog: str | None = "Approved",
) -> None:
    if settings is not None:
        (root / ".loom").write_text(settings, encoding="utf-8")
    for path, body in (
        ("docs/requirements.md", requirements),
        ("docs/architecture.md", architecture),
        ("docs/backlog.md", backlog),
    ):
        if body is None:
            continue
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        text = "# Document\n\n"
        if body:
            text += f"Status: {body}\n\n"
        text += "Body.\n"
        (root / path).write_text(text, encoding="utf-8")


def test_check_accepts_a_healthy_project(tmp_path: Path) -> None:
    """Test check accepts a healthy project (R18)."""
    make_project(tmp_path)
    (tmp_path / "docs/backlog.md").write_text(
        "# Backlog\n\nStatus: Approved\n\n## S01: One\n\nStatus: Done\n\n"
        "## S02: Two\n\nStatus: In progress\n",
        encoding="utf-8",
    )
    assert check_docs.check(tmp_path) == []


def test_check_ignores_comments_and_blank_lines(tmp_path: Path) -> None:
    make_project(tmp_path, settings="# defaults\n\nci: no\n")
    assert check_docs.check(tmp_path) == []


def test_check_reports_missing_marker_and_documents(tmp_path: Path) -> None:
    assert check_docs.check(tmp_path) == [
        ".loom: missing",
        "docs/requirements.md: missing",
        "docs/architecture.md: missing",
        "docs/backlog.md: missing",
    ]


@pytest.mark.parametrize(
    ("settings", "problem"),
    [
        ("language English\n", ".loom: line 1: expected 'key: value'"),
        (": English\n", ".loom: line 1: empty key"),
        ("colour: blue\n", ".loom: line 1: unknown setting 'colour'"),
        ("ci: yes\nci: no\n", ".loom: line 2: duplicate setting 'ci'"),
        ("language: \n", ".loom: line 1: empty value for 'language'"),
        ("ci: maybe\n", ".loom: line 1: invalid value for 'ci': expected 'yes' or 'no'"),
        (
            "stop-after-slice: always\n",
            ".loom: line 1: invalid value for 'stop-after-slice': expected 'yes' or 'no'",
        ),
    ],
)
def test_check_reports_settings_problems(tmp_path: Path, settings: str, problem: str) -> None:
    make_project(tmp_path, settings=settings)
    assert check_docs.check(tmp_path) == [problem]


@pytest.mark.parametrize(
    ("body", "problem"),
    [
        ("", "docs/requirements.md: missing 'Status: Draft' or 'Status: Approved'"),
        ("Draft\nStatus: Approved", "docs/requirements.md: more than one Status line"),
        ("done", "docs/requirements.md: invalid status 'done': expected Draft or Approved"),
    ],
)
def test_check_reports_document_status_problems(tmp_path: Path, body: str, problem: str) -> None:
    make_project(tmp_path, requirements=body)
    assert check_docs.check(tmp_path) == [problem]


@pytest.mark.parametrize(
    ("slices", "problem"),
    [
        ("## S01: One\n\nNo status.\n", "docs/backlog.md: slice 'S01' is missing a status line"),
        (
            "## S01: One\n\nStatus: Working\n",
            "docs/backlog.md: slice 'S01' has invalid status 'Working': "
            "expected Todo, In progress, Done",
        ),
        (
            "## S01: One\n\nStatus: Todo\nStatus: Done\n",
            "docs/backlog.md: slice 'S01' has more than one Status line",
        ),
        (
            "## S01: One\n\nStatus: Todo\n\n## S01: Again\n\nStatus: Todo\n",
            "docs/backlog.md: duplicate slice 'S01'",
        ),
    ],
)
def test_check_reports_slice_problems(tmp_path: Path, slices: str, problem: str) -> None:
    make_project(tmp_path, backlog="Approved")
    (tmp_path / "docs/backlog.md").write_text(
        f"# Backlog\n\nStatus: Approved\n\n{slices}", encoding="utf-8"
    )
    assert check_docs.check(tmp_path) == [problem]


def test_main_version(capsys) -> None:
    """Test main version (R18)."""
    assert check_docs.main(["--version"]) == 0
    assert capsys.readouterr().out == "check-docs.py 1\n"


def test_main_reports_problems_and_exits_nonzero(tmp_path: Path, capsys) -> None:
    make_project(tmp_path, requirements="done")
    assert check_docs.main([str(tmp_path)]) == 1
    assert "docs/requirements.md: invalid status 'done'" in capsys.readouterr().err


def test_main_passes_a_healthy_project(tmp_path: Path) -> None:
    make_project(tmp_path)
    assert check_docs.main([str(tmp_path)]) == 0


def test_main_defaults_to_the_working_directory(tmp_path: Path, monkeypatch) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert check_docs.main([]) == 0


def test_main_rejects_extra_arguments(capsys) -> None:
    assert check_docs.main(["a", "b"]) == 2
    assert "usage:" in capsys.readouterr().err
