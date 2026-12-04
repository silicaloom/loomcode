"""Requirement-to-test traceability (S06, R4)."""

from __future__ import annotations

from pathlib import Path

import pytest

from loom.project import Project
from loom.trace import TraceError, build, problems, report

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"

REQUIREMENTS = """\
# Requirements

Status: Approved

## Functional Requirements

1. **Alpha (R1).** Alpha behavior.
2. **Beta (R2).** Beta behavior.
3. **Gamma (R3).** Gamma behavior.

## Non-Functional Requirements

4. **Fast (R4).** Fast behavior.
"""

BACKLOG = """\
## S01: One

Status: Done

Acceptance criteria:
- Alpha works. (R1)

## S02: Two

Status: In progress

Acceptance criteria:
- Beta works. (R2)

## S03: Three

Status: Todo

Acceptance criteria:
- Gamma works. (R3)

## S04: Four

Status: Todo

Acceptance criteria:
- Fast. (R4)
"""

TESTS = {
    "test_alpha.py": '''def test_alpha() -> None:\n    """Alpha is observable (R1)."""\n''',
    "test_beta.py": '''def test_beta() -> None:\n    """Beta is observable (R2)."""\n''',
}


def make_project(
    root: Path,
    *,
    requirements: str = REQUIREMENTS,
    backlog: str = BACKLOG,
    tests: dict[str, str] | None = None,
    tests_module: str | None = None,
) -> Project:
    (root / ".loom").write_text(SETTINGS, encoding="utf-8")
    documents = {
        "docs/requirements.md": requirements,
        "docs/architecture.md": "# Architecture\n\nStatus: Approved\n",
        "docs/backlog.md": f"# Backlog\n\nStatus: Approved\n\n{backlog}",
    }
    for path, text in documents.items():
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        document.write_text(text, encoding="utf-8")
    for name, source in (TESTS if tests is None else tests).items():
        test_file = root / "tests" / name
        test_file.parent.mkdir(parents=True, exist_ok=True)
        test_file.write_text(source, encoding="utf-8")
    if tests_module is not None:
        test_file = root / "tests" / "test_module.py"
        test_file.parent.mkdir(parents=True, exist_ok=True)
        test_file.write_text(tests_module, encoding="utf-8")
    return Project(root)


def test_build_reads_requirements_criteria_and_test_markers(tmp_path: Path) -> None:
    """Test build reads requirements criteria and test markers (R4)."""
    trace = build(make_project(tmp_path))

    assert [item.id for item in trace.requirements] == ["R1", "R2", "R3", "R4"]
    assert [item.title for item in trace.requirements] == ["Alpha", "Beta", "Gamma", "Fast"]
    assert trace.requirements[0].slices == ("S01",)
    assert trace.requirements[0].tests == ("tests/test_alpha.py::test_alpha",)
    assert trace.requirements[2].tests == ()
    assert [item.slice_id for item in trace.criteria] == ["S01", "S02", "S03", "S04"]
    assert trace.criteria[0].requirements == ("R1",)
    assert trace.criteria[0].tests == ("tests/test_alpha.py::test_alpha",)
    assert problems(trace) == []


def test_report_lists_every_requirement_and_its_tests(tmp_path: Path) -> None:
    """Test report lists every requirement and its tests (R4)."""
    trace = build(make_project(tmp_path))
    output = report(trace)

    assert "R1: Alpha" in output
    assert "R2: Beta" in output
    assert "R3: Gamma" in output
    assert "R4: Fast" in output
    assert "tests/test_alpha.py::test_alpha" in output
    assert "tests/test_beta.py::test_beta" in output
    assert "none yet" in output


def test_problems_name_a_requirement_no_slice_serves(tmp_path: Path) -> None:
    """Test problems name a requirement no slice serves (R4)."""
    trace = build(
        make_project(
            tmp_path,
            backlog=(
                "## S01: One\n\nStatus: Done\n\nAcceptance criteria:\n- Alpha works. (R1)\n\n"
                "## S02: Two\n\nStatus: In progress\n\nAcceptance criteria:\n"
                "- Beta works. (R2)\n"
            ),
        )
    )

    assert problems(trace) == [
        "R3: no backlog slice serves it",
        "R4: no backlog slice serves it",
    ]


def test_problems_name_a_criterion_without_a_requirement_marker(tmp_path: Path) -> None:
    """Test problems name a criterion without a requirement marker (R4)."""
    trace = build(
        make_project(
            tmp_path,
            backlog=BACKLOG.replace("- Beta works. (R2)", "- Beta works."),
        )
    )

    assert problems(trace) == [
        "R2: no backlog slice serves it",
        "docs/backlog.md: S02: acceptance criterion has no (R<n>) marker: 'Beta works.'",
    ]


def test_problems_name_a_started_criterion_without_a_proving_test(tmp_path: Path) -> None:
    """Test problems name a started criterion without a proving test (R4)."""
    trace = build(make_project(tmp_path, tests={"test_alpha.py": TESTS["test_alpha.py"]}))

    assert problems(trace) == [
        "docs/backlog.md: S02: acceptance criterion has no proving test for R2: 'Beta works. (R2)'"
    ]


