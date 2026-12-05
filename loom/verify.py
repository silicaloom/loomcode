"""Deterministic red-before-green verification of one slice (R5, R6, R14, R15).

`verify_slice` replays a slice in a temporary git worktree: the proving tests
must fail at the slice's red test commit, pass at `HEAD`, and be neither
deleted, skipped, nor loosened in between. It runs no model and touches no
network; every check is a local subprocess.
"""

from __future__ import annotations

import ast
import re
import subprocess
import tempfile
import tomllib
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path

from loom.backlog import slices
from loom.project import LoomError, Project
from loom.trace import build as build_trace

MARKER = ".git/loom/verify"
MAKEFILE = "Makefile"
PYPROJECT = "pyproject.toml"
COVERAGE_FLOOR_RE = re.compile(r"COVERAGE_FLOOR\s*[?:]?=\s*(\d+)")
RESULT_RE = re.compile(r"(?P<id>[^\s:]+(?:::[^\s:]+)+) (?P<outcome>PASSED|FAILED|ERROR)")
COMMIT_TIMEOUT = 600

# Files whose change between the red commit and HEAD could weaken the checks
# that prove the slice, so they are re-audited even when no test file moved.
DEPENDENCY_FILES = (MAKEFILE, PYPROJECT)


class VerifyError(LoomError):
    """Verification cannot run: a missing commit, slice, or git failure."""


@dataclass(frozen=True)
class TestRun:
    """The passing, failing, and erroring test node ids of one pytest run."""

    passing: tuple[str, ...] = ()
    failing: tuple[str, ...] = ()
    errors: tuple[str, ...] = ()
    errored: tuple[str, ...] = ()


@dataclass(frozen=True)
class Verdict:
    """One acceptance criterion and whether its proving test was red then green."""

    slice_id: str
    criterion: str
    requirement: str
    test: str | None
    red: bool
    green: bool


@dataclass(frozen=True)
class Result:
    """The slice verdicts and every problem found along the way."""

    slice_id: str
    verdicts: tuple[Verdict, ...]
    problems: tuple[str, ...]

    @property
    def ok(self) -> bool:
        return not self.problems and all(item.red and item.green for item in self.verdicts)

    @property
    def exit_code(self) -> int:
        return 0 if self.ok else 1


ERROR_FILE_RE = re.compile(r"^ERROR ([^\s:]+)\b", re.MULTILINE)


def parse_collection_errors(output: str) -> tuple[str, ...]:
    """The test files pytest reported as collection errors, from its short summary."""

    return tuple(sorted({match.strip() for match in ERROR_FILE_RE.findall(output)}))


