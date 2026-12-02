"""Deterministic red-before-green and anti-weakening verification (S09, R5, R6, R14, R15)."""

from __future__ import annotations

import os
import socket
import subprocess
from pathlib import Path

from loom.project import Project
from loom.verify import (
    Verdict,
    applied_test_dependencies,
    format_verdicts,
    parse_test_ids,
    verify_slice,
)

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"

GIT_ENV = {
    "GIT_AUTHOR_NAME": "Loom",
    "GIT_AUTHOR_EMAIL": "loom@example.invalid",
    "GIT_COMMITTER_NAME": "Loom",
    "GIT_COMMITTER_EMAIL": "loom@example.invalid",
}


def git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(root), *args],
        capture_output=True,
        text=True,
        check=False,
        env={**GIT_ENV},
    )


def write_project(root: Path, backlog: str, *, test_docstrings: str = "Done (R1)") -> None:
    git(root, "init", "-q", "-b", "main")
    (root / ".loom").write_text(SETTINGS, encoding="utf-8")
    (root / "docs").mkdir(exist_ok=True)
    (root / "docs/requirements.md").write_text(
        "# Requirements\n\nStatus: Approved\n\n1. **One (R1).** It works.\n",
        encoding="utf-8",
    )
    (root / "docs/architecture.md").write_text(
        "# Architecture\n\nStatus: Approved\n", encoding="utf-8"
    )
    (root / "docs/backlog.md").write_text(backlog, encoding="utf-8")
    (root / "tests").mkdir(exist_ok=True)
    (root / "tests/test_one.py").write_text(
        f"from v_one import value\n\n\ndef test_one() -> None:\n"
        f'    """{test_docstrings}."""\n    assert value() == 1\n',
        encoding="utf-8",
    )
    (root / "Makefile").write_text("check:\n\t@true\n\ne2e:\n\t@true\n", encoding="utf-8")
    (root / "v_one.py").write_text("def value() -> int:\n    return 2\n", encoding="utf-8")


def red_backlog() -> str:
    return "## S01: One\n\nStatus: Done\n\nAcceptance criteria:\n- It works. (R1)\n"


def implement(root: Path) -> None:
    """The green implementation: `v_one` stops returning 2, so the red test now passes."""

    (root / "v_one.py").write_text("def value() -> int:\n    return 1\n", encoding="utf-8")


def commit(root: Path, message: str) -> str:
    git(root, "add", "-A")
    result = git(root, "commit", "-q", "-m", message)
    assert result.returncode == 0, result.stderr
    return git(root, "rev-parse", "HEAD").stdout.strip()


# --- pure helpers: parsing and anti-weakening --------------------------------


def test_parse_test_ids_reads_passing_and_failing_node_ids() -> None:
    """Test parse_test_ids reads one id per test, never a count line (R5)."""

    output = (
        "tests/test_one.py::test_one PASSED\n"
        "tests/test_one.py::test_hidden FAILED\n"
        "3 passed, 1 failed in 0.10s\n"
    )
    passing, failing = parse_test_ids(output)
    assert passing == ("tests/test_one.py::test_one",)
    assert failing == ("tests/test_one.py::test_hidden",)


def test_parse_test_ids_ignores_non_pytest_lines() -> None:
    """Test parse_test_ids ignores noise from other tools (R15)."""

    passing, failing = parse_test_ids("collecting...\nhello world\n")
    assert (passing, failing) == ((), ())


def test_applied_test_dependencies_warns_when_checks_change() -> None:
    """Test the anti-weakening guard flags a Makefile or pyproject change (R6)."""

    assert applied_test_dependencies([("Makefile", "fmt changed")]) == ["Makefile"]


def test_applied_test_dependencies_is_empty_for_ordinary_code() -> None:
    """Test the anti-weakening guard ignores production code changes (R6)."""

    assert applied_test_dependencies([("loom/runtime.py", "build changed")]) == []


def test_format_verdicts_prints_one_line_per_criterion_and_its_test() -> None:
    """Test the report lists every criterion with its proving test and outcome (R5)."""

    verdicts = [
        Verdict("S01", "It works. (R1)", "R1", "tests/test_one.py::test_one", red=True, green=True),
        Verdict("S01", "It also works. (R1)", "R1", None, red=False, green=False),
    ]
    text = format_verdicts(verdicts)
    assert "S01: It works. (R1)" in text
    assert "red: pass, green: pass" in text
    assert "tests/test_one.py::test_one" in text
    assert "no proving test" in text


# --- the real verification pass over a temporary git worktree ----------------