def test_a_todo_criterion_may_wait_for_the_test_its_slice_builds(tmp_path: Path) -> None:
    """Test a todo criterion may wait for the test its slice builds (R4)."""
    trace = build(make_project(tmp_path))

    assert [item.status for item in trace.criteria if item.slice_id in ("S03", "S04")] == [
        "Todo",
        "Todo",
    ]
    assert problems(trace) == []


def test_problems_name_a_criterion_referencing_an_unknown_requirement(tmp_path: Path) -> None:
    """Test problems name a criterion referencing an unknown requirement (R4)."""
    trace = build(
        make_project(
            tmp_path,
            backlog=BACKLOG.replace("- Beta works. (R2)", "- Beta works. (R9)"),
        )
    )

    assert problems(trace) == [
        "R2: no backlog slice serves it",
        "docs/backlog.md: S02: acceptance criterion references unknown requirement 'R9': "
        "'Beta works. (R9)'",
    ]


def test_problems_name_a_test_referencing_an_unknown_requirement(tmp_path: Path) -> None:
    """Test problems name a test referencing an unknown requirement (R4)."""
    trace = build(
        make_project(
            tmp_path,
            tests={**TESTS, "test_unknown.py": 'def test_unknown():\n    """Unknown (R9)."""\n'},
        )
    )

    assert problems(trace) == [
        "tests/test_unknown.py: test_unknown references unknown requirement 'R9'"
    ]


def test_a_module_docstring_does_not_prove_an_unmarked_test(tmp_path: Path) -> None:
    """Test a module docstring does not prove an unmarked test (R4)."""
    trace = build(
        make_project(
            tmp_path,
            tests={"test_alpha.py": TESTS["test_alpha.py"]},
            tests_module='"""Beta suite (R2)."""\n\ndef test_beta() -> None:\n    pass\n',
        )
    )

    assert (
        "docs/backlog.md: S02: acceptance criterion has no proving test for R2"
        in problems(trace)[0]
    )


def test_problems_name_a_numbered_requirement_without_a_marker(tmp_path: Path) -> None:
    """Test problems name a numbered requirement without a marker (R4)."""
    trace = build(
        make_project(tmp_path, requirements=REQUIREMENTS + "\n5. **Delta.** No marker.\n")
    )

    assert problems(trace) == ["docs/requirements.md: requirement 5 has no (R<n>) marker"]


def test_problems_name_a_duplicate_requirement(tmp_path: Path) -> None:
    """Test problems name a duplicate requirement (R4)."""
    trace = build(
        make_project(
            tmp_path,
            requirements=REQUIREMENTS + "\n5. **Alpha again (R1).** Duplicate.\n",
        )
    )

    assert problems(trace) == ["docs/requirements.md: duplicate requirement 'R1'"]


def test_build_fails_when_the_requirements_document_is_missing(tmp_path: Path) -> None:
    """Test build fails when the requirements document is missing (R4)."""
    project = make_project(tmp_path)
    (tmp_path / "docs" / "requirements.md").unlink()

    with pytest.raises(TraceError, match="docs/requirements.md: missing"):
        build(project)


def write_archive(root: Path, version: str, slices: str) -> None:
    directory = root / "docs" / "backlog"
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{version}.md").write_text(
        f"# Backlog {version}\n\nStatus: Approved\n\n{slices}", encoding="utf-8"
    )


def test_trace_counts_slices_from_the_current_backlog_and_every_archive(
    tmp_path: Path,
) -> None:
    """Test trace counts slices from the current backlog and every archive (R4, R15)."""
    project = make_project(
        tmp_path,
        backlog=(
            "## S03: Three\n\nStatus: Todo\n\nAcceptance criteria:\n- Gamma works. (R3)\n\n"
            "## S04: Four\n\nStatus: Todo\n\nAcceptance criteria:\n- Fast. (R4)\n"
        ),
    )
    write_archive(
        tmp_path,
        "v0.1.0",
        "## S01: One\n\nStatus: Done\n\nAcceptance criteria:\n- Alpha works. (R1)\n\n"
        "## S02: Two\n\nStatus: Done\n\nAcceptance criteria:\n- Beta works. (R2)\n",
    )

    trace = build(project)

    assert problems(trace) == []
    assert [item.slices for item in trace.requirements] == [
        ("S01",),
        ("S02",),
        ("S03",),
        ("S04",),
    ]
    assert [item.slice_id for item in trace.criteria] == ["S01", "S02", "S03", "S04"]


def test_trace_names_an_archived_criterion_without_a_proving_test(tmp_path: Path) -> None:
    """Test trace names an archived criterion without a proving test (R4, R15)."""
    project = make_project(
        tmp_path,
        requirements=(
            "# Requirements\n\nStatus: Approved\n\n## Functional Requirements\n\n"
            "1. **Alpha (R1).** Alpha behavior.\n"
        ),
        backlog="",
        tests={},
    )
    write_archive(
        tmp_path,
        "v0.1.0",
        "## S01: One\n\nStatus: Done\n\nAcceptance criteria:\n- Alpha works. (R1)\n",
    )

    assert problems(build(project)) == [
        "docs/backlog/v0.1.0.md: S01: acceptance criterion has no proving test "
        "for R1: 'Alpha works. (R1)'"
    ]
