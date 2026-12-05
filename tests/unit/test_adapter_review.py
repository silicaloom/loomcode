"""The pi adapter runs the independent reviewer read-only (S10, R16)."""

from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_pi_review_command_runs_the_read_only_reviewer_and_ignores_child_tools() -> None:
    """Test the pi review command uses a fresh read-only reviewer (R16)."""

    result = subprocess.run(
        [
            "node",
            "--test",
            "--test-name-pattern=the review command runs the read-only reviewer",
            "adapters/pi/index.test.ts",
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, f"{result.stdout}\n{result.stderr}"
