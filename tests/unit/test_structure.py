"""Structure tests: layering, harness neutrality, and anti-weakening (R19)."""

from __future__ import annotations

import ast
import re
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOOM = ROOT / "loom"
MAKEFILE = ROOT / "Makefile"
PYPROJECT = ROOT / "pyproject.toml"
WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"

# Match standalone harness names, identifiers that begin with one
# (`PiApi`, `piAdapter`, `claudeCode`), and capitalized embedded forms
# (`loadPi`, `useClaude`) without matching innocent words such as `pipeline`.
HARNESS_NAMES = re.compile(
    r"\b(?:PI|CLAUDE|OPENCODE|CODEX)\b|"
    r"(?:Pi|Claude|OpenCode|Codex)(?=[A-Z0-9_]|\b)|"
    r"\b(?:pi|claude|opencode|codex)(?=[A-Z0-9_]|\b)"
)
ADAPTER_REFERENCE = re.compile(r"\badapters?\b", re.IGNORECASE)

# Imports that would give the core a network path. The core must stay offline
# and deterministic (R15), and adapter/model SDKs are third-party imports.
NETWORK_MODULES = {
    "asyncio",
    "ftplib",
    "http",
    "socket",
    "smtplib",
    "ssl",
    "telnetlib",
    "urllib",
    "webbrowser",
    "xmlrpc",
}

# The declared dependency direction in docs/architecture.md. A module may
# import only these siblings (stdlib and self are always allowed).
ALLOWED_INTERNAL_IMPORTS: dict[str, set[str]] = {
    "__init__": set(),
    "protocol": set(),
    "rules": {"protocol"},
    "project": set(),
    "backlog": {"project"},
    "trace": {"project", "backlog"},
    "stages": {"project"},
    "usage": {"project", "backlog"},
    "verify": {"project", "backlog", "trace"},
    "child": set(),
    "review": {"project", "backlog", "trace", "child"},
    "deliver": {"project", "backlog", "review"},
    "runtime": {
        "__init__",
        "project",
        "backlog",
        "trace",
        "stages",
        "usage",
        "protocol",
        "rules",
        "verify",
        "child",
        "review",
        "deliver",
    },
}

LINT_RULE_BASELINE = {"E", "F", "I", "UP", "B", "SIM"}
COVERAGE_FLOOR_BASELINE = 85
REQUIRED_CHECK_TARGETS = {"format", "lint", "unit", "adapter", "docs", "trace", "context", "budget"}


def _module_name(path: Path) -> str:
    parts = list(path.relative_to(LOOM).with_suffix("").parts)
    if parts and parts[-1] == "__init__" and len(parts) == 1:
        return "__init__"
    return ".".join(parts)


def loom_modules() -> list[tuple[str, Path]]:
    return [(_module_name(path), path) for path in sorted(LOOM.rglob("*.py"))]


def module_sources() -> list[tuple[str, str]]:
    return [(name, path.read_text(encoding="utf-8")) for name, path in loom_modules()]


def runtime_sources() -> list[tuple[str, str]]:
    paths = [path for _name, path in loom_modules()]
    paths += [
        ROOT / "scripts" / "loom.py",
        ROOT / "scripts" / "check-docs.py",
        ROOT / "templates" / "check-docs.py",
    ]
    return [(str(path.relative_to(ROOT)), path.read_text(encoding="utf-8")) for path in paths]


def _package_parts(module_name: str) -> list[str]:
    return module_name.split(".")[:-1]


def internal_imports(source: str, module_name: str) -> set[str]:
    """Top-level loom modules imported by a module, including relative imports."""

    imports: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        targets: list[str] = []
        if isinstance(node, ast.ImportFrom):
            if node.level:
                base = _package_parts(module_name)
                if node.level > 1:
                    base = base[: len(base) - (node.level - 1)]
                if node.module:
                    targets = [".".join(base + node.module.split("."))]
                else:
                    targets = [".".join(base + [alias.name]) for alias in node.names]
            elif node.module == "loom":
                targets = [
                    alias.name if alias.name in ALLOWED_INTERNAL_IMPORTS else "__init__"
                    for alias in node.names
                ]
            elif node.module and node.module.startswith("loom."):
                targets = [node.module.split(".", 1)[1]]
        elif isinstance(node, ast.Import):
            targets = [
                "__init__" if alias.name == "loom" else alias.name.split(".", 1)[1]
                for alias in node.names
                if alias.name == "loom" or alias.name.startswith("loom.")
            ]
        imports.update(target.split(".", 1)[0] for target in targets)
    return imports


def imported_modules(source: str) -> set[str]:
    imports: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            imports.add(node.module.split(".", 1)[0])
        elif isinstance(node, ast.Import):
            imports.update(alias.name.split(".", 1)[0] for alias in node.names)
    return imports


def external_imports(source: str) -> set[str]:
    """Top-level imports outside the standard library and the loom package."""

    stdlib = set(sys.stdlib_module_names)
    return {name for name in imported_modules(source) if name != "loom" and name not in stdlib}