def test_verify_proves_every_criterion_failed_red_and_passes_green(tmp_path: Path) -> None:
    """Test verify proves per criterion a real red-then-green test (R5)."""

    write_project(tmp_path, red_backlog(), test_docstrings="Done (R1)")
    project = Project(tmp_path)
    red = commit(tmp_path, "red test")

    implement(tmp_path)
    green = commit(tmp_path, "green impl")
    assert green != red

    result = verify_slice(project, "S01", test_commit=red)
    assert result.ok
    assert len(result.verdicts) == 1
    proving = result.verdicts[0]
    assert proving.test == "tests/test_one.py::test_one"
    assert proving.red and proving.green


def test_verify_fails_when_a_test_passes_at_the_red_commit(tmp_path: Path) -> None:
    """Test verify fails naming a criterion whose test was never red (R5)."""

    write_project(tmp_path, red_backlog())
    (tmp_path / "tests/test_one.py").write_text(
        'def test_one() -> None:\n    """Done (R1)."""\n    assert 1 == 1\n',
        encoding="utf-8",
    )
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    (tmp_path / "notes.txt").write_text("unrelated change\n", encoding="utf-8")
    commit(tmp_path, "green, but never red")

    result = verify_slice(project, "S01", test_commit=red)
    assert not result.ok
    assert "It works. (R1)" in " ".join(result.problems)
    assert "passed at the test commit" in " ".join(result.problems)


def test_verify_run_separates_errored_from_never_collected(tmp_path: Path) -> None:
    """Test a pytest run tells an errored module from an uncollected node (R5)."""

    from loom.verify import _pytest

    (tmp_path / "tests").mkdir()
    (tmp_path / "tests/test_gone.py").write_text(
        'import missing_module\n\n\ndef test_gone() -> None:\n    """Done (R1)."""\n',
        encoding="utf-8",
    )
    (tmp_path / "tests/test_real.py").write_text(
        'def test_real() -> None:\n    """Done (R1)."""，\n    assert True\n'.replace("，", ""),
        encoding="utf-8",
    )
    run = _pytest(tmp_path, ("tests/test_gone.py::test_gone",))
    assert run.errored == ("tests/test_gone.py::test_gone",)
    assert run.errors == ()
    assert run.failing == ()

    absent = _pytest(tmp_path, ("tests/test_absent.py::test_x",))
    assert absent.errors == ("tests/test_absent.py::test_x",)
    assert absent.errored == ()


def test_a_new_module_collection_error_is_a_legitimate_red(tmp_path: Path) -> None:
    """Test a test whose own module does not build yet still proves red-first (R5)."""

    write_project(tmp_path, red_backlog(), test_docstrings="Done (R1)")
    (tmp_path / "tests/test_one.py").write_text(
        'import missing_module\n\n\ndef test_one() -> None:\n    """Done (R1)."""\n'
        "    assert missing_module.value() == 1\n",
        encoding="utf-8",
    )
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    (tmp_path / "tests/test_one.py").write_text(
        'from v_one import value\n\n\ndef test_one() -> None:\n    """Done (R1)."""\n'
        "    assert value() == 1\n",
        encoding="utf-8",
    )
    implement(tmp_path)
    commit(tmp_path, "green")

    result = verify_slice(project, "S01", test_commit=red)
    assert result.ok


def test_verify_fails_when_one_of_several_red_tests_stays_red(tmp_path: Path) -> None:
    """Test verify fails if any test that went red is still red at HEAD (R5)."""

    write_project(tmp_path, red_backlog(), test_docstrings="Done (R1)")
    (tmp_path / "tests/test_b.py").write_text(
        'from v_one import value\n\n\ndef test_b() -> None:\n    """Done (R1)."""\n'
        "    assert value() == 1\n",
        encoding="utf-8",
    )
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    implement(tmp_path)
    (tmp_path / "tests/test_b.py").write_text(
        'from v_one import value\n\n\ndef test_b() -> None:\n    """Done (R1)."""\n'
        "    assert value() == 3\n",
        encoding="utf-8",
    )
    commit(tmp_path, "leave test_b red")

    result = verify_slice(project, "S01", test_commit=red)
    assert not result.ok
    assert any("does not pass at HEAD" in problem for problem in result.problems)


def test_verify_rejects_a_test_deleted_between_red_and_head(tmp_path: Path) -> None:
    """Test verify fails if the proving test was deleted since the test commit (R6)."""

    write_project(tmp_path, red_backlog())
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    (tmp_path / "tests/test_one.py").write_text("", encoding="utf-8")
    commit(tmp_path, "remove the test")

    result = verify_slice(project, "S01", test_commit=red)
    assert not result.ok
    assert any("deleted" in problem for problem in result.problems)


