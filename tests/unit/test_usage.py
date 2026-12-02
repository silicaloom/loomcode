"""Per-step token usage ledger and table rendering (S04, R12)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from loom.project import Project
from loom.usage import (
    FIELDS,
    LEDGER_PATH,
    UsageError,
    active_step,
    append,
    context_summary,
    format_table,
    pin_step,
    steps,
    total,
)

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"
SLICES = "## S01: First\n\nStatus: Done\n\n## S02: Second\n\nStatus: In progress\n"


def make_project(
    root: Path,
    *,
    slices: str | None = SLICES,
    requirements: str | None = "Approved",
    architecture: str | None = "Approved",
) -> Project:
    (root / ".loom").write_text(SETTINGS, encoding="utf-8")
    for path, status in (
        ("docs/requirements.md", requirements),
        ("docs/architecture.md", architecture),
    ):
        if status is None:
            continue
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        document.write_text(f"# Document\n\nStatus: {status}\n", encoding="utf-8")
    backlog = root / "docs/backlog.md"
    backlog.parent.mkdir(parents=True, exist_ok=True)
    text = "# Backlog\n\nStatus: Approved\n\n"
    if slices is not None:
        text += slices
    backlog.write_text(text, encoding="utf-8")
    return Project(root)


def ledger(project: Project) -> list[dict]:
    path = project.root / LEDGER_PATH
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


COMPLETE = {
    "input": 12480,
    "output": 3902,
    "cache_read": 96320,
    "cache_write": 4118,
    "reasoning": 1204,
    "cost": 0.0214,
}


def test_append_keeps_every_token_class_apart_and_tags_the_active_slice(tmp_path: Path) -> None:
    """Test append keeps every token class apart and tags the active slice (R12)."""
    project = make_project(tmp_path)
    entry = append(
        project,
        {
            "usage": {
                "input": 10,
                "output": 20,
                "cacheRead": 30,
                "cacheWrite": 40,
                "reasoning": 50,
                "cost": 0.125,
            }
        },
    )

    assert entry == {
        "step": "S02",
        "role": "builder",
        "input": 10,
        "output": 20,
        "cache_read": 30,
        "cache_write": 40,
        "reasoning": 50,
        "cost": 0.125,
    }
    assert ledger(project) == [entry]


def test_append_defaults_to_the_active_step_and_builder_role(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(project, {"usage": COMPLETE})
    assert ledger(project) == [{"step": "S02", "role": "builder", **COMPLETE}]


def test_append_accepts_an_explicit_step_and_role(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    entry = append(
        project,
        {"step": "S02", "role": "reviewer", "input": 7, "output": 3},
    )
    assert entry == {"step": "S02", "role": "reviewer", "input": 7, "output": 3}
    assert ledger(project) == [entry]


def test_append_omits_unreported_fields_instead_of_writing_zero(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    entry = append(project, {"step": "S02", "usage": {"input": 0, "output": 4}})
    assert entry == {"step": "S02", "role": "builder", "input": 0, "output": 4}
    assert "cache_read" not in entry
    assert "reasoning" not in entry
    assert "cost" not in entry


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("input", -1, "input must be a non-negative integer"),
        ("output", 1.5, "output must be a non-negative integer"),
        ("cacheRead", "many", "cache_read must be a non-negative integer"),
        ("reasoning", True, "reasoning must be a non-negative integer"),
        ("cost", -0.1, "cost must be a non-negative number"),
        ("cost", "free", "cost must be a non-negative number"),
    ],
)
def test_append_rejects_unusable_usage_values(
    tmp_path: Path, field: str, value: object, message: str
) -> None:
    project = make_project(tmp_path)
    with pytest.raises(UsageError) as raised:
        append(project, {"usage": {field: value}})
    assert message in str(raised.value)


def test_append_rejects_an_empty_step_or_role(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    with pytest.raises(UsageError, match="step must be a non-empty string"):
        append(project, {"step": "", "usage": {"input": 1}})
    with pytest.raises(UsageError, match="role must be a non-empty string"):
        append(project, {"role": "", "usage": {"input": 1}})


def test_append_creates_the_local_ledger_outside_the_working_tree(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(project, {"usage": {"input": 1}})
    assert (tmp_path / LEDGER_PATH).is_file()
    assert LEDGER_PATH in (tmp_path / LEDGER_PATH).as_posix()
    assert (tmp_path / ".git" / "loom").is_dir()


def test_active_step_is_the_slice_in_progress(tmp_path: Path) -> None:
    assert active_step(make_project(tmp_path)) == "S02"


def test_active_step_falls_back_to_the_first_todo_slice(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        slices="## S01: First\n\nStatus: Done\n\n## S02: Second\n\nStatus: Todo\n",
    )
    assert active_step(project) == "S02"


def test_active_step_is_the_stage_before_build(tmp_path: Path) -> None:
    assert active_step(make_project(tmp_path, requirements="Draft")) == "spec"
    assert active_step(make_project(tmp_path, architecture="Draft")) == "design"


def test_a_finished_slice_owns_its_closing_turn(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        slices=(
            "## S01: First\n\nStatus: Done\n\nNotes:\n- done.\n\n## S02: Second\n\nStatus: Todo\n"
        ),
    )
    assert active_step(project) == "S02"
    pin_step(project, "S01")
    assert active_step(project) == "S01"
    assert append(project, {"input": 10})["step"] == "S01"


def test_a_finished_slice_stops_claiming_turns_after_its_closing_turn(
    tmp_path: Path,
) -> None:
    """An idle conversation after a finished slice never accrues to it."""

    project = make_project(
        tmp_path,
        slices=(
            "## S01: First\n\nStatus: Done\n\nNotes:\n- done.\n\n## S02: Second\n\nStatus: Todo\n"
        ),
    )
    pin_step(project, "S01")
    assert append(project, {"input": 10})["step"] == "S01"
    assert append(project, {"input": 10})["step"] == "S02"
    assert append(project, {"input": 10})["step"] == "S02"


def test_an_explicit_step_never_consumes_the_pin(tmp_path: Path) -> None:
    project = make_project(
        tmp_path,
        slices=(
            "## S01: First\n\nStatus: Done\n\nNotes:\n- done.\n\n## S02: Second\n\nStatus: Todo\n"
        ),
    )
    pin_step(project, "S01")
    assert append(project, {"step": "design", "input": 10})["step"] == "design"
    assert active_step(project) == "S01"
    assert append(project, {"input": 10})["step"] == "S01"


def test_a_finished_slice_is_pinned_when_no_slice_is_waiting(tmp_path: Path) -> None:
    project = make_project(tmp_path, slices="## S01: First\n\nStatus: Done\n")
    pin_step(project, "S01")
    assert active_step(project) == "S01"


def test_active_step_prefers_an_in_progress_slice_over_a_stale_pin(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    pin_step(project, "S01")
    assert active_step(project) == "S02"


def test_active_step_ignores_a_pin_that_is_not_a_done_slice(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    pin_step(project, "S02")
    assert active_step(project) == "S02"
    pin_step(project, "S99")
    assert active_step(project) == "S02"


def test_active_step_is_build_when_no_slice_is_left(tmp_path: Path) -> None:
    project = make_project(tmp_path, slices="## S01: First\n\nStatus: Done\n")
    assert active_step(project) == "build"
    assert active_step(make_project(tmp_path, slices=None)) == "build"


def test_steps_totals_each_step_and_role_without_estimating(tmp_path: Path) -> None:
    """Test steps totals each step and role without estimating (R12)."""
    project = make_project(tmp_path)
    append(
        project,
        {
            "step": "S02",
            "role": "builder",
            "usage": {"input": 10, "output": 5, "reasoning": 3, "cost": 0.5},
        },
    )
    append(
        project,
        {
            "step": "S02",
            "role": "reviewer",
            "usage": {"input": 20, "output": 7, "cache_read": 100, "cache_write": 0},
        },
    )

    rows = steps(project)
    assert rows[0] == {
        "step": "S02",
        "role": "builder",
        "input": 10,
        "output": 5,
        "cache_read": None,
        "cache_write": None,
        "reasoning": 3,
        "cost": 0.5,
        "turns": 1,
        "mean_ctx": 10,
    }
    assert rows[1] == {
        "step": "S02",
        "role": "reviewer",
        "input": 20,
        "output": 7,
        "cache_read": 100,
        "cache_write": 0,
        "reasoning": None,
        "cost": None,
        "turns": 1,
        "mean_ctx": 120,
    }


def test_steps_is_empty_without_a_ledger(tmp_path: Path) -> None:
    assert steps(make_project(tmp_path)) == []


def test_steps_ignores_a_final_boundary_without_usage(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(project, {"step": "S02", "role": "builder", "final": True})
    assert steps(project) == []
    assert ledger(project) == [{"step": "S02", "role": "builder", "final": True}]


def test_steps_rejects_a_corrupt_ledger_line_naming_it(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    path = tmp_path / LEDGER_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"step": "S02", "role": "builder"}\nnot json\n', encoding="utf-8")
    with pytest.raises(UsageError, match=f"{LEDGER_PATH}: line 2: invalid JSON"):
        steps(project)


def test_format_table_shows_each_reported_metric_and_n_a_for_unreported(tmp_path: Path) -> None:
    """Test format table shows each reported metric and n a for unreported (R12)."""
    project = make_project(tmp_path)
    append(
        project,
        {
            "step": "S02",
            "role": "builder",
            "usage": {"input": 10, "output": 5, "reasoning": 3},
        },
    )
    table = format_table(steps(project))
    header = table.splitlines()[0].split()
    row = table.splitlines()[1].split()
    token_columns = ["step", "role", *FIELDS]
    assert header[: len(token_columns)] == token_columns
    assert row[: len(token_columns)] == ["S02", "builder", "10", "5", "n/a", "n/a", "3", "n/a"]


def test_format_table_never_adds_reasoning_to_output(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(project, {"step": "S02", "role": "builder", "usage": COMPLETE})
    table = format_table(steps(project))
    row = table.splitlines()[1].split()
    assert row[0:4] == ["S02", "builder", "12480", "3902"]
    assert row[6] == "1204"
    assert row[7] == "0.0214"
    assert row[3] == "3902"
    assert row[6] == "1204"


def test_format_table_totals_metrics_only_when_every_role_reported_them(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(
        project,
        {"step": "S02", "role": "builder", "usage": {"input": 10, "output": 5}},
    )
    append(
        project,
        {"step": "S02", "role": "reviewer", "usage": {"input": 20, "output": 7}},
    )
    table = format_table(steps(project))
    lines = table.splitlines()
    assert "S02" in lines[-1]
    assert lines[-1].split()[1] == "total"
    assert lines[-1].split()[2] == "30"
    assert lines[-1].split()[3] == "12"
    assert lines[-1].split()[4] == "n/a"


def test_format_table_renders_a_zero_that_was_reported_as_zero(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(
        project,
        {
            "step": "S02",
            "role": "builder",
            "usage": {
                "input": 0,
                "output": 0,
                "cache_read": 0,
                "cache_write": 0,
                "reasoning": 0,
                "cost": 0,
            },
        },
    )
    row = format_table(steps(project)).splitlines()[1].split()
    token_columns = ["step", "role", *FIELDS]
    assert row[: len(token_columns)] == ["S02", "builder", *(["0"] * len(FIELDS))]


def test_format_table_is_empty_without_usage() -> None:
    assert format_table([]) == "No usage recorded."


def test_the_ledger_keeps_the_six_separated_fields(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(project, {"usage": COMPLETE})
    assert set(ledger(project)[0]) == {"step", "role", *FIELDS}


def test_total_sums_every_field_that_all_sources_report() -> None:
    """Test summed reviewer usage stays honest when a field is missing (R12)."""

    assert total([COMPLETE, COMPLETE]) == {
        "input": 2 * COMPLETE["input"],
        "output": 2 * COMPLETE["output"],
        "cache_read": 2 * COMPLETE["cache_read"],
        "cache_write": 2 * COMPLETE["cache_write"],
        "reasoning": 2 * COMPLETE["reasoning"],
        "cost": pytest.approx(2 * COMPLETE["cost"]),
    }


def test_total_omits_a_field_that_any_source_omitted() -> None:
    assert total([COMPLETE, {"input": 1}]) == {"input": COMPLETE["input"] + 1}


def test_total_of_no_sources_is_empty() -> None:
    assert total([]) == {}


def test_total_rejects_an_unusable_value() -> None:
    with pytest.raises(UsageError):
        total([{"input": -1}])


def test_format_table_reports_turn_count_and_mean_context_per_turn(tmp_path: Path) -> None:
    """Test the table reports turns and mean context per turn (R12, R14)."""

    project = make_project(tmp_path)
    append(
        project,
        {
            "step": "S02",
            "role": "builder",
            "usage": {"input": 100, "output": 10, "cache_read": 700, "cache_write": 200},
        },
    )
    append(
        project,
        {
            "step": "S02",
            "role": "builder",
            "usage": {"input": 200, "output": 20, "cache_read": 900, "cache_write": 0},
        },
    )
    header = format_table(steps(project)).splitlines()[0].split()
    row = format_table(steps(project)).splitlines()[1].split()
    assert header[-2:] == ["turns", "mean_ctx"]
    assert row[-2:] == ["2", "1050"]


def test_the_mean_context_is_not_estimated_when_a_class_is_unreported(tmp_path: Path) -> None:
    """Test an unreported context class never produces an estimated mean (R12)."""

    project = make_project(tmp_path)
    append(project, {"step": "S02", "role": "builder", "usage": {"input": 100}})
    append(project, {"step": "S02", "role": "builder", "usage": {"cache_read": 900}})
    row = format_table(steps(project)).splitlines()[1].split()
    assert row[-2:] == ["2", "n/a"]


def test_the_mean_context_never_counts_split_classes_twice(tmp_path: Path) -> None:
    """Test one turn's input and cache read stay separate inputs to the mean (R12)."""

    project = make_project(tmp_path)
    append(
        project,
        {"step": "S02", "role": "builder", "usage": {"input": 50, "cache_read": 450}},
    )
    append(
        project,
        {"step": "S02", "role": "builder", "usage": {"input": 50, "cache_read": 450}},
    )
    assert format_table(steps(project)).splitlines()[1].split()[-2:] == ["2", "500"]