def make_target_body(makefile: str, target: str) -> list[str]:
    lines = makefile.splitlines()
    body: list[str] = []
    for index, line in enumerate(lines):
        if not line.startswith(f"{target}:"):
            continue
        for following in lines[index + 1 :]:
            if following and not following.startswith(("\t", " ")):
                break
            body.append(following)
        return body
    return body


def workflow_job_body(workflow: str, job: str) -> str:
    lines = workflow.splitlines()
    for index, line in enumerate(lines):
        if line != f"  {job}:":
            continue
        body: list[str] = []
        for following in lines[index + 1 :]:
            if re.match(r"^  [A-Za-z0-9_-]+:$", following):
                break
            body.append(following)
        return "\n".join(body)
    return ""


def make_check_dependencies(makefile: str) -> set[str]:
    for line in makefile.splitlines():
        if line.startswith("check:"):
            return set(line.split(":", 1)[1].split("#", 1)[0].split())
    return set()


def test_every_loom_module_is_classified() -> None:
    """Test every loom module is classified (R19)."""
    for name, _path in loom_modules():
        assert name in ALLOWED_INTERNAL_IMPORTS, f"{name} has no declared dependency direction"


def test_loom_never_names_a_harness() -> None:
    offenders = [name for name, source in module_sources() if HARNESS_NAMES.search(source)]
    assert offenders == [], f"harness names leaked into the core: {offenders}"


def test_loom_never_references_adapters() -> None:
    offenders = [name for name, source in module_sources() if ADAPTER_REFERENCE.search(source)]
    assert offenders == [], f"the core depends on an adapter: {offenders}"


def test_loom_respects_the_declared_dependency_direction() -> None:
    """Test loom respects the declared dependency direction (R19)."""
    assert dependency_violations(module_sources()) == []


def test_dependency_guard_detects_relative_import_violations() -> None:
    assert dependency_violations([("project", "from .backlog import slices")]) == [
        "project imports backlog"
    ]
    assert dependency_violations([("project", "from . import review")]) == [
        "project imports review"
    ]
    assert dependency_violations([("rules", "from .project import Project")]) == [
        "rules imports project"
    ]
    assert dependency_violations([("project", "from loom.backlog import slices")]) == [
        "project imports backlog"
    ]


def test_dependency_guard_detects_package_level_imports() -> None:
    assert dependency_violations([("project", "import loom\n")]) == ["project imports __init__"]
    assert dependency_violations([("project", "from loom import verify\n")]) == [
        "project imports verify"
    ]
    assert dependency_violations([("runtime", "from loom import project\n")]) == []
    assert dependency_violations([("runtime", "from loom import __version__\n")]) == []


def test_harness_guard_detects_names_and_compounds() -> None:
    for source in (
        "pi",
        "PiApi",
        "piAdapter",
        "claudeCode",
        "OpenCode",
        "codexHelper",
        "loadPi",
        "useClaude",
    ):
        assert HARNESS_NAMES.search(source), source


def test_harness_guard_ignores_innocent_words() -> None:
    for source in ("pipeline", "capital", "rapid", "decode", "Pipeline", "Pip"):
        assert not HARNESS_NAMES.search(source), source


def test_external_import_guard_detects_third_party_packages() -> None:
    assert external_imports("import requests\n") == {"requests"}
    assert external_imports("from pydantic import BaseModel\n") == {"pydantic"}


def test_network_guard_detects_network_modules() -> None:
    assert imported_modules("import socket\n") & NETWORK_MODULES
    assert imported_modules("from urllib import request\n") & NETWORK_MODULES


def test_core_runtime_uses_the_standard_library_only() -> None:
    """Test core runtime uses the standard library only (R17)."""
    offenders = {
        name: sorted(external_imports(source))
        for name, source in runtime_sources()
        if external_imports(source)
    }
    assert offenders == {}, f"third-party runtime imports found: {offenders}"


def test_core_runtime_imports_no_network_modules() -> None:
    """Test core runtime imports no network modules (R15)."""
    offenders = {
        name: sorted(imported_modules(source) & NETWORK_MODULES)
        for name, source in runtime_sources()
        if imported_modules(source) & NETWORK_MODULES
    }
    assert offenders == {}, f"network-capable imports found: {offenders}"


def lint_configuration(text: str | None = None) -> tuple[set[str], dict[str, object]]:
    data = tomllib.loads(PYPROJECT.read_text(encoding="utf-8") if text is None else text)
    ruff = data["tool"]["ruff"]
    lint = ruff["lint"]
    selected = set(lint["select"])
    weakenings: dict[str, object] = {}
    for key in ("ignore", "extend-ignore", "per-file-ignores"):
        if lint.get(key):
            weakenings[f"lint.{key}"] = lint[key]
    for key in ("exclude", "extend-exclude"):
        if ruff.get(key):
            weakenings[key] = ruff[key]
    return selected, weakenings