def test_verify_rejects_a_lowered_coverage_floor(tmp_path: Path) -> None:
    """Test verify fails if the coverage floor was lowered since the red commit (R6)."""

    write_project(tmp_path, red_backlog())
    (tmp_path / "Makefile").write_text("COVERAGE_FLOOR ?= 85\ncheck:\n\t@true\n", encoding="utf-8")
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    (tmp_path / "Makefile").write_text("COVERAGE_FLOOR ?= 80\ncheck:\n\t@true\n", encoding="utf-8")
    commit(tmp_path, "lower the floor")

    result = verify_slice(project, "S01", test_commit=red)
    assert not result.ok
    assert any("coverage floor" in problem for problem in result.problems)


def test_verify_rejects_a_removed_lint_rule(tmp_path: Path) -> None:
    """Test verify fails if a lint rule was removed since the red commit (R6)."""

    write_project(tmp_path, red_backlog())
    (tmp_path / "pyproject.toml").write_text(
        '[tool.ruff.lint]\nselect = ["E", "F", "I", "UP", "B", "SIM"]\n', encoding="utf-8"
    )
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    (tmp_path / "pyproject.toml").write_text('[tool.ruff.lint]\nselect = ["E"]\n', encoding="utf-8")
    commit(tmp_path, "weaken lint")

    result = verify_slice(project, "S01", test_commit=red)
    assert not result.ok
    assert any("lint" in problem for problem in result.problems)


def test_verify_completes_offline_with_zero_model_calls(tmp_path: Path, monkeypatch) -> None:
    """Test verify runs with no network access and no model session spawned (R15)."""

    write_project(tmp_path, red_backlog(), test_docstrings="Done (R1)")
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    implement(tmp_path)
    commit(tmp_path, "green")
    sentinel = tmp_path / "child-ran"
    environ = {
        **os.environ,
        "LOOM_REVIEW_COMMAND": f"touch {sentinel}",
        "LOOM_EXPLORE_COMMAND": f"touch {sentinel}",
    }
    socket_attempts: list[object] = []

    def refuse_socket(*args: object, **kwargs: object) -> object:
        socket_attempts.append(args)
        raise AssertionError("verify must not open a network socket")

    monkeypatch.setattr(socket, "socket", refuse_socket)
    result = verify_slice(project, "S01", test_commit=red, environ=environ)
    assert result.ok
    assert socket_attempts == []
    assert not sentinel.exists()


def test_verify_runs_purely_before_any_model_review(tmp_path: Path) -> None:
    """Test verify never spawns a reviewer or explorer; only deterministic checks (R14)."""

    write_project(tmp_path, red_backlog(), test_docstrings="Done (R1)")
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    implement(tmp_path)
    commit(tmp_path, "green")
    sentinel = tmp_path / "child-ran"
    failing = f"touch {sentinel}"
    environ = {
        **os.environ,
        "LOOM_REVIEW_COMMAND": failing,
        "LOOM_EXPLORE_COMMAND": failing,
    }

    result = verify_slice(project, "S01", test_commit=red, environ=environ)
    assert result.ok
    assert not sentinel.exists()


def test_verify_rejects_a_skipped_proving_test(tmp_path: Path) -> None:
    """Test verify fails if a proving test was skipped since the red commit (R6)."""

    write_project(tmp_path, red_backlog())
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    (tmp_path / "tests/test_one.py").write_text(
        'import pytest\n\n\n@pytest.mark.skip(reason="later")\n'
        'def test_one() -> None:\n    """Done (R1)."""\n    assert value() == 1\n',
        encoding="utf-8",
    )
    implement(tmp_path)
    commit(tmp_path, "skip the test")

    result = verify_slice(project, "S01", test_commit=red)
    assert not result.ok
    assert any("skipped" in problem for problem in result.problems)


def test_verify_rejects_a_loosened_proving_test(tmp_path: Path) -> None:
    """Test verify fails if a proving test lost every assertion since the red commit (R6)."""

    write_project(tmp_path, red_backlog(), test_docstrings="Done (R1)")
    (tmp_path / "tests/test_one.py").write_text(
        'from v_one import value\n\n\ndef test_one() -> None:\n    """Done (R1)."""\n'
        "    assert value() == 1\n    assert value() + 1 == 2\n",
        encoding="utf-8",
    )
    project = Project(tmp_path)
    red = commit(tmp_path, "red")
    (tmp_path / "tests/test_one.py").write_text(
        'from v_one import value\n\n\ndef test_one() -> None:\n    """Done (R1)."""\n    value()\n',
        encoding="utf-8",
    )
    implement(tmp_path)
    commit(tmp_path, "loosen the test")

    result = verify_slice(project, "S01", test_commit=red)
    assert not result.ok
    assert any("loosened" in problem for problem in result.problems)
