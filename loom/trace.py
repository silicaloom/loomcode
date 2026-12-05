"""Requirement-to-test traceability across requirements, backlog, and tests."""

from __future__ import annotations

import ast
import re
from dataclasses import dataclass

from loom.backlog import archived_slices, slices
from loom.project import LoomError, Project

REQUIREMENTS_PATH = "docs/requirements.md"
TESTS_PATH = "tests"
PROVED_STATUSES = ("Done", "In progress")

_NUMBERED_RE = re.compile(r"^(?P<number>\d+)\.\s+\*\*(?P<body>.*?)\*\*")
_REQUIREMENT_MARKER_RE = re.compile(r"\((R\d+)\)")
_REQUIREMENT_ID_RE = re.compile(r"R(\d+)")
_MARKER_GROUP_RE = re.compile(r"\([^()\n]*R\d+[^()\n]*\)")


class TraceError(LoomError):
    """The documents cannot be read for traceability."""


@dataclass(frozen=True)
class Requirement:
    """One numbered `R<n>` requirement."""

    id: str
    title: str
    slices: tuple[str, ...]
    tests: tuple[str, ...]


@dataclass(frozen=True)
class Criterion:
    """One acceptance criterion and the tests carrying its requirement markers."""

    slice_id: str
    status: str
    text: str
    requirements: tuple[str, ...]
    tests: tuple[str, ...]


@dataclass(frozen=True)
class Test:
    """One test function carrying `(R<n>)` markers in its docstring."""

    id: str
    requirements: tuple[str, ...]


@dataclass(frozen=True)
class Trace:
    """The requirement-to-tests map and every consistency problem found."""

    requirements: tuple[Requirement, ...]
    criteria: tuple[Criterion, ...]
    tests: tuple[Test, ...]
    issues: tuple[str, ...]


def _markers(text: str) -> tuple[str, ...]:
    found: list[str] = []
    for group in _MARKER_GROUP_RE.findall(text):
        for value in _REQUIREMENT_ID_RE.findall(group):
            marker = f"R{value}"
            if marker not in found:
                found.append(marker)
    return tuple(found)


def _requirements(project: Project) -> tuple[list[tuple[str, str]], list[str]]:
    document = project.file(REQUIREMENTS_PATH)
    if not document.is_file():
        raise TraceError(f"{REQUIREMENTS_PATH}: missing")
    requirements: list[tuple[str, str]] = []
    problems: list[str] = []
    seen: set[str] = set()
    for raw in document.read_text(encoding="utf-8").splitlines():
        numbered = _NUMBERED_RE.match(raw)
        if not numbered:
            continue
        body = numbered.group("body").strip()
        marker = _REQUIREMENT_MARKER_RE.search(body)
        if marker is None:
            problems.append(
                f"{REQUIREMENTS_PATH}: requirement {numbered.group('number')} has no (R<n>) marker"
            )
            continue
        requirement_id = marker.group(1)
        title = body[: marker.start()].strip()
        if requirement_id in seen:
            problems.append(f"{REQUIREMENTS_PATH}: duplicate requirement '{requirement_id}'")
            continue
        seen.add(requirement_id)
        requirements.append((requirement_id, title))
    requirements.sort(key=lambda item: int(item[0][1:]))
    return requirements, problems


def _tests(project: Project, known: set[str]) -> tuple[list[Test], list[str]]:
    directory = project.file(TESTS_PATH)
    if not directory.is_dir():
        return [], []
    tests: list[Test] = []
    problems: list[str] = []
    for path in sorted(directory.rglob("*.py")):
        relative = path.relative_to(project.root).as_posix()
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=relative)
        except (OSError, SyntaxError, UnicodeDecodeError) as error:
            problems.append(f"{relative}: cannot read tests: {error}")
            continue
        module_docstring = ast.get_docstring(tree) or ""
        for unknown in _references(module_docstring, known):
            problems.append(
                f"{relative}: module docstring references unknown requirement '{unknown}'"
            )
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            if not node.name.startswith("test_"):
                continue
            docstring = ast.get_docstring(node) or ""
            for unknown in _references(docstring, known):
                problems.append(
                    f"{relative}: {node.name} references unknown requirement '{unknown}'"
                )
            markers = _markers(docstring)
            if markers:
                tests.append(Test(f"{relative}::{node.name}", markers))
    return tests, problems


