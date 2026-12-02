"""Repository self-hosting and legacy-name guards (S03, R13)."""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PI_SETTINGS = ROOT / ".pi" / "settings.json"

# Legacy third-party workflow product names. Assemble them from fragments so
# this guard never matches its own source: the repository must contain none.
_LEGACY_NAMES = (
    "".join(("b", "m", "a", "d")),
    "spec" + "-" + "kit",
    "spec" + " " + "kit",
    "ki" + "ro",
    "agent" + "-" + "os",
    "super" + "claude",
    "claude" + "-" + "flow",
    "claude" + " " + "flow",
    "cc" + "pm",
)
LEGACY_NAME_RE = re.compile(
    r"\b(?:" + "|".join(re.escape(name) for name in _LEGACY_NAMES) + r")\b",
    re.IGNORECASE,
)


def tracked_files(root: Path) -> list[str]:
    listing = subprocess.run(
        ["git", "-C", str(root), "ls-files", "-z"],
        capture_output=True,
        check=True,
        text=True,
        encoding="utf-8",
    )
    return [name for name in listing.stdout.split("\0") if name]


def legacy_name_violations(root: Path) -> list[str]:
    """Every tracked line naming a legacy third-party workflow product."""

    violations: list[str] = []
    for name in tracked_files(root):
        path = root / name
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for number, line in enumerate(text.splitlines(), 1):
            if LEGACY_NAME_RE.search(line):
                violations.append(f"{name}:{number}: {line.strip()}")
    return violations


def test_pi_settings_load_the_working_tree_package() -> None:
    """Test pi settings load the working tree package (R13)."""
    settings = json.loads(PI_SETTINGS.read_text(encoding="utf-8"))
    assert settings["packages"] == ["../adapters/pi"]
    package = (PI_SETTINGS.parent / settings["packages"][0]).resolve()
    assert package == (ROOT / "adapters" / "pi").resolve()

    manifest = json.loads((package / "package.json").read_text(encoding="utf-8"))
    assert manifest["pi"]["extensions"] == ["./index.ts"]
    assert "pi-package" in manifest["keywords"]


def test_readme_documents_working_tree_self_hosting() -> None:
    """Test readme documents working tree self hosting (R13)."""
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert ".pi/settings.json" in readme
    assert "../adapters/pi" in readme


def test_no_tracked_file_names_a_legacy_third_party_workflow_product() -> None:
    """Test no tracked file names a legacy third party workflow product (R13)."""
    assert legacy_name_violations(ROOT) == []


def test_pi_settings_enable_structured_discovery_tools() -> None:
    """Test the declared tool surface adds the structured discovery tools (R16)."""

    settings = json.loads(PI_SETTINGS.read_text(encoding="utf-8"))
    tools = settings["defaultTools"]
    assert tools[:2] == ["+grep", "+find"], "grep and find must join the default surface"
    assert all(entry.startswith(("+", "-")) for entry in tools), (
        "additions must not replace the default read/bash/edit/write surface"
    )


def test_legacy_name_guard_detects_a_planted_name(tmp_path: Path) -> None:
    name = _LEGACY_NAMES[0]
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    (tmp_path / "LEGACY.md").write_text(f"# {name}\n", encoding="utf-8")
    subprocess.run(["git", "-C", str(tmp_path), "add", "LEGACY.md"], check=True)

    assert legacy_name_violations(tmp_path) == [f"LEGACY.md:1: # {name}"]
