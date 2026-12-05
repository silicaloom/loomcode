"""Cross-check the recorded pi fixtures against the real hook command."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOOM = ROOT / "scripts" / "loom.py"
FIXTURES = ROOT / "tests" / "adapters" / "fixtures" / "pi"
DOCUMENTS = {
    "docs/requirements.md": "requirements",
    "docs/architecture.md": "architecture",
    "docs/backlog.md": "backlog",
}

FIXTURE_FILES = sorted(FIXTURES.glob("*.json"))


def make_project(root: Path, setup: dict[str, str]) -> None:
    (root / ".loom").write_text(
        "language: English\nci: yes\nstop-after-slice: yes\n", encoding="utf-8"
    )
    for path, key in DOCUMENTS.items():
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        document.write_text(
            f"# Document\n\nStatus: {setup[key]}\n\nPortion of the document.\n",
            encoding="utf-8",
        )
    slices = setup.get("slices")
    if slices:
        (root / "docs" / "backlog.md").write_text(
            f"# Backlog\n\nStatus: Approved\n\n{slices}", encoding="utf-8"
        )
    pin = setup.get("pin")
    if pin:
        pin_path = root / ".git" / "loom" / "active-step"
        pin_path.parent.mkdir(parents=True, exist_ok=True)
        pin_path.write_text(pin, encoding="utf-8")
    usage = setup.get("usage")
    if usage:
        ledger = root / ".git" / "loom" / "usage.jsonl"
        ledger.parent.mkdir(parents=True, exist_ok=True)
        ledger.write_text("".join(f"{json.dumps(record)}\n" for record in usage), encoding="utf-8")


def test_the_core_returns_the_recorded_decision(tmp_path: Path) -> None:
    """Test the core returns the recorded decision (R2, R13)."""
    for fixture_path in FIXTURE_FILES:
        fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
        event = fixture["protocol"]
        if event is None:
            # The adapter stays inert for native tools outside the protocol.
            assert fixture["decision"] is None, fixture_path.name
            continue

        root = tmp_path / fixture_path.stem
        root.mkdir()
        make_project(root, fixture["setup"])
        event = {**event, "cwd": str(root)}
        result = subprocess.run(
            [sys.executable, str(LOOM), "hook"],
            cwd=root,
            input=json.dumps(event),
            capture_output=True,
            text=True,
            check=False,
        )

        assert result.returncode == 0, (fixture_path.name, result.stderr)
        assert json.loads(result.stdout) == fixture["decision"], fixture_path.name