def _references(text: str, known: set[str]) -> tuple[str, ...]:
    return tuple(
        f"R{value}" for value in _REQUIREMENT_ID_RE.findall(text) if f"R{value}" not in known
    )


def _criterion_tests(markers: tuple[str, ...], tests: list[Test]) -> tuple[str, ...]:
    found: list[str] = []
    for test in tests:
        if any(marker in test.requirements for marker in markers):
            found.append(test.id)
    return tuple(found)


def _issues_for_criteria(
    items: list[tuple[str, str, str, tuple[str, ...]]],
    tests: list[Test],
    known: set[str],
) -> tuple[list[Criterion], list[str]]:
    criteria: list[Criterion] = []
    problems: list[str] = []
    proved_requirements = {requirement for test in tests for requirement in test.requirements}
    for slice_id, status, source, texts in items:
        for text in texts:
            markers = _markers(text)
            if not markers:
                problems.append(
                    f"{source}: {slice_id}: acceptance criterion has no (R<n>) marker: '{text}'"
                )
                criteria.append(Criterion(slice_id, status, text, (), ()))
                continue
            for marker in markers:
                if marker not in known:
                    problems.append(
                        f"{source}: {slice_id}: acceptance criterion references "
                        f"unknown requirement '{marker}': '{text}'"
                    )
            proving = _criterion_tests(markers, tests)
            if status in PROVED_STATUSES:
                for marker in markers:
                    if marker in known and marker not in proved_requirements:
                        problems.append(
                            f"{source}: {slice_id}: acceptance criterion has no "
                            f"proving test for {marker}: '{text}'"
                        )
            criteria.append(Criterion(slice_id, status, text, markers, proving))
    return criteria, problems


def build(project: Project) -> Trace:
    """Read requirements, current and archived backlog criteria, and test markers."""

    requirement_items, requirement_problems = _requirements(project)
    known = {requirement_id for requirement_id, _title in requirement_items}
    tests, test_problems = _tests(project, known)
    backlog_slices = [*archived_slices(project), *slices(project)]
    criteria, criterion_problems = _issues_for_criteria(
        [(item.id, item.status, item.source, item.criteria) for item in backlog_slices],
        tests,
        known,
    )

    slices_for = {requirement_id: [] for requirement_id, _title in requirement_items}
    for criterion in criteria:
        for requirement_id in criterion.requirements:
            if requirement_id in slices_for:
                slices_for[requirement_id].append(criterion.slice_id)

    requirements: list[Requirement] = []
    problems: list[str] = [*requirement_problems, *test_problems]
    for requirement_id, title in requirement_items:
        served = tuple(sorted(set(slices_for[requirement_id])))
        if not served:
            problems.append(f"{requirement_id}: no backlog slice serves it")
        proved = tuple(test.id for test in tests if requirement_id in test.requirements)
        requirements.append(Requirement(requirement_id, title, served, proved))

    problems.extend(criterion_problems)
    return Trace(tuple(requirements), tuple(criteria), tuple(tests), tuple(problems))


def problems(trace: Trace) -> list[str]:
    """Every traceability problem found when the trace was built."""

    return list(trace.issues)


def report(trace: Trace) -> str:
    """The requirement-to-tests report the release report and human read."""

    lines = ["Requirement-to-tests report"]
    for requirement in trace.requirements:
        lines.append("")
        lines.append(f"{requirement.id}: {requirement.title}")
        lines.append(f"  slices: {', '.join(requirement.slices) if requirement.slices else 'none'}")
        if requirement.tests:
            lines.append("  tests:")
            lines.extend(f"    {test_id}" for test_id in requirement.tests)
        else:
            lines.append("  tests: none yet")
    return "\n".join(lines)
