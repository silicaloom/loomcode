"""Context policy parsing and resolution for compaction (S16, R12, R14, R16)."""

from __future__ import annotations

from pathlib import Path

import pytest

from loom.project import LoomError, Project
from loom.usage import (
    DEFAULT_TRIGGER_FRACTION,
    FREE_CONTEXT_FLOOR,
    MIN_WINDOW,
    context_problems,
    format_context,
    resolve_context,
)

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"
CONTEXT = "context:\n  compaction-trigger: {trigger}\n  keep-recent: {keep}\n"


def make_project(root: Path, *, context: str | None = None) -> Project:
    settings = SETTINGS + (context or "")
    (root / ".loom").write_text(settings, encoding="utf-8")
    return Project(root)


def test_context_settings_accept_a_window_fraction_and_an_absolute_count(
    tmp_path: Path,
) -> None:
    """Test .loom accepts a window fraction and an absolute token count (R14, R16)."""
    context = CONTEXT.format(trigger="0.15", keep="30000")
    assert make_project(tmp_path, context=context).context() == {
        "compaction-trigger": "0.15",
        "keep-recent": "30000",
    }


def test_context_settings_are_empty_when_the_section_is_absent(tmp_path: Path) -> None:
    """Test absent context settings fall back to the defaults (R14)."""
    assert make_project(tmp_path).context() == {}


def test_an_absolute_context_value_wins_over_a_fraction(tmp_path: Path) -> None:
    """Test the absolute form wins when both forms are given (R14)."""
    context = "context:\n  compaction-trigger: 0.15\n  compaction-trigger: 150000\n"
    assert make_project(tmp_path, context=context).context() == {
        "compaction-trigger": "150000",
    }


@pytest.mark.parametrize(
    ("context", "message"),
    [
        (
            "context:\n  retain: 20000\n",
            ".loom: line 3: unknown setting 'context.retain'",
        ),
        (
            "context:\n  compaction-trigger: 0.0\n",
            ".loom: line 3: invalid value for 'context.compaction-trigger': "
            "expected a fraction between 0 and 1 or a positive token count",
        ),
        (
            "context:\n  keep-recent: 1.5\n",
            ".loom: line 3: invalid value for 'context.keep-recent': "
            "expected a fraction between 0 and 1 or a positive token count",
        ),
        (
            "context:\n  keep-recent: -100\n",
            ".loom: line 3: invalid value for 'context.keep-recent': "
            "expected a fraction between 0 and 1 or a positive token count",
        ),
        (
            "context:\n  compaction-trigger: plenty\n",
            ".loom: line 3: invalid value for 'context.compaction-trigger': "
            "expected a fraction between 0 and 1 or a positive token count",
        ),
        (
            "context:\n  keep-recent: 20000\n  keep-recent: 30000\n",
            ".loom: line 4: duplicate setting 'context.keep-recent'",
        ),
    ],
)
def test_context_settings_reject_bad_values_naming_the_path_and_line(
    tmp_path: Path, context: str, message: str
) -> None:
    """Test invalid context settings fail with a path-naming error (R14, R16)."""
    project = make_project(tmp_path, context=context)
    with pytest.raises(LoomError) as raised:
        project.context()
    assert str(raised.value) == message


@pytest.mark.parametrize(
    ("window", "trigger", "keep_recent", "source"),
    [
        (128_000, 60_000, 20_000, "clamp"),
        (200_000, 60_000, 20_000, "clamp"),
        (400_000, 60_000, 20_000, "default"),
        (1_000_000, 150_000, 30_000, "default"),
    ],
)
def test_resolved_trigger_follows_the_documented_curve(
    tmp_path: Path,
    window: int,
    trigger: int,
    keep_recent: int,
    source: str,
) -> None:
    """Test the resolution curve at 128K, 200K, 400K, and 1M (R12, R14)."""
    policy = resolve_context(make_project(tmp_path), window)
    assert policy.trigger == trigger
    assert policy.keep_recent == keep_recent
    assert policy.trigger_source == source


def test_the_resolved_trigger_never_drops_below_the_floor_or_above_the_cap(
    tmp_path: Path,
) -> None:
    """Test the floor and cap keep the trigger in its documented range (R14)."""
    project = make_project(tmp_path)
    for window in (128_000, 200_000, 400_000, 800_000, 1_000_000, 2_000_000):
        policy = resolve_context(project, window)
        assert 60_000 <= policy.trigger <= 150_000, window


def test_a_human_absolute_override_is_reported_not_clamped_away(tmp_path: Path) -> None:
    """Test a human override is reported instead of silently clamped (R12, R14)."""
    context = "context:\n  compaction-trigger: 200000\n  keep-recent: 30000\n"
    policy = resolve_context(make_project(tmp_path, context=context), 1_000_000)
    assert policy.trigger == 200_000
    assert policy.keep_recent == 30_000
    assert policy.trigger_source == ".loom"
    assert policy.keep_source == ".loom"
    report = format_context(policy)
    assert "compaction-trigger: 200000 tokens (.loom: absolute token count)" in report
    assert "keep-recent: 30000 tokens (.loom: absolute token count)" in report


def test_a_human_fraction_override_is_resolved_against_the_window(tmp_path: Path) -> None:
    """Test an explicit fraction resolves against the selected window (R12, R14)."""
    context = "context:\n  compaction-trigger: 0.1\n  keep-recent: 0.02\n"
    policy = resolve_context(make_project(tmp_path, context=context), 200_000)
    assert policy.trigger == 20_000
    assert policy.keep_recent == 4_000
    assert policy.trigger_source == ".loom"
    assert policy.keep_source == ".loom"


def test_context_report_names_each_source_and_the_free_context(tmp_path: Path) -> None:
    """Test the report names the source of each value and the free context (R12, R14)."""
    report = format_context(resolve_context(make_project(tmp_path), 128_000))
    assert "window: 128000 tokens" in report
    assert "compaction-trigger: 60000 tokens (clamp:" in report
    assert "keep-recent: 20000 tokens (default:" in report
    assert "free context above trigger: 68000 tokens" in report

    default_report = format_context(resolve_context(make_project(tmp_path), 1_000_000))
    assert "compaction-trigger: 150000 tokens (default:" in default_report
    assert "keep-recent: 30000 tokens (default: at the trigger cap)" in default_report


def test_the_documented_default_context_policy_stays_above_the_floor(
    tmp_path: Path,
) -> None:
    """Test the default policy leaves the documented free-context floor (R14, R19)."""
    assert context_problems(make_project(tmp_path)) == []
    policy = resolve_context(make_project(tmp_path), MIN_WINDOW)
    assert policy.free == MIN_WINDOW - 60_000
    assert policy.free >= FREE_CONTEXT_FLOOR
    assert DEFAULT_TRIGGER_FRACTION == 0.15


def test_context_check_names_the_loom_key_that_starves_a_small_window(
    tmp_path: Path,
) -> None:
    """Test the free-context floor failure names the offending key (R14, R19)."""
    context = "context:\n  compaction-trigger: 0.9\n"
    problems = context_problems(make_project(tmp_path, context=context))
    assert len(problems) == 1
    assert problems[0].startswith(".loom: context.compaction-trigger:")
    assert str(FREE_CONTEXT_FLOOR) in problems[0]
    assert str(MIN_WINDOW) in problems[0]


def test_resolving_a_context_policy_requires_a_positive_window(tmp_path: Path) -> None:
    """Test a window that cannot describe a model is rejected (R14)."""
    for window in (0, -1):
        with pytest.raises(LoomError):
            resolve_context(make_project(tmp_path), window)
