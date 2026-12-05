"""Stage prompts, prerequisite gates, and package-root rendering."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from loom.project import (
    GATED_DOCUMENTS,
    STAGE_NAMES,
    THINKING_DEFAULT,
    DocumentError,
    LoomError,
    Project,
)

STAGES_DIR = "stages"
PACKAGE_ROOT_TOKEN = "{{PACKAGE_ROOT}}"
PROMPT_LINE_BUDGET = 70

PACKAGE_ROOT = Path(__file__).resolve().parents[1]

_FRONTMATTER_RE = re.compile(r"^---\r?\n(.*?)\r?\n---\r?\n?", re.DOTALL)
_PACKAGE_REFERENCE_RE = re.compile(r"\{\{PACKAGE_ROOT\}\}/([^\s`'\"<>()]+)")

_REQUIRED_METADATA = ("stage", "description", "requires", "disable-model-invocation")
_PRIOR_STAGE = {
    "docs/requirements.md": "spec",
    "docs/architecture.md": "design",
    "docs/backlog.md": "design",
}


class StageError(LoomError):
    """A stage prompt or prerequisite is unusable."""


@dataclass(frozen=True)
class Stage:
    """One stage prompt with its frontmatter metadata and body."""

    name: str
    description: str
    requires: tuple[str, ...]
    body: str


def _prompt_path(root: Path, name: str) -> Path:
    return Path(root) / STAGES_DIR / f"{name}.md"


def _parse_prompt(root: Path, name: str) -> tuple[Stage | None, list[str]]:
    path = _prompt_path(root, name)
    label = f"{STAGES_DIR}/{name}.md"
    if not path.is_file():
        return None, [f"{label}: missing"]
    text = path.read_text(encoding="utf-8")
    match = _FRONTMATTER_RE.match(text)
    if match is None:
        return None, [f"{label}: missing frontmatter"]

    metadata: dict[str, str] = {}
    problems: list[str] = []
    for number, raw in enumerate(match.group(1).splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if ":" not in line:
            problems.append(f"{label}: frontmatter line {number}: expected 'key: value'")
            continue
        key, _, value = line.partition(":")
        key = key.strip()
        value = value.strip()
        if not key or not value:
            problems.append(f"{label}: frontmatter line {number}: empty key or value")
            continue
        metadata[key] = value

    for key in _REQUIRED_METADATA:
        if key not in metadata:
            problems.append(f"{label}: frontmatter is missing '{key}'")
    if metadata.get("stage") != name:
        problems.append(f"{label}: frontmatter stage '{metadata.get('stage')}' must be '{name}'")
    if metadata.get("disable-model-invocation") != "true":
        problems.append(f"{label}: frontmatter must set 'disable-model-invocation: true'")

    raw_requires = metadata.get("requires", "")
    requires = (
        ()
        if raw_requires.strip().lower() == "none"
        else tuple(part.strip() for part in raw_requires.split(",") if part.strip())
    )
    for gate in requires:
        if gate not in GATED_DOCUMENTS:
            problems.append(f"{label}: unknown prerequisite gate '{gate}'")

    body = text[match.end() :].rstrip("\n")
    if not body.strip():
        problems.append(f"{label}: prompt body is empty")
    if len(body.splitlines()) > PROMPT_LINE_BUDGET:
        problems.append(f"{label}: prompt exceeds the {PROMPT_LINE_BUDGET}-line budget")
    for relative in _PACKAGE_REFERENCE_RE.findall(body):
        if not (Path(root) / relative).exists():
            problems.append(f"{label}: references missing package file '{relative}'")

    if problems:
        return None, problems
    return Stage(name, metadata["description"], requires, body), []


def stage_names() -> tuple[str, ...]:
    """The five workflow stage names, in workflow order."""

    return STAGE_NAMES


def get(name: str) -> Stage:
    """Load one stage prompt, failing loudly on an unknown or unusable stage."""

    if name not in STAGE_NAMES:
        raise StageError(f"unknown stage '{name}': expected {', '.join(STAGE_NAMES)}")
    stage, problems = _parse_prompt(PACKAGE_ROOT, name)
    if problems:
        raise StageError(problems[0])
    assert stage is not None
    return stage


def prompt_problems(root: str | Path = PACKAGE_ROOT) -> list[str]:
    """Every stage prompt-contract problem under `root`, in workflow order."""

    problems: list[str] = []
    for name in STAGE_NAMES:
        _stage, found = _parse_prompt(Path(root), name)
        problems.extend(found)
    return problems


def thinking_level(project: Project, name: str) -> tuple[str, str]:
    """The stage's resolved thinking level and whether it came from `.loom` or the default."""

    configured = project.thinking()
    if name in configured:
        return configured[name], ".loom"
    return THINKING_DEFAULT, "default"


def thinking_report(project: Project, name: str) -> str:
    """One line naming the resolved thinking level and its source."""

    level, source = thinking_level(project, name)
    return f"thinking: {level} ({source})"


def render(name: str, request: str = "") -> str:
    """Render one stage prompt with the package root substituted and free text appended."""

    body = get(name).body.replace(PACKAGE_ROOT_TOKEN, PACKAGE_ROOT.as_posix())
    free_text = request.strip()
    if free_text:
        body = f"{body}\n\n## User request\n\n{free_text}"
    return body.rstrip() + "\n"


def prerequisite_problem(project: Project, name: str) -> str | None:
    """The first closed prerequisite gate, naming the gate and prior stage."""

    stage = get(name)
    for gate in stage.requires:
        try:
            status = project.status(gate)
        except DocumentError as error:
            reason = error.problem
        else:
            if status == "Approved":
                continue
            reason = f"Status is {status}"
        prior = _PRIOR_STAGE[gate]
        return (
            f"the {name} stage requires {gate}: {reason}; "
            f"run the {prior} stage and approve {gate} first"
        )
    return None
