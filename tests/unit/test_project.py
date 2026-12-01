from __future__ import annotations

from pathlib import Path

import pytest

from loom.project import (
    DEFAULTS,
    GATED_DOCUMENTS,
    DocumentError,
    LoomError,
    Project,
)

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"


def make_project(
    root: Path,
    *,
    settings: str | None = SETTINGS,
    requirements: str | None = "Approved",
    architecture: str | None = "Approved",
    backlog: str | None = "Approved",
) -> Project:
    if settings is not None:
        (root / ".loom").write_text(settings, encoding="utf-8")
    documents = {
        "docs/requirements.md": requirements,
        "docs/architecture.md": architecture,
        "docs/backlog.md": backlog,
    }
    for path, status in documents.items():
        if status is None:
            continue
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        body = "# Document\n\n"
        if status:
            body += f"Status: {status}\n\n"
        body += "Portion of the document.\n"
        (root / path).write_text(body, encoding="utf-8")
    return Project(root)


def make_backlog(root: Path, slices: str, status: str = "Approved") -> None:
    (root / "docs").mkdir(parents=True, exist_ok=True)
    text = f"# Backlog\n\nStatus: {status}\n\n{slices}"
    (root / "docs/backlog.md").write_text(text, encoding="utf-8")


def test_find_walks_up_to_the_marker(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    nested = tmp_path / "docs" / "design"
    nested.mkdir(parents=True)
    assert Project.find(nested) == project
    assert Project.find(tmp_path) == project


def test_find_returns_none_outside_a_project(tmp_path: Path) -> None:
    assert Project.find(tmp_path) is None


def test_project_resolves_its_root(tmp_path: Path, monkeypatch) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert Project(Path(".")).root == tmp_path.resolve()


def test_settings_defaults_when_marker_has_only_comments(tmp_path: Path) -> None:
    make_project(tmp_path, settings="# nothing configured\n\n")
    assert Project(tmp_path).settings() == DEFAULTS


def test_settings_reads_overrides(tmp_path: Path) -> None:
    make_project(
        tmp_path,
        settings="language: Chinese\nci: no\nstop-after-slice: no\n",
    )
    values = Project(tmp_path).settings()
    assert values == {"language": "Chinese", "ci": "no", "stop-after-slice": "no"}


@pytest.mark.parametrize(
    ("settings", "message"),
    [
        ("language English\n", ".loom: line 1: expected 'key: value'"),
        ("language: \n", ".loom: line 1: empty value for 'language'"),
        (": English\n", ".loom: line 1: empty key"),
        ("colour: blue\n", ".loom: line 1: unknown setting 'colour'"),
        ("ci: maybe\n", ".loom: line 1: invalid value for 'ci': expected 'yes' or 'no'"),
        ("ci: yes\nci: no\n", ".loom: line 2: duplicate setting 'ci'"),
    ],
)
def test_settings_rejects_bad_lines_naming_the_line(
    tmp_path: Path, settings: str, message: str
) -> None:
    make_project(tmp_path, settings=settings)
    with pytest.raises(LoomError) as raised:
        Project(tmp_path).settings()
    assert str(raised.value) == message


def test_settings_requires_the_marker(tmp_path: Path) -> None:
    with pytest.raises(LoomError, match=".loom: missing"):
        Project(tmp_path).settings()


def test_gated_lists_the_three_documents() -> None:
    assert Project(Path("/tmp")).gated() == list(GATED_DOCUMENTS)


def test_status_reads_the_document_status(tmp_path: Path) -> None:
    make_project(tmp_path)
    assert Project(tmp_path).status("docs/requirements.md") == "Approved"


def test_status_reads_only_the_preamble_for_the_backlog(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    make_backlog(tmp_path, "## S01: First\n\nStatus: Todo\n", status="Draft")
    assert project.status("docs/backlog.md") == "Draft"


@pytest.mark.parametrize(
    ("body", "problem"),
    [
        ("# Document\n\nNo status here.\n", "missing 'Status: Draft' or 'Status: Approved'"),
        ("Status: Draft\nStatus: Approved\n", "more than one Status line"),
        ("Status: done\n", "invalid status 'done': expected Draft or Approved"),
    ],
)
def test_status_rejects_bad_documents(tmp_path: Path, body: str, problem: str) -> None:
    make_project(tmp_path)
    (tmp_path / "docs/requirements.md").write_text(body, encoding="utf-8")
    with pytest.raises(DocumentError) as raised:
        Project(tmp_path).status("docs/requirements.md")
    assert raised.value.path == "docs/requirements.md"
    assert raised.value.problem == problem


def test_status_names_a_missing_document(tmp_path: Path) -> None:
    make_project(tmp_path, requirements=None)
    with pytest.raises(DocumentError, match="docs/requirements.md: missing"):
        Project(tmp_path).status("docs/requirements.md")


def test_file_refuses_paths_outside_the_project(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    with pytest.raises(LoomError, match="outside project root"):
        project.file("../escape.md")


def test_stage_is_spec_until_requirements_are_approved(tmp_path: Path) -> None:
    make_project(tmp_path, requirements="Draft")
    assert Project(tmp_path).stage() == "spec"


def test_stage_is_design_until_design_documents_are_approved(tmp_path: Path) -> None:
    make_project(tmp_path, architecture="Draft")
    assert Project(tmp_path).stage() == "design"
    make_project(tmp_path, architecture="Approved", backlog="Draft")
    assert Project(tmp_path).stage() == "design"


def test_stage_is_build_when_every_gate_is_approved(tmp_path: Path) -> None:
    make_project(tmp_path)
    assert Project(tmp_path).stage() == "build"


def test_stage_treats_missing_requirements_as_spec(tmp_path: Path) -> None:
    make_project(tmp_path, requirements=None)
    assert Project(tmp_path).stage() == "spec"


def test_stage_treats_missing_architecture_as_design(tmp_path: Path) -> None:
    make_project(tmp_path, architecture=None)
    assert Project(tmp_path).stage() == "design"


def test_document_problems_is_empty_for_a_healthy_project(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    make_backlog(
        tmp_path,
        "## S01: First\n\nStatus: Done\n\n## S02: Second\n\nStatus: Todo\n",
    )
    assert project.document_problems() == []


def test_document_problems_reports_missing_marker_and_documents(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        settings=None,
        requirements=None,
        architecture=None,
        backlog=None,
    )
    assert project.document_problems() == [
        ".loom: missing",
        "docs/requirements.md: missing",
        "docs/architecture.md: missing",
        "docs/backlog.md: missing",
    ]


def test_document_problems_reports_settings_and_status_errors(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        settings="colour: blue\n",
        requirements="Draft\nStatus: Approved",
    )
    assert project.document_problems() == [
        ".loom: line 1: unknown setting 'colour'",
        "docs/requirements.md: more than one Status line",
    ]


@pytest.mark.parametrize(
    ("slices", "problem"),
    [
        ("## S01: First\n\nNo status.\n", "docs/backlog.md: slice 'S01' is missing a status line"),
        (
            "## S01: First\n\nStatus: Working\n",
            "docs/backlog.md: slice 'S01' has invalid status 'Working': "
            "expected Todo, In progress, Done",
        ),
        (
            "## S01: First\n\nStatus: Todo\nStatus: Done\n",
            "docs/backlog.md: slice 'S01' has more than one Status line",
        ),
        (
            "## S01: First\n\nStatus: Todo\n\n## S01: Again\n\nStatus: Todo\n",
            "docs/backlog.md: duplicate slice 'S01'",
        ),
    ],
)
def test_document_problems_reports_slice_status_errors(
    tmp_path: Path, slices: str, problem: str
) -> None:
    make_project(tmp_path)
    make_backlog(tmp_path, slices)
    assert Project(tmp_path).document_problems() == [problem]


def test_approve_transitions_only_pending_draft_documents(tmp_path: Path) -> None:
    project = make_project(tmp_path, requirements="Draft", architecture="Approved", backlog="Draft")
    assert project.approve() == ["docs/requirements.md", "docs/backlog.md"]
    assert project.status("docs/requirements.md") == "Approved"
    assert project.status("docs/architecture.md") == "Approved"
    assert project.status("docs/backlog.md") == "Approved"
    assert (tmp_path / "docs/requirements.md").read_text(encoding="utf-8") == (
        "# Document\n\nStatus: Approved\n\nPortion of the document.\n"
    )


def test_approve_is_a_no_op_when_everything_is_approved(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    assert project.approve() == []


def test_approve_skips_missing_and_malformed_documents(tmp_path: Path) -> None:
    project = make_project(tmp_path, requirements=None, architecture="Draft")
    (tmp_path / "docs/architecture.md").write_text("# Document\n\nno status\n", encoding="utf-8")
    assert project.approve() == []


def test_approve_preserves_a_missing_trailing_newline(tmp_path: Path) -> None:
    project = make_project(tmp_path, requirements="Draft")
    document = tmp_path / "docs/requirements.md"
    document.write_text("# Document\n\nStatus: Draft", encoding="utf-8")
    assert project.approve() == ["docs/requirements.md"]
    assert document.read_text(encoding="utf-8") == "# Document\n\nStatus: Approved"


def test_attempted_write_status_detects_a_new_approval(tmp_path: Path) -> None:
    project = make_project(tmp_path, requirements="Draft")
    after = "# Document\n\nStatus: Approved\n\nBody.\n"
    assert project.attempted_status(
        "write", {"path": "docs/requirements.md", "content": after}
    ) == (
        "docs/requirements.md",
        "Approved",
    )


def test_attempted_write_status_ignores_a_quoted_status_in_the_body(tmp_path: Path) -> None:
    project = make_project(tmp_path, requirements="Draft")
    document = tmp_path / "docs/requirements.md"
    document.write_text("# Document\n\nStatus: Draft\n\n## Details\n\nBody.\n", encoding="utf-8")
    attempts = project.attempted_status(
        "edit",
        {
            "path": "docs/requirements.md",
            "edits": [{"oldText": "Body.", "newText": "Quote: Status: Approved."}],
        },
    )
    assert attempts == ("docs/requirements.md", None)


def test_attempted_write_status_detects_an_edit_to_the_status_line(tmp_path: Path) -> None:
    project = make_project(tmp_path, requirements="Draft")
    attempts = project.attempted_status(
        "edit",
        {
            "path": "docs/requirements.md",
            "edits": [{"oldText": "Status: Draft", "newText": "Status: Approved"}],
        },
    )
    assert attempts == ("docs/requirements.md", "Approved")


def test_attempted_write_status_allows_setting_back_to_draft(tmp_path: Path) -> None:
    project = make_project(tmp_path, requirements="Approved")
    attempts = project.attempted_status(
        "edit",
        {
            "path": "docs/requirements.md",
            "edits": [{"oldText": "Status: Approved", "newText": "Status: Draft"}],
        },
    )
    assert attempts == ("docs/requirements.md", None)


@pytest.mark.parametrize(
    ("tool", "path", "tool_input"),
    [
        ("write", "README.md", {"content": "Status: Approved\n"}),
        ("write", "../outside.md", {"content": "Status: Approved\n"}),
        ("write", "docs/requirements.md", {"content": None}),
        ("edit", "docs/requirements.md", {"edits": "not a list"}),
        ("edit", "docs/requirements.md", {"edits": [{"oldText": "", "newText": "x"}]}),
        ("edit", "docs/requirements.md", {"edits": [{"oldText": "absent", "newText": "x"}]}),
        ("bash", "docs/requirements.md", {"command": "x"}),
    ],
)
def test_attempted_write_status_returns_none_for_unrelated_or_unapplicable_input(
    tmp_path: Path, tool: str, path: str, tool_input: dict
) -> None:
    project = make_project(tmp_path, requirements="Draft")
    assert project.attempted_status(tool, {"path": path, **tool_input}) is None


def test_attempted_write_status_treats_a_missing_gated_document_as_unapproved(
    tmp_path: Path,
) -> None:
    project = make_project(tmp_path, requirements=None)
    assert project.attempted_status(
        "write", {"path": "docs/requirements.md", "content": "Status: Approved\n"}
    ) == ("docs/requirements.md", "Approved")
