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
    """Test build prompt records notes before marking the slice done (R18)."""
    text = body("build")
    for phrase in ("`Notes:` subsection", "problems encountered", "set-status <Snn> Done"):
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
