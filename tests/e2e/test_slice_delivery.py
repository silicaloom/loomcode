"""End-to-end slice delivery with a fake git/gh runner (S10, R15, R20)."""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOOM = ROOT / "scripts" / "loom.py"
COMMIT = "a" * 40
BLOCKING = "- [loom/deliver.py:10] (R20) a prior blocking finding"


def make_project(root: Path, *, verdict: str = "approved") -> None:
    (root / ".loom").write_text("language: English\nci: yes\nstop-after-slice: yes\n")
    for path in ("docs/requirements.md", "docs/architecture.md", "docs/backlog.md"):
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        document.write_text("# Document\n\nStatus: Approved\n", encoding="utf-8")
    (root / "docs/backlog.md").write_text(
        "# Backlog\n\nStatus: Approved\n\n## S01: Demo slice\n\nStatus: Done\n\n"
        "Acceptance criteria:\n- Delivery works. (R20)\n\nNotes:\n- Ready.\n",
        encoding="utf-8",
    )
    review = root / ".git/loom/review-S01.md"
    review.parent.mkdir(parents=True, exist_ok=True)
    review.write_text(
        f"commit: {COMMIT}\nslice: S01\npass: 1\n\n"
        f"VERDICT: {verdict}\nBLOCKING FINDINGS:\n{BLOCKING}\nMINOR FINDINGS:\n- None.\n",
        encoding="utf-8",
    )
    (root / "Makefile").write_text("check:\n\t@echo check-ok\ne2e:\n\t@echo e2e-ok\n")


def executable(path: Path, body: str) -> None:
    path.write_text(f"#!{sys.executable}\n{body}", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


def fake_commands(root: Path) -> Path:
    directory = root / "fake-bin"
    directory.mkdir()
    executable(
        directory / "git",
        "import json, os, sys\n"
        "args = sys.argv[1:]\n"
        "with open(os.environ['LOOM_COMMAND_LOG'], 'a') as log:\n"
        "    log.write(json.dumps(['git', *args]) + '\\n')\n"
        "if args == ['branch', '--show-current']:\n"
        "    print('slice/S01')\n"
        "elif args == ['status', '--porcelain']:\n"
        "    pass\n"
        "elif args == ['rev-parse', 'HEAD']:\n"
        f"    print('{COMMIT}')\n"
        "else:\n"
        "    print('ok')\n",
    )
    executable(
        directory / "gh",
        "import json, os, sys\n"
        "args = sys.argv[1:]\n"
        "with open(os.environ['LOOM_COMMAND_LOG'], 'a') as log:\n"
        "    log.write(json.dumps(['gh', *args]) + '\\n')\n"
        "if args[:2] == ['pr', 'list']:\n"
        "    print('[]')\n"
        "elif args[:2] == ['pr', 'create']:\n"
        "    print('https://github.com/acme/repo/pull/42')\n"
        "elif args[:2] == ['pr', 'checks']:\n"
        "    if os.environ.get('LOOM_FAIL_CHECKS'):\n"
        "        print('required check failed: e2e', file=sys.stderr)\n"
        "        raise SystemExit(1)\n"
        "    print('checks passed')\n"
        "elif args[:2] == ['pr', 'merge']:\n"
        "    if os.environ.get('LOOM_CONFLICT'):\n"
        "        print('merge conflict in docs/backlog.md', file=sys.stderr)\n"
        "        raise SystemExit(1)\n"
        "    print('merged')\n",
    )
    return directory


def commands(root: Path) -> list[list[str]]:
    log = root / "commands.jsonl"
    if not log.is_file():
        return []
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]


def test_slice_delivery_end_to_end_with_fake_git_and_gh(tmp_path: Path) -> None:
    """Test delivery success and every stop path offline with fake git/gh (R15, R20)."""

    for scenario in ("success", "failed-checks", "conflict", "unapproved"):
        root = tmp_path / scenario
        root.mkdir()
        make_project(root, verdict="changes_requested" if scenario == "unapproved" else "approved")
        fake = fake_commands(root)
        env = {
            **os.environ,
            "PATH": f"{fake}{os.pathsep}{os.environ.get('PATH', '')}",
            "LOOM_COMMAND_LOG": str(root / "commands.jsonl"),
        }
        if scenario == "failed-checks":
            env["LOOM_FAIL_CHECKS"] = "1"
        if scenario == "conflict":
            env["LOOM_CONFLICT"] = "1"

        result = subprocess.run(
            [sys.executable, str(LOOM), "deliver", "S01"],
            cwd=root,
            capture_output=True,
            text=True,
            check=False,
            env=env,
        )
        recorded = commands(root)

        if scenario == "success":
            assert result.returncode == 0, result.stderr
            assert ["git", "push", "-u", "origin", "HEAD"] in recorded
            created = next(command for command in recorded if command[:3] == ["gh", "pr", "create"])
            assert BLOCKING in created[-1]
            assert ["gh", "pr", "checks", "42", "--watch", "--fail-fast"] in recorded
            assert ["gh", "pr", "merge", "42", "--squash", "--delete-branch"] in recorded
            assert ["git", "merge", "--ff-only", "origin/main"] in recorded
            assert all("--force" not in command for command in recorded)
        elif scenario == "unapproved":
            assert result.returncode == 1
            assert "not approved" in result.stderr
            assert ["git", "push", "-u", "origin", "HEAD"] not in recorded
        elif scenario == "failed-checks":
            assert result.returncode == 1
            assert "required check failed: e2e" in result.stderr
            assert not any(command[:3] == ["gh", "pr", "merge"] for command in recorded)
        else:
            assert result.returncode == 1
            assert "merge conflict" in result.stderr
            assert not any(command[:3] == ["git", "merge", "--ff-only"] for command in recorded)
            assert all("--force" not in command for command in recorded)
