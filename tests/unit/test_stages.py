"""Stage prompts, prerequisite gates, and package-root rendering (S07)."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from loom import stages
from loom.project import Project

ROOT = Path(__file__).resolve().parents[2]
DOCUMENTS = (
    "docs/requirements.md",
    "docs/architecture.md",
    "docs/backlog.md",
)


def make_project(root: Path, statuses: dict[str, str] | None = None) -> Project:
    (root / ".loom").write_text(
        "language: English\nci: yes\nstop-after-slice: yes\n", encoding="utf-8"
    )
    statuses = statuses or {}
    for path in DOCUMENTS:
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        document.write_text(
            f"# Document\n\nStatus: {statuses.get(path, 'Approved')}\n", encoding="utf-8"
        )
    return Project(root)


def body(name: str) -> str:
    return stages.get(name).body


def test_stage_prompts_carry_frontmatter_and_stay_within_line_budget() -> None:
    """Test stage prompts carry frontmatter and stay within the line budget (R13)."""
    assert stages.prompt_problems(ROOT) == []
    for name in stages.stage_names():
        stage = stages.get(name)
        assert stage.description
        assert stage.body.strip()


def test_stage_prompts_are_not_ambient_skills() -> None:
    """Test stage prompts are not auto discovered as ambient skills (R13)."""
    prompt_dir = ROOT / stages.STAGES_DIR
    assert sorted(path.name for path in prompt_dir.glob("*.md")) == sorted(
        f"{name}.md" for name in stages.stage_names()
    )
    assert not list(prompt_dir.rglob("SKILL.md"))
    for name in stages.stage_names():
        text = (prompt_dir / f"{name}.md").read_text(encoding="utf-8")
        assert "disable-model-invocation: true" in text

    manifest = json.loads((ROOT / "adapters" / "pi" / "package.json").read_text(encoding="utf-8"))
    assert "skills" not in manifest["pi"]


def test_render_substitutes_package_root_and_appends_free_text() -> None:
    """Test render substitutes the package root and appends user free text (R1)."""
    request = "Please add a tiny observable behavior."
    for name in stages.stage_names():
        text = stages.render(name, request)
        assert "{{PACKAGE_ROOT}}" not in text
        assert str(ROOT) in text
        assert text.rstrip().endswith(request)


def test_spec_prompt_asks_options_first_and_separates_requirements() -> None:
    """Test spec prompt asks concrete options and separates requirements from design (R3)."""
    text = body("spec")
    for phrase in (
        "concrete options",
        "recommended default",
        "Functional requirements",
        "Non-functional requirements",
        "no internal design",
    ):
        assert phrase in text, phrase


def test_build_prompt_requires_red_before_green_warm_session_and_batches() -> None:
    """Test build prompt requires red-before-green, a warm session, and batched checks (R14)."""
    text = body("build")
    for phrase in (
        "red test commit",
        "same warm session",
        "once per batch",
        "one independent review",
        "loom.py verify",
    ):
        assert phrase in text, phrase


def test_build_prompt_refuses_scope_outside_the_slice() -> None:
    """Test build prompt refuses unrequested scope outside the slice (R7)."""
    text = body("build")
    assert "acceptance criteria" in text
    assert "unrequested" in text


def test_build_prompt_gates_review_on_green_checks_and_self_audit() -> None:
    """Test build prompt gates review on green checks and a self audit (R6, R14)."""
    text = body("build")
    for phrase in (
        "`make check`",
        "`make e2e`",
        "self-audited",
        "failing check",
        "Never review a red tree",
    ):
        assert phrase in text, phrase


def test_build_prompt_reviews_final_candidate_and_batches_findings() -> None:
    """Test build prompt reviews only the final candidate and batches findings (R8, R14)."""
    text = body("build")
    for phrase in (
        "final candidate commit",
        "batch every blocking finding",
        "one fix commit",
        "exactly one re-review",
        "minor findings",
    ):
        assert phrase in text, phrase


def test_build_prompt_records_notes_before_marking_done() -> None:
    """Test build prompt records notes without reopening the backlog and delivers (R18, R20)."""
    text = body("build")
    for phrase in (
        "loom.py note <Snn>",
        "without reopening the approved backlog",
        "set-status <Snn> Done",
        "loom.py deliver <Snn>",
        "squash-merges to `main`",
        "never force-push",
    ):
        assert phrase in text, phrase


@pytest.mark.parametrize(
    ("stage", "statuses", "prior", "gate"),
    [
        ("design", {"docs/requirements.md": "Draft"}, "spec", "docs/requirements.md"),
        ("build", {"docs/architecture.md": "Draft"}, "design", "docs/architecture.md"),
        ("release", {"docs/backlog.md": "Draft"}, "design", "docs/backlog.md"),
    ],
)
def test_prerequisite_problem_names_the_prior_stage_and_gate(
    tmp_path: Path,
    stage: str,
    statuses: dict[str, str],
    prior: str,
    gate: str,
) -> None:
    """Test stage prerequisites name the prior stage and closed gate (R1)."""
    project = make_project(tmp_path, statuses)
    problem = stages.prerequisite_problem(project, stage)
    assert problem is not None
    assert prior in problem
    assert gate in problem


def test_spec_stage_has_no_prerequisite_gate(tmp_path: Path) -> None:
    """Test the spec stage has no prerequisite gate (R1)."""
    project = make_project(
        tmp_path,
        {
            "docs/requirements.md": "Draft",
            "docs/architecture.md": "Draft",
            "docs/backlog.md": "Draft",
        },
    )
    assert stages.prerequisite_problem(project, "spec") is None


def test_build_stage_passes_when_every_gate_is_approved(tmp_path: Path) -> None:
    """Test the build stage passes when every prerequisite gate is approved (R1)."""
    project = make_project(tmp_path)
    assert stages.prerequisite_problem(project, "build") is None


def test_prompt_guard_detects_a_missing_package_reference(tmp_path: Path) -> None:
    shutil.copytree(ROOT / stages.STAGES_DIR, tmp_path / stages.STAGES_DIR)
    target = tmp_path / stages.STAGES_DIR / "spec.md"
    target.write_text(
        target.read_text(encoding="utf-8").replace("scripts/loom.py", "scripts/missing.py"),
        encoding="utf-8",
    )

    problems = stages.prompt_problems(tmp_path)

    assert any("scripts/missing.py" in problem for problem in problems)


def test_prompt_guard_detects_an_over_budget_prompt(tmp_path: Path) -> None:
    shutil.copytree(ROOT / stages.STAGES_DIR, tmp_path / stages.STAGES_DIR)
    target = tmp_path / stages.STAGES_DIR / "spec.md"
    text = target.read_text(encoding="utf-8")
    target.write_text(
        text + "\n".join(f"extra line {number}" for number in range(stages.PROMPT_LINE_BUDGET)),
        encoding="utf-8",
    )

    problems = stages.prompt_problems(tmp_path)

    assert any("line budget" in problem for problem in problems)


CONTEXT_RULES = (
    "batch",
    "locate before reading",
    "line or byte bound",
    "grep",
    "find",
    "explore",
)


def test_every_stage_prompt_names_the_context_efficiency_rules() -> None:
    """Test every stage prompt names the context-efficiency rules (R14)."""

    for name in stages.stage_names():
        text = " ".join(body(name).split()).lower()
        for rule in CONTEXT_RULES:
            assert rule in text, f"{name}.md does not name the '{rule}' rule"
        assert "glob" in text, f"{name}.md does not prefer find/grep over shell globbing"


def test_spec_prompt_points_to_the_bounded_explore_helper() -> None:
    """Test the prompts route discovery through the bounded explore helper (R14)."""

    for name in stages.stage_names():
        text = " ".join(body(name).split())
        assert "loom.py explore" in text, f"{name}.md never names the explore helper"
        assert "{{PACKAGE_ROOT}}/scripts/loom.py explore" in text


def test_fix_prompt_prioritizes_confirmed_defects_before_the_next_slice() -> None:
    """Test fix prompt prioritizes confirmed defects before the next slice (R10)."""
    text = " ".join(body("fix").split())

    for phrase in (
        "defect against an approved requirement",
        "request for new or changed requirements",
        "non-issue",
        "Ask the human only when the approved requirements leave the answer unclear",
        "Place each fix slice before the first `Todo` slice",
        "`Fixes: #<issue>`",
    ):
        assert phrase in text, phrase


def test_fix_prompt_sends_requests_outside_requirements_to_spec() -> None:
    """Test fix prompt sends requests outside requirements to spec (R7)."""
    text = " ".join(body("fix").split())

    for phrase in (
        "outside the approved requirements",
        "directed to the `spec` stage",
        "never added to the backlog",
    ):
        assert phrase in text, phrase


def test_release_prompt_describes_the_full_release_cut() -> None:
    """Test release prompt describes the full release cut (R11)."""
    text = " ".join(body("release").split())

    for phrase in (
        "every slice for this version is `Done`",
        "loom.py archive vX.Y.Z",
        "annotated `vX.Y.Z` tag",
        "release commit",
        "next patch version",
        "never move an existing tag",
        "docs/releases/vX.Y.Z.md",
        "proving tests",
        "known limits",
        "release token totals",
        "version in which it was released",
        "acceptance gate",
    ):
        assert phrase in text, phrase


def test_release_prompt_closes_at_design_without_a_between_releases_state() -> None:
    """Test release prompt closes at design without a between-releases state (R11)."""
    text = body("release")
    normalized = " ".join(text.split())

    assert "gap between releases" not in text
    assert "points to the `spec` stage for the next version" not in text
    for phrase in (
        "stay `Approved`",
        "reports `design`",
        "no slices planned",
        "does not reopen",
    ):
        assert phrase in normalized, phrase


def test_architecture_records_reopen_first_write_protection() -> None:
    """Test architecture records the reopen-first write-protection branch (R2)."""
    text = " ".join((ROOT / "docs/architecture.md").read_text(encoding="utf-8").split())

    assert "reopen-first" in text
    assert "edit" in text and "write" in text and "blocked" in text
    assert "reopen it to `Draft` first" in text
    assert "only path from `Draft` to `Approved`" in text
    assert "`loom set-status`" in text and "`loom archive`" in text
    assert "not agent edits" in text


def test_release_documents_describe_archive_and_archive_aware_trace() -> None:
    """Test release documents describe archive and archive-aware trace (R11, R18)."""
    architecture = (ROOT / "docs/architecture.md").read_text(encoding="utf-8")
    backlog_design = (ROOT / "docs/design/backlog.md").read_text(encoding="utf-8")

    for text in (architecture, backlog_design):
        assert "archive(project, version)" in text
        assert "docs/backlog/vX.Y.Z.md" in text
    assert "archived_slices(project)" in architecture
    assert "archive-aware" in architecture.lower()
    assert "empty `Draft` backlog" in backlog_design


FIVE_STAGES = ("spec", "design", "build", "fix", "release")


def test_exactly_five_stage_names_and_no_slice_prompt() -> None:
    """Test exactly five stage names exist and the slice prompt is gone (R1)."""
    assert stages.stage_names() == FIVE_STAGES
    prompt_dir = ROOT / stages.STAGES_DIR
    assert not (prompt_dir / "slice.md").exists()
    assert sorted(path.name for path in prompt_dir.glob("*.md")) == sorted(
        f"{name}.md" for name in FIVE_STAGES
    )


def test_build_prompt_starts_by_selecting_and_marking_one_slice() -> None:
    """Test build selects, confirms, lists, and marks one slice before red tests (R1, R18)."""
    text = body("build")
    selection, _, red_tests = text.partition("## 2. Red tests")
    normalized = " ".join(selection.split())

    assert red_tests
    for phrase in (
        "loom.py next",
        "testable",
        "`(R<n>)`",
        "proving tests",
        "files to change",
        'set-status <Snn> "In progress"',
        "same warm session",
        "no second stage command",
    ):
        assert phrase in normalized, phrase
    assert selection.index("set-status") < text.index("## 2. Red tests")


def test_status_states_are_only_spec_design_and_build(tmp_path: Path) -> None:
    """Test workflow status names only spec, design, or build, never slice (R1)."""
    assert "slice" not in stages.stage_names()
    for statuses, expected in (
        ({"docs/requirements.md": "Draft"}, "spec"),
        ({"docs/architecture.md": "Draft"}, "design"),
        ({}, "build"),
    ):
        project = make_project(tmp_path, statuses)
        assert project.stage() == expected
        assert project.stage() in {"spec", "design", "build"}


def test_the_five_stage_prompts_stay_bounded_and_reference_real_files() -> None:
    """Test the five prompts stay within budget, reference real files, and are not skills (R13)."""
    assert stages.stage_names() == FIVE_STAGES
    assert stages.prompt_problems(ROOT) == []
    prompt_dir = ROOT / stages.STAGES_DIR
    assert sorted(path.name for path in prompt_dir.glob("*.md")) == sorted(
        f"{name}.md" for name in FIVE_STAGES
    )
    assert not list(prompt_dir.rglob("SKILL.md"))
    for name in FIVE_STAGES:
        text = (prompt_dir / f"{name}.md").read_text(encoding="utf-8")
        assert "disable-model-invocation: true" in text


def test_docs_describe_five_stages_and_the_folded_build_selection() -> None:
    """Test architecture, stage design, and README describe five stages and folded build (R1)."""
    architecture = " ".join((ROOT / "docs/architecture.md").read_text(encoding="utf-8").split())
    stage_design = " ".join((ROOT / "docs/design/stages.md").read_text(encoding="utf-8").split())
    readme = " ".join((ROOT / "README.md").read_text(encoding="utf-8").split())

    for text in (architecture, stage_design, readme):
        assert "five" in text.lower(), "document does not describe five stages"
    assert "fold" in architecture.lower()
    assert "fold" in stage_design.lower()
    assert "select and confirm" in readme.lower()


def test_spec_and_design_reopen_only_changed_documents_at_stage_start() -> None:
    """Test spec and design reopen only documents they change at stage start (R2)."""
    spec = " ".join(body("spec").split())
    design = " ".join(body("design").split())

    assert "start of a new requirement round" in spec
    assert "`Status: Draft`" in spec
    assert "start of the design stage" in design
    assert "only when" in design
    assert "stays `Approved`" in design


def test_spec_and_design_never_tell_an_agent_to_approve() -> None:
    """Test spec and design reopen at stage start and never approve a document (R2)."""
    spec = " ".join(body("spec").split())
    design = " ".join(body("design").split())

    for text in (spec, design):
        assert "Never write `Status: Approved`" in text
        assert "only the human approves" in text.lower()