def parse_test_ids(output: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """The passing and failing pytest node ids from a verbose run, ignoring counts."""

    passing: list[str] = []
    failing: list[str] = []
    for line in output.splitlines():
        match = RESULT_RE.match(line.strip())
        if match is None:
            continue
        node_id = _relative_node_id(match.group("id"))
        if match.group("outcome") == "PASSED":
            passing.append(node_id)
        else:
            failing.append(node_id)
    return tuple(passing), tuple(failing)


def _relative_node_id(node_id: str) -> str:
    """Drop pytest's absolute rootdir prefix so node ids match the repository paths."""

    if not node_id.startswith("/"):
        return node_id
    parts = node_id.split("/")
    for index, part in enumerate(parts):
        if part == "tests":
            return "/".join(parts[index:])
    return "/".join(parts[-2:])


def applied_test_dependencies(changes: Iterable[tuple[str, str]]) -> list[str]:
    """The changed files that could weaken what proves the slice."""

    return [path for path, _diff in changes if path in DEPENDENCY_FILES]


def format_verdicts(verdicts: Iterable[Verdict]) -> str:
    """The per-criterion report, one block per criterion and its proving test."""

    lines: list[str] = []
    for verdict in verdicts:
        lines.append(f"{verdict.slice_id}: {verdict.criterion}")
        if verdict.test is None:
            lines.append("  proving test: none (no proving test)")
            continue
        lines.append(f"  proving test: {verdict.test}")
        lines.append(f"  red: {_word(verdict.red)}, green: {_word(verdict.green)}")
    return "\n".join(lines)


def _word(value: bool) -> str:
    return "pass" if value else "fail"


def _git(project: Project, *args: str) -> tuple[int, str]:
    try:
        result = subprocess.run(
            ["git", *args],
            cwd=project.root,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError as error:
        return 1, str(error)
    return result.returncode, result.stdout.strip()


def _markers(text: str) -> str | None:
    found = re.findall(r"R(\d+)", text)
    return f"R{found[0]}" if found else None


def _criteria(project: Project, slice_id: str) -> list[tuple[str, str]]:
    """Every `(criterion text, requirement id)` pair from the slice's backlog section."""

    for item in slices(project):
        if item.id != slice_id:
            continue
        pairs: list[tuple[str, str]] = []
        for text in item.criteria:
            markers = re.findall(r"\((R\d+(?:[^)]*R\d+)*)\)", text)
            requirement = _markers(" ".join(markers)) or ""
            pairs.append((text, requirement))
        return pairs
    raise VerifyError(f"{slice_id}: unknown slice")


def _head(project: Project) -> str:
    code, output = _git(project, "rev-parse", "HEAD")
    if code != 0:
        raise VerifyError(f"verify needs a git repository with at least one commit: {output}")
    return output


def _test_commit(project: Project, slice_id: str, override: str | None) -> str:
    """The slice's red test commit, resolved from the marker file or an override."""

    if override:
        return override
    try:
        text = project.file(MARKER).read_text(encoding="utf-8")
    except OSError:
        raise VerifyError(
            f"verify {slice_id}: no test commit recorded at {MARKER}; "
            "record it with --test-commit <sha>"
        ) from None
    for line in text.splitlines():
        key, _, value = line.partition("=")
        if key.strip() == slice_id and value.strip():
            return value.strip()
    raise VerifyError(
        f"verify {slice_id}: {MARKER} has no test commit for {slice_id}; "
        "record it with --test-commit <sha>"
    )


def record_test_commit(project: Project, slice_id: str, commit: str) -> str:
    """Record the slice's red test commit under `.git/loom/verify` for later runs."""

    path = project.file(MARKER)
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = []
    if path.is_file():
        lines = [
            line
            for line in path.read_text(encoding="utf-8").splitlines()
            if line.partition("=")[0].strip() != slice_id
        ]
    lines.append(f"{slice_id}={commit}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return f"{MARKER} {slice_id}={commit}"


def _pytest(
    worktree: Path, node_ids: Iterable[str], environ: Mapping[str, str] | None = None
) -> TestRun:
    """Run pytest for every node id in one process and read each node's outcome.

    A node its own file could not import is recorded as *errored*: the test
    exists but its module does not build yet, which is a legitimate red state
    for a slice that adds a new module. A node that is neither reported at all
    is recorded as *error*: pytest never collected it, so it proves nothing.
    """

    nodes = list(node_ids)
    if not nodes:
        return TestRun()
    try:
        result = subprocess.run(
            ["python3", "-m", "pytest", "-p", "no:cacheprovider", "-v", *nodes],
            cwd=worktree,
            capture_output=True,
            text=True,
            check=False,
            timeout=COMMIT_TIMEOUT,
            env=dict(environ) if environ is not None else None,
        )
    except (OSError, subprocess.SubprocessError):
        return TestRun(errors=tuple(nodes))
    combined = f"{result.stdout}\n{result.stderr}"
    passed, failed = parse_test_ids(combined)
    error_files = parse_collection_errors(combined)
    errors = tuple(
        sorted(
            node
            for node in set(nodes) - set(passed) - set(failed)
            if node.split("::", 1)[0] not in error_files
        )
    )
    broken = tuple(sorted(node for node in set(nodes) - set(passed) - set(failed) if node in nodes))
    errored = tuple(sorted(node for node in broken if node.split("::", 1)[0] in error_files))
    return TestRun(passing=passed, failing=failed, errors=errors, errored=errored)


def _changes(project: Project, base: str, target: str) -> list[tuple[str, str]]:
    code, output = _git(project, "diff", "--name-status", f"{base}..{target}")
    if code != 0:
        raise VerifyError(f"verify cannot diff {base}..{target}: {output}")
    changes: list[tuple[str, str]] = []
    for line in output.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2:
            changes.append((parts[-1], parts[0]))
    return changes


def _deleted_tests(changes: Iterable[tuple[str, str]]) -> str | None:
    """The first test file deleted between the test commit and `HEAD`, or None."""

    for path, status in changes:
        if status == "D" and path.startswith("tests/"):
            return f"verify: {path} was deleted between the test commit and HEAD"
    return None


SKIP_RE = re.compile(r"\b(skip(if)?|xfail)\b")


def _test_source(project: Project, commit: str, node_id: str) -> tuple[str, str] | None:
    """The function body and decorators of one test at one commit, or None."""

    path, _, function = node_id.partition("::")
    if not function or path.count("::"):
        return None
    text = _at(project, commit, path)
    if text is None:
        return None
    try:
        tree = ast.parse(text, filename=path)
    except SyntaxError:
        return None
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == function:
            decorators = "".join(ast.unparse(item) for item in node.decorator_list)
            body = ast.unparse(node)
            return decorators, body
    return None


def _loosened(project: Project, red: str, head: str, node_id: str) -> str | None:
    """Whether a proving test was skipped or had assertions removed since the red commit."""

    before = _test_source(project, red, node_id)
    after = _test_source(project, head, node_id)
    if before is None or after is None:
        return None
    red_decorators, red_body = before
    head_decorators, head_body = after
    if not SKIP_RE.search(red_decorators) and SKIP_RE.search(head_decorators):
        return f"verify: {node_id} was skipped (skip or xfail added) since the test commit"
    if _assertions(red_body) and not _assertions(head_body):
        return f"verify: {node_id} was loosened since the test commit (no assertion left)"
    return None


def _assertions(body: str) -> set[str]:
    """The normalized assertion expressions a test kept, for a removal comparison."""

    return {
        " ".join(node.strip().split())
        for node in re.findall(r"\bassert\s+(.*)$", body, re.MULTILINE)
        if node.strip()
    }


def _coverage_floor(text: str | None) -> int | None:
    if text is None:
        return None
    value = COVERAGE_FLOOR_RE.search(text)
    return int(value.group(1)) if value else None


def _lint_rules(text: str | None) -> set[str]:
    """The selected lint rules of one `pyproject.toml`, or none when it is unreadable."""

    if text is None:
        return set()
    try:
        data = tomllib.loads(text)
    except tomllib.TOMLDecodeError:
        return set()
    return set(data.get("tool", {}).get("ruff", {}).get("lint", {}).get("select", []))


def _at(project: Project, commit: str, path: str) -> str | None:
    """The text of one file at one commit, or None when it does not exist there."""

    code, output = _git(project, "show", f"{commit}:{path}")
    return output if code == 0 else None


def _anti_weakening(project: Project, red: str, head: str) -> list[str]:
    """The problems of deleting, weakening, or lowering checks since the red commit."""

    changes = _changes(project, red, head)
    problems: list[str] = []

    deleted = _deleted_tests(changes)
    if deleted is not None:
        problems.append(deleted)

    with _Worktree(project, red) as red_tree:
        red_tests = {test.id for test in build_trace(Project(red_tree)).tests}
    head_tests = {test.id for test in build_trace(project).tests}
    for node_id in sorted(red_tests):
        if node_id not in head_tests:
            problems.append(f"verify: {node_id} was deleted between the test commit and HEAD")
            continue
        loosened = _loosened(project, red, head, node_id)
        if loosened is not None:
            problems.append(loosened)

    red_rules = _lint_rules(_at(project, red, PYPROJECT))
    current_rules = _lint_rules(_at(project, head, PYPROJECT))
    lowered_rules = red_rules - current_rules
    if lowered_rules:
        problems.append(
            f"verify: lint rule(s) removed since the test commit: {sorted(lowered_rules)}"
        )

    red_floor = _coverage_floor(_at(project, red, MAKEFILE))
    current_floor = _coverage_floor(_at(project, head, MAKEFILE))
    if red_floor is not None and current_floor is None:
        problems.append(
            f"verify: the coverage floor ({red_floor}) was removed since the test commit"
        )
    elif red_floor is not None and current_floor is not None and current_floor < red_floor:
        problems.append(f"verify: coverage floor lowered from {red_floor} to {current_floor}")
    return problems


class _Worktree:
    """A temporary detached checkout of one commit, removed on exit."""

    def __init__(self, project: Project, commit: str) -> None:
        self.project = project
        self.commit = commit
        self.directory: tempfile.TemporaryDirectory[str] | None = None
        self.path: Path | None = None

    def __enter__(self) -> Path:
        self.directory = tempfile.TemporaryDirectory(prefix="loom-verify-")
        path = Path(self.directory.name) / "worktree"
        code, output = _git(self.project, "worktree", "add", "--detach", str(path), self.commit)
        if code != 0:
            self.directory.cleanup()
            raise VerifyError(f"verify cannot check out {self.commit}: {output}")
        self.path = path
        return path

    def __exit__(self, *_exc: object) -> None:
        if self.path is not None:
            _git(self.project, "worktree", "remove", "--force", str(self.path))
        if self.directory is not None:
            self.directory.cleanup()


def _proving_tests(project: Project, changed_tests: set[str]) -> dict[str, set[str]]:
    """The proving node ids per requirement that the slice's own tests carry.

    A slice's proving test is one it introduced or changed between the red
    commit and `HEAD`, so a pre-existing test that merely shares a requirement
    marker never stands in for a criterion the slice must prove.
    """

    tests_for: dict[str, set[str]] = {}
    trace = build_trace(project)
    for test in trace.tests:
        path = test.id.split("::", 1)[0]
        if path not in changed_tests:
            continue
        for marker in test.requirements:
            tests_for.setdefault(marker, set()).add(test.id)
    return tests_for


def _changed_test_files(project: Project, red: str, head: str) -> set[str]:
    """Test files the slice introduced at its red commit or touched since."""

    base = f"{red}^"
    if _git(project, "rev-parse", "--verify", "--quiet", base)[0] != 0:
        empty = _git(project, "hash-object", "-t", "tree", "/dev/null")[1]
        base = empty if empty else red
    changes = _changes(project, base, head)
    return {path for path, status in changes if path.startswith("tests/") and status != "D"}


def verify_slice(
    project: Project,
    slice_id: str,
    *,
    test_commit: str | None = None,
    environ: Mapping[str, str] | None = None,
) -> Result:
    """Prove red-before-green per criterion and that checks were not weakened."""

    try:
        red = _test_commit(project, slice_id, test_commit)
        head = _head(project)
    except VerifyError as error:
        return Result(slice_id, (), (str(error),))

    problems: list[str] = list(_anti_weakening(project, red, head))
    criteria = _criteria(project, slice_id)
    try:
        changed = _changed_test_files(project, red, head)
    except VerifyError as error:
        return Result(slice_id, (), (str(error),))
    tests_for = _proving_tests(project, changed)
    node_ids = _all_node_ids(tests_for)

    try:
        with _Worktree(project, red) as red_tree:
            red_run = _pytest(red_tree, node_ids, environ)
        with _Worktree(project, head) as head_tree:
            green_run = _pytest(head_tree, node_ids, environ)
    except VerifyError as error:
        return Result(slice_id, (), (str(error),))

    verdicts: list[Verdict] = []
    for text, requirement in criteria:
        candidates = tests_for.get(requirement, set()) if requirement else set()
        proving = _select_proving(candidates, red_run, green_run)
        green = [node for node in proving if node in green_run.passing]
        if proving and len(green) < len(proving):
            red = [node for node in proving if node not in green_run.passing]
            verdicts.append(Verdict(slice_id, text, requirement, proving[0], True, False))
            problems.append(
                f"verify {slice_id}: {', '.join(red)} went red at the test commit but "
                f"does not pass at HEAD: '{text}'"
            )
            continue
        if not proving:
            verdicts.append(Verdict(slice_id, text, requirement, None, False, False))
            already = sorted(node for node in candidates if node in red_run.passing)
            uncollected = sorted(node for node in candidates if node in red_run.errors)
            lost = sorted(node for node in candidates if node not in green_run.passing)
            parts: list[str] = []
            if already:
                parts.append(f"{', '.join(already)} passed at the test commit")
            if uncollected:
                parts.append(
                    f"{', '.join(uncollected)} never ran at the test commit "
                    "(collection error, not a red failure)"
                )
            if lost:
                parts.append(f"{', '.join(lost)} does not pass at HEAD")
            if parts:
                problems.append(f"verify {slice_id}: " + "; ".join(parts) + f": '{text}'")
            else:
                problems.append(f"verify {slice_id}: no proving test for '{text}'")
            continue
        node_id = proving[0]
        verdicts.append(Verdict(slice_id, text, requirement, node_id, True, True))
    return Result(slice_id, tuple(verdicts), tuple(problems))


def _select_proving(candidates: set[str], red_run: TestRun, green_run: TestRun) -> list[str]:
    """The slice's own tests for a requirement that genuinely failed at the test commit.

    Only a reported failure, or a test whose own module failed to import (which
    a slice adding a new module produces), proves red-before-green. A test that
    passed, or one pytest never collected, proves nothing. When several tests
    went red, every one of them must also pass at `HEAD`.
    """

    return sorted(node for node in candidates if node in red_run.failing or node in red_run.errored)


def _all_node_ids(tests_for: dict[str, set[str]]) -> tuple[str, ...]:
    return tuple(sorted({node for nodes in tests_for.values() for node in nodes}))