def test_context_summary_reports_the_mean_context_per_turn(tmp_path: Path) -> None:
    """Test the regression line reports a titled context budget (R12, R14)."""

    project = make_project(tmp_path)
    append(project, {"step": "S01", "role": "builder", "usage": COMPLETE})
    append(project, {"step": "S02", "role": "builder", "usage": COMPLETE})
    summary = context_summary(steps(project))
    lines = summary.splitlines()
    assert lines[0].startswith("context budget")
    assert "offline" in lines[0]
    assert lines[1].split() == ["step", "turns", "mean_ctx"]
    assert lines[2].split()[:2] == ["S01", "1"]
    assert lines[3].split()[:2] == ["S02", "1"]
    assert lines[2].split()[2] == "112918"  # 12480 + 96320 + 4118


def test_context_summary_reports_no_usage_without_a_ledger() -> None:
    summary = context_summary([])
    assert summary.splitlines()[0].startswith("context budget")
    assert summary.splitlines()[-1] == "no usage recorded."


def test_the_step_total_row_aggregates_the_context_budget_weighted_by_turns(
    tmp_path: Path,
) -> None:
    """Test the step total row reports a weighted mean down to n/a (R12)."""

    project = make_project(tmp_path)
    for _ in range(2):
        append(project, {"step": "S02", "role": "builder", "usage": {"input": 100}})
    append(project, {"step": "S02", "role": "reviewer", "usage": {"output": 5}})
    total_row = format_table(steps(project)).splitlines()[-1].split()
    # 2 builder turns reported context (mean 100), the reviewer reported none.
    assert total_row[0:2] == ["S02", "total"]
    assert total_row[-2:] == ["3", "n/a"]


def test_a_step_total_mean_context_is_weighted_across_roles(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    append(project, {"step": "S02", "role": "builder", "usage": {"input": 100}})
    append(project, {"step": "S02", "role": "builder", "usage": {"input": 300}})
    for _ in range(2):
        append(project, {"step": "S02", "role": "reviewer", "usage": {"input": 0}})
    total_row = format_table(steps(project)).splitlines()[-1].split()
    assert total_row[-2:] == ["4", "100"]
