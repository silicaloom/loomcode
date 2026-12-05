"""Stage-aware thinking settings and resolution (S17, R12, R14, R16)."""

from __future__ import annotations

from pathlib import Path

import pytest

from loom.project import LoomError, Project

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"


def make_project(root: Path, *, thinking: str | None = None) -> Project:
    settings = SETTINGS + (thinking or "")
    (root / ".loom").write_text(settings, encoding="utf-8")
    return Project(root)


def test_thinking_settings_map_stages_to_an_ordered_level_set(tmp_path: Path) -> None:
    """Test .loom accepts a stage-to-level thinking map (R14, R16)."""
    from loom.project import THINKING_DEFAULT, THINKING_LEVELS

    assert THINKING_LEVELS == ("off", "minimal", "low", "medium", "high")
    assert THINKING_DEFAULT == "medium"
    thinking = "thinking:\n  spec: high\n  build: off\n"
    assert make_project(tmp_path, thinking=thinking).thinking() == {
        "spec": "high",
        "build": "off",
    }


def test_thinking_settings_are_empty_when_the_section_is_absent(tmp_path: Path) -> None:
    """Test absent thinking settings fall back to the documented default (R14)."""
    assert make_project(tmp_path).thinking() == {}


def test_thinking_settings_reject_bad_entries_naming_the_path_and_line(
    tmp_path: Path,
) -> None:
    """Test unknown stages and levels fail with a path-naming error (R14, R16)."""
    cases = (
        (
            "thinking:\n  sprint: high\n",
            ".loom: line 5: unknown setting 'thinking.sprint'",
        ),
        (
            "thinking:\n  build: max\n",
            ".loom: line 5: invalid value for 'thinking.build': "
            "expected one of off, minimal, low, medium, high",
        ),
        (
            "thinking:\n  build: \n",
            ".loom: line 5: empty value for 'thinking.build'",
        ),
        (
            "thinking:\n  build: high\n  build: low\n",
            ".loom: line 6: duplicate setting 'thinking.build'",
        ),
        (
            "thinking: high\n",
            ".loom: line 4: 'thinking' must start a section",
        ),
        (
            "  spec: high\n",
            ".loom: line 4: unexpected indented setting 'spec'",
        ),
    )
    for thinking, message in cases:
        project = make_project(tmp_path, thinking=thinking)
        with pytest.raises(LoomError) as raised:
            project.thinking()
        assert str(raised.value) == message


def test_thinking_level_names_its_source_and_the_default_fallback(tmp_path: Path) -> None:
    """Test the resolved level names .loom or the default fallback (R12, R14)."""
    from loom.project import THINKING_DEFAULT
    from loom.stages import thinking_level, thinking_report

    project = make_project(tmp_path, thinking="thinking:\n  spec: high\n")
    assert thinking_level(project, "spec") == ("high", ".loom")
    assert thinking_level(project, "build") == (THINKING_DEFAULT, "default")
    assert thinking_report(project, "spec") == "thinking: high (.loom)"
    assert thinking_report(project, "build") == "thinking: medium (default)"
