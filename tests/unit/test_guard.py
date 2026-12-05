from __future__ import annotations

import io
import json
import subprocess
from pathlib import Path

from loom.runtime import CHECK_TIMEOUT, main

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"


def run_hook(monkeypatch, payload: str) -> int:
    monkeypatch.setattr("sys.stdin", io.StringIO(payload))
    return main(["hook"])


def make_project(root: Path) -> None:
    (root / ".loom").write_text(SETTINGS, encoding="utf-8")
    for path in ("docs/requirements.md", "docs/architecture.md", "docs/backlog.md"):
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text("# Document\n\nStatus: Approved\n", encoding="utf-8")


def write_backlog(root: Path, slices: str) -> None:
    (root / "docs/backlog.md").write_text(
        f"# Backlog\n\nStatus: Approved\n\n{slices}", encoding="utf-8"
    )


def turn_end_event(root: Path) -> str:
    return json.dumps({"protocol": 1, "kind": "turn_end", "cwd": str(root), "final": False})


def test_hook_blocks_a_turn_end_whose_check_times_out(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test a timed-out completion check names the timeout and blocks the turn (R9, R14, R15)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: True)

    def times_out(argv: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        timeout = kwargs.get("timeout")
        assert isinstance(timeout, int)
        raise subprocess.TimeoutExpired(cmd=argv, timeout=timeout)

    monkeypatch.setattr("loom.runtime.subprocess.run", times_out)

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "make check timed out" in body["reason"]
    assert f"{CHECK_TIMEOUT}s" in body["reason"]
    assert "S02" in body["reason"]
    assert "core exited" not in body["reason"]


def test_hook_gives_make_check_its_own_long_time_budget(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test the completion check runs with a dedicated long hook budget (R9, R14)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: True)
    budgets: list[object] = []

    def finishes(argv: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        budgets.append(kwargs.get("timeout"))
        return subprocess.CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr("loom.runtime.subprocess.run", finishes)

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "inject"
    assert "[Loom] stage: build" in body["text"]
    assert budgets == [CHECK_TIMEOUT]
    assert CHECK_TIMEOUT >= 600
