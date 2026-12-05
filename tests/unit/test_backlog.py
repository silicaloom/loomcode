"""Backlog slice sections: status, notes, next slice, and status updates (S05, R18)."""

from __future__ import annotations

from pathlib import Path

import pytest

from loom import backlog as backlog_module
from loom.backlog import (
    BACKLOG_PATH,
    BacklogError,
    append_note,
    next_slice,
    notes_naming,
    problems,
    set_status,
    slices,
)
from loom.project import Project

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"
SLICES = """\
## S01: First slice

Status: Done

Acceptance criteria:
- It works. (R1)

Notes:
- Next (S02): keep one slice in progress.
- Mention S05 only in passing.

## S02: Second slice

Status: In progress

## S03: Third slice

Status: Todo
"""


def make_project(root: Path, body: str = SLICES) -> Project:
    (root / ".loom").write_text(SETTINGS, encoding="utf-8")
    for path, status in (
        ("docs/requirements.md", "Approved"),
        ("docs/architecture.md", "Approved"),
        (BACKLOG_PATH, "Approved"),
    ):
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        text = f"# Document\n\nStatus: {status}\n"
        if path == BACKLOG_PATH:
            text += f"\n{body}"
        document.write_text(text, encoding="utf-8")
    return Project(root)


def test_slices_reads_status_and_notes_from_each_section(tmp_path: Path) -> None:
    """Test slices reads status and notes from each section (R18)."""
    project = make_project(tmp_path)
    backlog = slices(project)

    assert [item.id for item in backlog] == ["S01", "S02", "S03"]
    assert [item.title for item in backlog] == ["First slice", "Second slice", "Third slice"]
    assert [item.status for item in backlog] == ["Done", "In progress", "Todo"]
    assert backlog[0].notes == (
        "- Next (S02): keep one slice in progress.\n- Mention S05 only in passing."
    )
    assert backlog[0].criteria == ("It works. (R1)",)
    assert backlog[1].notes is None
    assert backlog[1].criteria == ()


def test_slices_reads_wrapped_acceptance_criteria(tmp_path: Path) -> None:
    """Test slices reads wrapped acceptance criteria (R18)."""
    project = make_project(
        tmp_path,
        body=(
            "## S01: One\n\nStatus: Todo\n\nAcceptance criteria:\n"
            "- It fails before the code exists, naming the\n"
            "  criterion it cannot prove. (R2)\n"
            "- It passes once the code exists. (R1)\n\nNotes:\n- Next.\n"
        ),
    )

    assert slices(project)[0].criteria == (
        "It fails before the code exists, naming the criterion it cannot prove. (R2)",
        "It passes once the code exists. (R1)",
    )


def test_empty_backlog_has_no_slices_and_nothing_next(tmp_path: Path) -> None:
    project = make_project(tmp_path, body="")
    assert slices(project) == []
    assert next_slice(project) is None
    assert problems(project) == []


@pytest.mark.parametrize(
    ("body", "message"),
    [
        (
            "## S01: One\n\nNo status.\n",
            f"{BACKLOG_PATH}: slice 'S01' is missing a status line",
        ),
        (
            "## S01: One\n\nStatus: Working\n",
            f"{BACKLOG_PATH}: slice 'S01' has invalid status 'Working': "
            "expected Todo, In progress, Done",
        ),
        (
            "## S01: One\n\n  Status: Todo\n",
            f"{BACKLOG_PATH}: slice 'S01' is missing a status line",
        ),
        (
            "## S01: One\n\nStatus: Todo\nStatus: Done\n",
            f"{BACKLOG_PATH}: slice 'S01' has more than one Status line",
        ),
        (
            "## S01: One\n\nStatus: Todo\n\n## S01: Again\n\nStatus: Todo\n",
            f"{BACKLOG_PATH}: duplicate slice 'S01'",
        ),
    ],
)
def test_slices_fails_loudly_naming_a_slice_with_an_unusable_status(
    tmp_path: Path, body: str, message: str
) -> None:
    """Test slices fails loudly naming a slice with an unusable status (R18)."""
    project = make_project(tmp_path, body=body)
    with pytest.raises(BacklogError, match=message):
        slices(project)
    assert problems(project) == [message]


def test_next_slice_is_the_first_slice_not_done(tmp_path: Path) -> None:
    """Test next slice is the first slice not done (R18)."""
    project = make_project(tmp_path)
    assert next_slice(project) is not None
    assert next_slice(project).id == "S02"
    assert next_slice(project).status == "In progress"