def coverage_floor(makefile: str | None = None) -> int:
    text = MAKEFILE.read_text(encoding="utf-8") if makefile is None else makefile
    match = re.search(r"COVERAGE_FLOOR\s*[?:]?=\s*(\d+)", text)
    assert match is not None, "Makefile no longer declares COVERAGE_FLOOR"
    return int(match.group(1))


def dependency_violations(sources: list[tuple[str, str]]) -> list[str]:
    violations: list[str] = []
    for name, source in sources:
        allowed = ALLOWED_INTERNAL_IMPORTS.get(name, set())
        for imported in sorted(internal_imports(source, name) - allowed):
            violations.append(f"{name} imports {imported}")
    return violations


def test_lint_rules_are_never_lowered() -> None:
    selected, weakenings = lint_configuration()
    assert selected >= LINT_RULE_BASELINE, (
        f"lint rules removed: {sorted(LINT_RULE_BASELINE - selected)}"
    )
    assert weakenings == {}, f"lint configuration weakened: {weakenings}"


def test_lint_guard_detects_a_removed_rule() -> None:
    reduced = '[tool.ruff.lint]\nselect = ["E", "F", "I", "UP"]\n'
    selected, _weakenings = lint_configuration(reduced)
    assert LINT_RULE_BASELINE - selected


def test_lint_guard_detects_ignores_and_excludes() -> None:
    ignored = '[tool.ruff.lint]\nselect = ["E", "F", "I", "UP", "B", "SIM"]\nignore = ["E501"]\n'
    excluded = (
        '[tool.ruff]\nextend-exclude = ["loom/legacy.py"]\n'
        '[tool.ruff.lint]\nselect = ["E", "F", "I", "UP", "B", "SIM"]\n'
    )
    assert lint_configuration(ignored)[1]
    assert lint_configuration(excluded)[1]


def test_coverage_floor_is_never_lowered() -> None:
    assert coverage_floor() >= COVERAGE_FLOOR_BASELINE


def test_coverage_guard_detects_a_lowered_floor() -> None:
    assert coverage_floor("COVERAGE_FLOOR ?= 80\n") == 80
    assert coverage_floor("COVERAGE_FLOOR ?= 80\n") < COVERAGE_FLOOR_BASELINE


def test_lint_rules_are_never_lowered_for_the_real_config() -> None:
    selected, weakenings = lint_configuration()
    assert selected >= LINT_RULE_BASELINE
    assert weakenings == {}


def test_ci_runs_both_required_entry_points() -> None:
    """Test ci runs both required entry points (R6)."""
    workflow = WORKFLOW.read_text(encoding="utf-8")
    for job in ("check", "e2e"):
        assert re.search(rf"^  {job}:\n", workflow, re.MULTILINE), f"missing job {job}"
        assert re.search(rf"^    name: {job}\n", workflow, re.MULTILINE), (
            f"job {job} has no matching status-check name"
        )
    assert "run: make check" in workflow
    assert "run: make e2e" in workflow
    assert "run: make check" in workflow_job_body(workflow, "check")
    assert "run: make e2e" in workflow_job_body(workflow, "e2e")


def test_make_check_runs_every_required_surface() -> None:
    """Test make check runs every required surface (R6, R4)."""
    makefile = MAKEFILE.read_text(encoding="utf-8")
    assert make_check_dependencies(makefile) >= REQUIRED_CHECK_TARGETS, (
        "make check does not depend on every required target"
    )

    expected = {
        "format": ["format --check", "loom", "tests", "scripts", "templates/check-docs.py"],
        "lint": ["$(RUFF) check", "loom", "tests", "scripts", "templates/check-docs.py"],
        "unit": [
            "tests/unit",
            "--cov=loom",
            "--cov=templates",
            "--cov-fail-under=$(COVERAGE_FLOOR)",
        ],
        "adapter": [
            "test -f adapters/pi/index.test.ts",
            "test -f adapters/pi/core.test.ts",
            "$(NODE) --test adapters/pi/*.test.ts",
        ],
        "docs": ["scripts/check-docs.py"],
        "trace": ["scripts/loom.py", "trace"],
        "context": ["scripts/loom.py", "context", "--check"],
        "budget": ["scripts/loom.py", "budget"],
        "e2e": ["tests/e2e"],
    }
    for target, fragments in expected.items():
        body = "\n".join(make_target_body(makefile, target))
        assert body, f"Makefile target '{target}' is missing"
        for fragment in fragments:
            assert fragment in body, f"Makefile target '{target}' lost '{fragment}'"


def test_budget_target_never_fails_on_cost() -> None:
    """Test the budget target reports a regression line without failing (R12, R14)."""

    body = "\n".join(make_target_body(MAKEFILE.read_text(encoding="utf-8"), "budget"))
    assert "-@" in body, "the budget line must never fail make check on a cost metric"