def test_next_slice_prefers_the_first_todo_after_the_last_done(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        body=(
            "## S01: One\n\nStatus: Done\n\nNotes:\n- done.\n\n"
            "## S02: Two\n\nStatus: Todo\n\n"
            "## S03: Three\n\nStatus: Todo\n"
        ),
    )
    assert next_slice(project).id == "S02"


def test_notes_naming_finds_notes_that_reference_a_slice(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    assert notes_naming(project, "S02") == [
        ("S01", "- Next (S02): keep one slice in progress.\n- Mention S05 only in passing.")
    ]
    assert notes_naming(project, "S05") == [
        ("S01", "- Next (S02): keep one slice in progress.\n- Mention S05 only in passing.")
    ]
    assert notes_naming(project, "S01") == []
    assert notes_naming(project, "S040") == []


def test_notes_naming_ignores_notes_without_a_reference(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        body="## S01: One\n\nStatus: Done\n\nNotes:\n- No next slice named.\n\n"
        "## S02: Two\n\nStatus: Todo\n",
    )
    assert notes_naming(project, "S02") == []


def test_append_note_keeps_the_document_approved(tmp_path: Path) -> None:
    """Test append_note records Notes without reopening the approved backlog (R18)."""
    project = make_project(tmp_path)

    updated = append_note(project, "S02", "Next (S03): keep the seam narrow.")

    assert updated.id == "S02"
    assert updated.status == "In progress"
    document = (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")
    assert document.startswith("# Document\n\nStatus: Approved\n")
    backlog = slices(project)
    assert backlog[1].notes == "- Next (S03): keep the seam narrow."
    assert backlog[1].status == "In progress"
    assert "## S02: Second slice\n\nStatus: In progress" in document


def test_append_note_extends_an_existing_notes_subsection(tmp_path: Path) -> None:
    """Test append_note appends to existing Notes instead of replacing them (R18)."""
    project = make_project(tmp_path)

    append_note(project, "S01", "Review returned VERDICT: approved.\nKeep the gate green.")

    notes = slices(project)[0].notes or ""
    assert notes.startswith("- Next (S02): keep one slice in progress.")
    assert notes.endswith("- Review returned VERDICT: approved.\n  Keep the gate green.")
    assert "\n\n## S02: Second slice" in (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")


def test_append_note_refuses_an_unknown_slice_or_empty_text(tmp_path: Path) -> None:
    """Test append_note names an unknown slice and rejects empty note text (R18)."""
    project = make_project(tmp_path)

    with pytest.raises(BacklogError, match="slice 'S99' not found"):
        append_note(project, "S99", "Notes.")
    with pytest.raises(BacklogError, match="note text is empty"):
        append_note(project, "S02", "   ")


def test_set_status_rewrites_only_the_slice_status_line(tmp_path: Path) -> None:
    body = (
        "## S01: One\n\nStatus: Done\n\nNotes:\n- Next (S02): go.\n\n"
        "## S02: Two\n\nStatus: Todo\n\n"
        "## S03: Third slice\n\nStatus: Todo\n"
    )
    project = make_project(tmp_path, body=body)
    before = (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")

    updated = set_status(project, "S03", "In progress")

    assert updated.id == "S03"
    assert updated.status == "In progress"
    assert (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8") == before.replace(
        "## S03: Third slice\n\nStatus: Todo",
        "## S03: Third slice\n\nStatus: In progress",
    )
    with pytest.raises(BacklogError, match="'S03' is already In progress"):
        set_status(project, "S02", "In progress")


def test_set_status_refuses_done_without_notes_naming_the_slice(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        body="## S01: One\n\nStatus: In progress\n\n## S02: Two\n\nStatus: Todo\n",
    )
    with pytest.raises(BacklogError) as raised:
        set_status(project, "S01", "Done")
    assert "'S01'" in str(raised.value)
    assert "Notes: subsection" in str(raised.value)
    assert (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8").count("Status: In progress") == 1


def test_set_status_refuses_done_with_an_empty_notes_subsection(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        body="## S01: One\n\nStatus: In progress\n\nNotes:\n\n## S02: Two\n\nStatus: Todo\n",
    )
    with pytest.raises(BacklogError, match="'S01'"):
        set_status(project, "S01", "Done")


def test_set_status_marks_done_when_notes_record_guidance(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        body="## S01: One\n\nStatus: In progress\n\nNotes:\n- Next (S02): go.\n\n"
        "## S02: Two\n\nStatus: Todo\n",
    )
    updated = set_status(project, "S01", "Done")
    assert updated.status == "Done"
    assert "Status: Done" in (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")


def test_set_status_names_the_second_in_progress_slice(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    with pytest.raises(BacklogError) as raised:
        set_status(project, "S03", "In progress")
    message = str(raised.value)
    assert "S02" in message
    assert "S03" in message
    assert "In progress" in message


def test_set_status_allows_a_slice_already_in_progress_to_stay_in_progress(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    assert set_status(project, "S02", "In progress").status == "In progress"


@pytest.mark.parametrize(
    ("slice_id", "status", "expected"),
    [
        ("S01", "Done", "Done"),
        ("S01", "done", "Done"),
        ("S01", "in-progress", "In progress"),
        ("S01", "In Progress", "In progress"),
        ("S03", "todo", "Todo"),
    ],
)
def test_set_status_normalizes_common_status_spellings(
    tmp_path: Path, slice_id: str, status: str, expected: str
) -> None:
    body = (
        "## S01: One\n\nStatus: In progress\n\nNotes:\n- Guidance.\n\n"
        "## S03: Three\n\nStatus: Todo\n"
    )
    project = make_project(tmp_path, body=body)
    updated = set_status(project, slice_id, status)
    assert updated.status == expected


def test_set_status_names_an_unknown_slice(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    with pytest.raises(BacklogError, match="slice 'S99' not found"):
        set_status(project, "S99", "Done")


def test_set_status_refuses_a_backlog_with_an_unusable_slice(tmp_path: Path) -> None:
    body = "## S01: One\n\nStatus: Todo\n\n## S02: Two\n\nNo status.\n"
    project = make_project(tmp_path, body=body)
    before = (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")
    with pytest.raises(BacklogError, match="slice 'S02' is missing a status line"):
        set_status(project, "S01", "Done")
    assert (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8") == before


def test_set_status_rejects_an_invalid_status(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    with pytest.raises(BacklogError, match="invalid status 'Finished'"):
        set_status(project, "S02", "Finished")


def test_problems_is_empty_for_a_slice_with_a_notes_section(tmp_path: Path) -> None:
    assert problems(make_project(tmp_path)) == []


def test_problems_is_empty_when_the_backlog_is_missing(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    (tmp_path / BACKLOG_PATH).unlink()
    assert problems(project) == []
    with pytest.raises(BacklogError, match="docs/backlog.md: missing"):
        next_slice(project)


def test_archive_refuses_until_every_slice_is_done(tmp_path: Path) -> None:
    """Test archive refuses until every slice is done (R11, R18)."""
    project = make_project(
        tmp_path,
        body=(
            "## S01: One\n\nStatus: Done\n\nNotes:\n- Ready.\n\n"
            "## S02: Two\n\nStatus: In progress\n"
        ),
    )
    before = (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")

    with pytest.raises(backlog_module.BacklogError, match="S02"):
        backlog_module.archive(project, "v0.1.0")

    assert not (tmp_path / "docs/backlog/v0.1.0.md").exists()
    assert (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8") == before


def test_archive_copies_done_sections_and_leaves_an_empty_draft_backlog(
    tmp_path: Path,
) -> None:
    """Test archive copies done sections and leaves an empty draft backlog (R11, R18)."""
    project = make_project(
        tmp_path,
        body=(
            "## S01: First slice\n\nStatus: Done\n\nAcceptance criteria:\n"
            "- It works. (R1)\n\nNotes:\n- Next (S02): keep going.\n\n"
            "## S02: Second slice\n\nStatus: Done\n\nAcceptance criteria:\n"
            "- It also works. (R2)\n\nNotes:\n- Done.\n"
        ),
    )
    original = (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")

    written = backlog_module.archive(project, "v0.1.0")

    assert Path(written).name == "v0.1.0.md"
    archive = (tmp_path / "docs/backlog/v0.1.0.md").read_text(encoding="utf-8")
    assert original[original.index("## S01:") : original.index("## S02:")].rstrip("\n") in archive
    assert original[original.index("## S02:") :].rstrip("\n") in archive
    assert "Status: Done" in archive
    assert "- It works. (R1)" in archive
    assert "Notes:\n- Next (S02): keep going." in archive

    backlog = (tmp_path / BACKLOG_PATH).read_text(encoding="utf-8")
    assert backlog.startswith("# Document\n\nStatus: Draft\n")
    assert "## S" not in backlog
    assert slices(project) == []
    assert next_slice(project) is None
