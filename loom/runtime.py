"""CLI dispatch and filesystem I/O for the loom core."""

from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any, TextIO

from loom import __version__
from loom.backlog import (
    BacklogError,
    append_note,
    archive,
    next_slice,
    notes_naming,
    set_status,
    slices,
)
from loom.child import messages_end, usage_objects
from loom.child import run as child_run
from loom.child import summary as child_summary
from loom.deliver import DeliveryError, deliver_slice
from loom.project import DEFAULTS, DocumentError, LoomError, Project
from loom.protocol import Decision, Event, ProtocolError, decode_event, encode
from loom.review import (
    build_prompt,
    diff_path,
    from_events,
    prompt_path,
    prompt_size,
    review_set,
    save_review,
    saved_review,
    stream_path,
)
from loom.rules import decide
from loom.stages import StageError, prerequisite_problem, render, stage_names, thinking_report
from loom.trace import build as build_trace
from loom.trace import problems as trace_problems
from loom.trace import report as trace_report
from loom.usage import (
    FIELD_ALIASES,
    MIN_WINDOW,
    UsageError,
    active_step,
    append,
    context_json,
    context_problems,
    context_summary,
    format_context,
    format_table,
    pin_step,
    pinned_step,
    report_once,
    resolve_context,
    steps,
    total,
)
from loom.verify import VerifyError, format_verdicts, record_test_commit, verify_slice

USAGE = """\
usage: loom.py <command> [arguments]

commands:
  config           print every .loom setting and its default
  context          print the resolved context policy for --window, or check it
  gate <document>  exit 0 only when a gated document is Approved
  status           print the current stage, gate statuses, and next slice
  stage <name>     print one stage prompt after checking its prerequisite gates
  next             print the next slice and notes from completed slices
  set-status       set a slice to Todo, In progress, or Done
  note             append a slice's Notes without reopening an approved backlog
  archive          move every Done slice into docs/backlog/vX.Y.Z.md
  trace            print the requirement-to-tests report, failing on gaps
  usage            print project-wide token totals per step and role
  usage-record     record one spawned session's usage against the active step
  review           assemble the path-only review prompt, run the reviewer, cache
                   the review by commit, and record its token usage
  deliver          push, merge, and fast-forward one reviewed slice to main
  explore          run a bounded read-only child session for one slice and print
                   only its summary, recording the child's token usage
  budget           print the per-step context budget as a regression line
  verify           prove per criterion that a test failed red and passes green
  hook             read one protocol:1 event on stdin, print one decision
  help             show this message
"""

CHECK_COMMAND = ("make", "check")
E2E_COMMAND = ("make", "e2e")
REVIEW_TIMEOUT = 900
REVIEW_COMMAND_ENV = "LOOM_REVIEW_COMMAND"
REVIEW_BASE = "main"
EXPLORE_COMMAND_ENV = "LOOM_EXPLORE_COMMAND"
EXPLORE_TIMEOUT = 300
EXPLORE_LINES = 60
EXPLORE_CHARACTERS = 2000
EXPLORE_MARKER = ".git/loom/explore-child"
EXPLORE_STREAM = ".git/loom/explore.jsonl"
CHECK_TAIL_LINES = 30
STOP_GUARD_LIMIT = 3
CHECK_TIMEOUT = 600
CHECK_TIMEOUT_CODE = 124
STOP_GUARD_PATH = ".git/loom/stop-guard"
MISSING_CONTEXT_RE = re.compile(r"MISSING_CONTEXT:\s*(\S.*)")


class _RuleView:
    """The read-only project view rules use, plus the current git branch."""

    def __init__(self, project: Project) -> None:
        self.project = project

    def approve(self) -> list[str]:
        return self.project.approve()

    def status_or_none(self, path: str) -> str | None:
        return self.project.status_or_none(path)

    def attempted_status(
        self, tool: str, tool_input: Mapping[str, Any]
    ) -> tuple[str, str | None] | None:
        return self.project.attempted_status(tool, tool_input)

    def branch_at(self, path: str | None) -> str | None:
        return _branch_at(self.project, path)


def _branch_at(project: Project, path: str | None) -> str | None:
    """The checked-out branch of the repository containing `path`, when git answers."""

    if path in (None, "", "."):
        target = project.root
    else:
        candidate = Path(path)
        target = candidate if candidate.is_absolute() else (project.root / candidate)
    try:
        result = subprocess.run(
            ["git", "-C", str(target), "branch", "--show-current"],
            cwd=project.root,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return None
    if result.returncode != 0:
        return None
    branch = result.stdout.strip()
    return branch or None


def _working_tree_changed(project: Project) -> bool:
    """Whether git reports any staged, unstaged, or untracked change."""

    try:
        result = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=project.root,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return False
    if result.returncode != 0:
        return False
    return bool(result.stdout.strip())


def _make_check(project: Project) -> tuple[int, str]:
    """Run the configured completion check and return its exit code and output."""

    return _run_target(project, CHECK_COMMAND, CHECK_TIMEOUT)


def _make_e2e(project: Project) -> tuple[int, str]:
    """Run the end-to-end suite and return its exit code and combined output."""

    return _run_target(project, E2E_COMMAND)


def _run_target(
    project: Project, command: tuple[str, ...], timeout: int | None = None
) -> tuple[int, str]:
    """Run one repository command and return its exit code and combined output."""

    try:
        result = subprocess.run(
            list(command),
            cwd=project.root,
            capture_output=True,
            text=True,
            check=False,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as error:
        return CHECK_TIMEOUT_CODE, _timed_out_output(error, command, timeout)
    except OSError as error:
        return 1, str(error)
    output = f"{result.stdout}\n{result.stderr}".strip()
    return result.returncode, output


def _timed_out_output(
    error: subprocess.TimeoutExpired, command: tuple[str, ...], timeout: int | None
) -> str:
    """What a stopped command printed, followed by the reason it was stopped."""

    def text(value: str | bytes | None) -> str:
        if isinstance(value, bytes):
            return value.decode(errors="replace")
        return value or ""

    printed = f"{text(error.stdout)}\n{text(error.stderr)}".strip()
    reason = f"{' '.join(command)} timed out after {timeout}s"
    return f"{printed}\n{reason}" if printed else reason


def _check_tail(output: str, exit_code: int) -> str:
    lines = [line for line in output.splitlines() if line.strip()]
    if not lines:
        return f"make check exited {exit_code} without output"
    return "\n".join(lines[-CHECK_TAIL_LINES:])


def _guard_failures(project: Project) -> int:
    try:
        path = project.file(STOP_GUARD_PATH)
    except LoomError:
        return 0
    if not path.is_file():
        return 0
    try:
        return max(0, int(path.read_text(encoding="utf-8").strip() or "0"))
    except (OSError, ValueError):
        return 0


def _set_guard_failures(project: Project, failures: int) -> None:
    try:
        path = project.file(STOP_GUARD_PATH)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(str(max(0, failures)), encoding="utf-8")
    except (LoomError, OSError):
        pass


def _in_progress_slice(project: Project) -> str | None:
    for item in slices(project):
        if item.status == "In progress":
            return item.id
    return None


def _completion_guard(project: Project) -> Decision | None:
    """The stop guard decision for one dirty `turn_end` during a slice build."""

    active = _in_progress_slice(project)
    if active is None or not _working_tree_changed(project):
        return None

    exit_code, output = _make_check(project)
    if exit_code == 0:
        _set_guard_failures(project, 0)
        return None

    failures = _guard_failures(project) + 1
    _set_guard_failures(project, failures)
    tail = _check_tail(output, exit_code)
    heading = (
        f"[Loom] make check timed out after {CHECK_TIMEOUT}s during {active}"
        if exit_code == CHECK_TIMEOUT_CODE
        else f"[Loom] make check failed during {active}"
    )
    if failures >= STOP_GUARD_LIMIT:
        handoff = f"{heading} {failures} times in a row; ask the human to take over.\n\n{tail}"
        return Decision("inject", text=handoff, report=handoff)
    reason = f"{heading}; fix the failing checks before ending the turn.\n\n{tail}"
    return Decision("block", reason=reason)


def _stage_block(project: Project) -> str:
    """The `[Loom]` stage status block injected into each turn."""

    gates = " | ".join(
        f"{path}: {project.status_or_none(path) or 'missing'}" for path in project.gated()
    )
    try:
        planned = next_slice(project)
    except LoomError as error:
        next_text = f"unavailable ({error})"
    else:
        next_text = f"{planned.id}: {planned.title}" if planned is not None else "none planned"
    return f"[Loom] stage: {project.stage()} | {gates} | next: {next_text}"


def _fail(message: str) -> int:
    print(message, file=sys.stderr)
    return 1


def _usage_error(message: str) -> int:
    print(f"loom: {message}", file=sys.stderr)
    return 2


def _current_project(start: str | None = None) -> Project | None:
    return Project.find(start or os.getcwd())


def _config(project: Project) -> int:
    values = project.settings()
    for name, default in DEFAULTS.items():
        print(f"{name}={values[name]} (default: {default})")
    return 0


def _context(project: Project, args: list[str]) -> int:
    window: int | None = None
    check = False
    as_json = False
    index = 0
    while index < len(args):
        argument = args[index]
        if argument == "--window":
            if index + 1 >= len(args):
                return _usage_error("context --window requires a token count")
            try:
                window = int(args[index + 1])
            except ValueError:
                return _usage_error(f"context window must be a token count: '{args[index + 1]}'")
            index += 2
        elif argument == "--check":
            check = True
            index += 1
        elif argument == "--json":
            as_json = True
            index += 1
        else:
            return _usage_error(f"unknown option '{argument}'")

    if check:
        problems = context_problems(project)
        if problems:
            return _fail(problems[0])
        print(format_context(resolve_context(project, window or MIN_WINDOW)))
        return 0
    if window is None:
        return _usage_error("context requires --window <tokens> or --check")
    policy = resolve_context(project, window)
    if as_json:
        print(json.dumps(context_json(policy), sort_keys=True))
    else:
        print(format_context(policy))
    return 0


def _gate(project: Project, path: str) -> int:
    try:
        status = project.status(path)
    except DocumentError as error:
        return _fail(f"{error.path}: {error.problem}; only Approved documents pass")
    if status != "Approved":
        return _fail(f"{path}: Status is {status}; only Approved documents pass")
    print(f"{path}: {status}")
    return 0


def _stage(project: Project, args: list[str]) -> int:
    if not args:
        return _usage_error(f"stage requires one of: {', '.join(stage_names())}")
    name = args[0]
    if name not in stage_names():
        return _usage_error(f"unknown stage '{name}': expected {', '.join(stage_names())}")
    try:
        problem = prerequisite_problem(project, name)
        if problem is not None:
            return _fail(problem)
        print(thinking_report(project, name))
        print()
        print(render(name, " ".join(args[1:])), end="")
    except StageError as error:
        return _fail(str(error))
    return 0


def _status(project: Project) -> int:
    print(f"stage: {project.stage()}")
    for path in project.gated():
        try:
            print(f"gate {path}: {project.status(path)}")
        except DocumentError as error:
            print(f"gate {error.path}: {error.problem}")
    planned = next_slice(project)
    if planned is None:
        print("next: none planned")
    else:
        print(f"next: {planned.id}: {planned.title}")
    return 0


def _next(project: Project) -> int:
    planned = next_slice(project)
    if planned is None:
        print("No slices planned.")
        return 0

    print(f"{planned.id}: {planned.title}")
    print(f"Status: {planned.status}")
    backlog = slices(project)
    before = backlog[: next(index for index, item in enumerate(backlog) if item.id == planned.id)]
    completed = [item for item in before if item.status == "Done"]
    if not completed:
        return 0

    recent = completed[-1]
    print()
    print(f"Notes from {recent.id} (most recently completed):")
    if recent.notes:
        print(recent.notes)
    earlier_ids = {item.id for item in completed[:-1]}
    for slice_id, notes in notes_naming(project, planned.id):
        if slice_id not in earlier_ids:
            continue
        print()
        print(f"Notes from {slice_id}:")
        print(notes)
    return 0


def _set_status(project: Project, args: list[str]) -> int:
    if len(args) < 2:
        return _usage_error("set-status requires a slice id and a status")
    slice_id = args[0]
    status = " ".join(args[1:])
    item = set_status(project, slice_id, status)
    if item.status == "Done":
        pin_step(project, item.id)
    print(f"{item.id}: {item.status}")
    return 0


def _note(project: Project, args: list[str]) -> int:
    """Append a slice's Notes as a core write, leaving the document status alone."""

    if len(args) < 2:
        return _usage_error("note requires a slice id and note text")
    slice_id = args[0]
    item = append_note(project, slice_id, " ".join(args[1:]))
    print(f"{item.id}: noted")
    return 0


def _usage(project: Project) -> int:
    print(format_table(steps(project)))
    return 0


def _budget(project: Project) -> int:
    """Print the per-step context budget; a regression line that never fails a build."""

    print(context_summary(steps(project)))
    return 0


def _git(project: Project, *args: str) -> tuple[int, str]:
    """Run one git query in the project root and return its exit code and stdout."""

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
    if result.returncode != 0:
        return result.returncode, f"{result.stdout}\n{result.stderr}".strip()
    return 0, result.stdout.strip()


def _head_commit(project: Project) -> str | None:
    """The commit under review, or None when the repository has no commits yet."""

    code, output = _git(project, "rev-parse", "HEAD")
    return output if code == 0 and output else None


def _review_diff(project: Project, slice_id: str) -> tuple[list[str], str]:
    """The changed paths and the saved diff of `main..HEAD`, or a failure message."""

    code, changed = _git(project, "diff", "--name-only", f"{REVIEW_BASE}..HEAD")
    if code != 0:
        return [], f"review needs a {REVIEW_BASE} branch to diff against: {changed}"
    code, diff = _git(project, "diff", f"{REVIEW_BASE}..HEAD")
    if code != 0:
        return [], diff
    path = project.file(diff_path(slice_id))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{diff}\n" if diff else "", encoding="utf-8")
    return [line for line in changed.splitlines() if line.strip()], ""


def _verify_gate(project: Project, slice_id: str) -> str | None:
    """The deterministic red-before-green gate: nothing reviews an unproven slice."""

    try:
        result = verify_slice(project, slice_id)
    except VerifyError as error:
        return f"refusing to review {slice_id}: loom verify failed\n\n{error}"
    if result.ok:
        return None
    return (
        f"refusing to review {slice_id}: loom verify failed\n\n"
        f"{_check_tail(chr(10).join(result.problems), result.exit_code)}"
    )


def _review_gate(project: Project, slice_id: str) -> str | None:
    """The deterministic pre-review gate: nothing reviews a red tree (R6, R8)."""

    for label, runner in (("make check", _make_check), ("make e2e", _make_e2e)):
        code, output = runner(project)
        if code != 0:
            return f"refusing to review {slice_id}: {label} failed\n\n{_check_tail(output, code)}"
    return _verify_gate(project, slice_id)


def _print_prompt(project: Project, slice_id: str, commit: str, command: str | None) -> str:
    """Write the path-only prompt and report its declared paths and size on stderr."""

    changed, problem = _review_diff(project, slice_id)
    if problem:
        raise LoomError(problem)
    declarations = review_set(project, slice_id, changed)
    prompt = build_prompt(project, slice_id, commit, declarations)
    characters, tokens = prompt_size(prompt)
    path = project.file(prompt_path(slice_id))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(prompt, encoding="utf-8")
    print(
        f"[review] {prompt_path(slice_id)}: {characters} characters, "
        f"~{tokens} prompt tokens, {len(declarations)} declared inputs",
        file=sys.stderr,
    )
    for declaration in declarations:
        print(f"[review]   {declaration}", file=sys.stderr)
    if command is None:
        print(
            f"[review] set {REVIEW_COMMAND_ENV} or pass --command to run the reviewer; "
            f"its usage is recorded against {slice_id}",
            file=sys.stderr,
        )
    return prompt


def _review_child(project: Project, slice_id: str, prompt: str, command: str, commit: str) -> int:
    """Spawn the reviewer through the shared child boundary and cache its result."""

    try:
        argv = shlex.split(command)
    except ValueError as error:
        return _fail(f"reviewer command is not a valid command line: {error}")
    if not argv:
        return _fail("reviewer command is empty")
    result = child_run(argv, input=prompt, cwd=str(project.root), timeout=REVIEW_TIMEOUT)
    stream = project.file(stream_path(slice_id))
    stream.parent.mkdir(parents=True, exist_ok=True)
    stream.write_text(result.stdout, encoding="utf-8")
    if result.problem:
        return _fail(f"reviewer {result.problem}")
    if result.status != 0:
        return _fail(
            f"reviewer exited {result.status}; see {stream_path(slice_id)}\n\n"
            f"{_check_tail(result.stderr.strip(), result.status)}"
        )
    try:
        text, usages = from_events(result.stdout)
        usage = total(usages)
    except UsageError as error:
        return _fail(f"reviewer usage is unusable: {error}")
    if not text:
        return _fail(f"reviewer produced no review text; see {stream_path(slice_id)}")

    if usage:
        append(project, {"step": slice_id, "role": "reviewer", "usage": usage})
        print(
            format_table(row for row in steps(project) if row["step"] == slice_id),
            file=sys.stderr,
        )
    missing = MISSING_CONTEXT_RE.search(text)
    if missing is not None:
        return _fail(
            f"reviewer stopped for missing context: {missing.group(1).strip()}\n"
            f"add the file to the declared review set and rerun; see {stream_path(slice_id)}"
        )

    print(f"[review] saved {save_review(project, slice_id, commit, text)}", file=sys.stderr)
    print(text, end="" if text.endswith("\n") else "\n")
    return 0


def _review(project: Project, args: list[str]) -> int:
    slice_id: str | None = None
    command: str | None = os.environ.get(REVIEW_COMMAND_ENV) or None
    fresh = False
    prompt_only = False
    index = 0
    while index < len(args):
        argument = args[index]
        if argument == "--command":
            if index + 1 >= len(args):
                return _usage_error("--command requires a reviewer command")
            command = args[index + 1]
            index += 2
            continue
        if argument == "--fresh":
            fresh = True
            index += 1
            continue
        if argument == "--prompt":
            prompt_only = True
            index += 1
            continue
        if argument.startswith("-"):
            return _usage_error(f"unknown option '{argument}'")
        if slice_id is not None:
            return _usage_error("review accepts exactly one slice id")
        slice_id = argument
        index += 1
    if slice_id is None:
        return _usage_error("review requires a slice id (Snn)")
    if all(item.id != slice_id for item in slices(project)):
        return _fail(f"{slice_id}: unknown slice")

    commit = _head_commit(project)
    if commit is None:
        return _fail("review needs at least one commit")
    if not fresh:
        cached = saved_review(project, slice_id, commit)
        if cached is not None:
            print(f"[review] cached for commit {commit}", file=sys.stderr)
            print(cached, end="" if cached.endswith("\n") else "\n")
            return 0
    problem = _review_gate(project, slice_id)
    if problem is not None:
        return _fail(problem)
    candidate = _head_commit(project)
    if candidate != commit:
        return _fail(
            "the candidate commit changed during the review gate; rerun review on the new HEAD"
        )

    prompt = _print_prompt(project, slice_id, commit, None if prompt_only else command)
    if command is None or prompt_only:
        print(prompt, end="" if prompt.endswith("\n") else "\n")
        return 0
    return _review_child(project, slice_id, prompt, command, commit)


def _explore_prompt(command: str) -> str:
    """The fixed read-only prompt that keeps the child's findings inside its summary."""

    return (
        "You are a read-only exploration sub-session.\n\n"
        "- Use `grep` and `find` to locate before reading; do not glob with bash.\n"
        "- Read files with a line or byte bound and batch independent calls.\n"
        "- Do not edit, write, create, or run mutating commands.\n"
        "- End with a short Markdown summary of what matters. Only your final "
        "summary reaches the main session; raw tool output is discarded.\n\n"
        f"Task:\n{command}\n"
    )


def _explore_command(project: Project) -> list[str]:
    """The configured explore command; the core never names a harness (R16)."""

    configured = os.environ.get(EXPLORE_COMMAND_ENV)
    if not configured:
        raise LoomError(
            f"explore needs {EXPLORE_COMMAND_ENV}: a bounded read-only child "
            "session command (see docs/design/usage.md)"
        )
    try:
        argv = shlex.split(configured)
    except ValueError as error:
        raise LoomError(f"{EXPLORE_COMMAND_ENV} is not a valid command line: {error}") from None
    marker = project.file(EXPLORE_MARKER)
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(_in_progress_slice(project) or "", encoding="utf-8")
    return argv


def _within_explore(project: Project) -> bool:
    """Whether this process is already the child of another explore session."""

    try:
        return project.file(EXPLORE_MARKER).is_file()
    except LoomError:
        return False


def explore_path() -> str:
    """The captured explore child stream, kept under `.git/loom` for audit."""

    return EXPLORE_STREAM


def _explore(project: Project, args: list[str]) -> int:
    """Run one bounded read-only child session and print only its final summary."""

    separator = None
    for index, argument in enumerate(args):
        if argument == "--":
            separator = index
            break
        if argument.startswith("-"):
            return _usage_error(f"unknown option '{argument}'")
    if separator is None:
        return _usage_error("explore requires '--' before the bounded prompt")
    command = " ".join(args[separator + 1 :]).strip()
    if not command:
        return _usage_error("explore requires a bounded prompt after '--'")

    step = _in_progress_slice(project)
    if step is None:
        return _fail("no slice is In progress; explore runs only while a slice is in progress")
    if _within_explore(project):
        return _fail(f"already inside an explore session for {step}; run one exploration at a time")

    argv = _explore_command(project)
    if not argv:
        return _fail("explore command is empty")
    result = child_run(
        argv,
        input=_explore_prompt(command),
        cwd=str(project.root),
        timeout=EXPLORE_TIMEOUT,
    )
    stream = project.file(explore_path())
    stream.parent.mkdir(parents=True, exist_ok=True)
    stream.write_text(result.stdout, encoding="utf-8")

    usage = total(usage_objects(result.stdout))
    if usage:
        try:
            append(project, {"step": step, "role": "explorer", "usage": usage})
        except UsageError as error:
            print(f"[explore] usage not recorded: {error}", file=sys.stderr)
    if result.problem:
        return _fail(f"explore {result.problem}; see {explore_path()}")

    text = messages_end(
        child_summary(result.stdout), lines=EXPLORE_LINES, characters=EXPLORE_CHARACTERS
    )
    print(
        f"[explore] bounded read-only child for {step}; only its summary is shown", file=sys.stderr
    )
    if text:
        print(text)
    return result.status


def _verify(project: Project, args: list[str]) -> int:
    """Prove per criterion a red-then-green test and that no check was weakened."""

    slice_id: str | None = None
    test_commit: str | None = None
    remember = False
    index = 0
    while index < len(args):
        argument = args[index]
        if argument == "--test-commit":
            if index + 1 >= len(args):
                return _usage_error("--test-commit requires a commit")
            test_commit = args[index + 1]
            index += 2
            continue
        if argument == "--record":
            remember = True
            index += 1
            continue
        if argument.startswith("-"):
            return _usage_error(f"unknown option '{argument}'")
        if slice_id is not None:
            return _usage_error("verify accepts exactly one slice id")
        slice_id = argument
        index += 1
    if slice_id is None:
        return _usage_error("verify requires a slice id (Snn)")

    try:
        if remember:
            if test_commit is None:
                return _usage_error("--record requires --test-commit <sha>")
            try:
                recorded = record_test_commit(project, slice_id, test_commit)
            except OSError as error:
                return _fail(f"cannot record the test commit: {error}")
            print(f"[verify] recorded {recorded}", file=sys.stderr)
        result = verify_slice(project, slice_id, test_commit=test_commit)
    except VerifyError as error:
        return _fail(str(error))

    verdicts = format_verdicts(result.verdicts)
    if verdicts:
        print(verdicts)
    if result.problems:
        return _fail("\n".join(result.problems))
    print(f"\n[verify] {slice_id}: every criterion is red-first and green at HEAD")
    return 0


def _deliver(project: Project, args: list[str]) -> int:
    """Deliver one reviewed, completed slice to main through git and gh."""

    if len(args) != 1:
        return _usage_error("deliver requires exactly one slice id (Snn)")
    slice_id = args[0]
    if all(item.id != slice_id for item in slices(project)):
        return _fail(f"{slice_id}: unknown slice")
    try:
        delivery = deliver_slice(project, slice_id)
    except DeliveryError as error:
        return _fail(str(error))
    for line in delivery.output:
        print(line)
    return 0


def _archive(project: Project, args: list[str]) -> int:
    """Move every Done slice into a release archive and draft the next backlog."""

    if len(args) != 1:
        return _usage_error("archive requires exactly one version (vX.Y.Z)")
    path = archive(project, args[0])
    print(f"archived {args[0]} to {path.relative_to(project.root).as_posix()}")
    return 0


def _trace(project: Project) -> int:
    trace = build_trace(project)
    problems = trace_problems(trace)
    if problems:
        return _fail("\n".join(problems))
    print(trace_report(trace))
    return 0


def _usage_value(field: str, value: str) -> int | float:
    if field == "cost":
        try:
            number = float(value)
        except ValueError:
            raise UsageError("cost must be a non-negative number") from None
        if number < 0:
            raise UsageError("cost must be a non-negative number")
        return number
    try:
        number = int(value)
    except ValueError:
        raise UsageError(f"{field} must be a non-negative integer") from None
    if number < 0:
        raise UsageError(f"{field} must be a non-negative integer")
    return number


def _usage_document(text: str) -> Mapping[str, Any]:
    try:
        raw = json.loads(text)
    except ValueError as error:
        raise UsageError(f"invalid JSON: {error}") from None
    if not isinstance(raw, Mapping):
        raise UsageError("usage must be a JSON object")
    return raw


def _clean_document_usage(source: Mapping[str, Any]) -> dict[str, int | float]:
    usage: dict[str, int | float] = {}
    for key, value in source.items():
        field = FIELD_ALIASES.get(key)
        if field is None or isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        usage[field] = value
    return usage


def _usage_record(project: Project, args: list[str]) -> int:
    step: str | None = None
    role: str | None = None
    document: Mapping[str, Any] | None = None
    fields: dict[str, int | float] = {}

    index = 0
    while index < len(args):
        argument = args[index]
        if argument in ("--step", "--role", "--json"):
            if index + 1 >= len(args):
                return _usage_error(f"{argument} requires a value")
            value = args[index + 1]
            if argument == "--step":
                if not value:
                    return _usage_error("step must be a non-empty string")
                step = value
            elif argument == "--role":
                if not value:
                    return _usage_error("role must be a non-empty string")
                role = value
            else:
                try:
                    document = _usage_document(value)
                except UsageError as error:
                    return _usage_error(str(error))
            index += 2
            continue
        if argument == "--stdin":
            try:
                document = _usage_document(sys.stdin.read())
            except UsageError as error:
                return _usage_error(str(error))
            index += 1
            continue
        if argument.startswith("-"):
            return _usage_error(f"unknown option '{argument}'")
        if argument.startswith("{"):
            try:
                document = _usage_document(argument)
            except UsageError as error:
                return _usage_error(str(error))
            index += 1
            continue
        if "=" not in argument:
            return _usage_error(f"expected field=value, got '{argument}'")
        key, _, value = argument.partition("=")
        field = FIELD_ALIASES.get(key)
        if field is None:
            return _usage_error(f"unknown usage field '{key}'")
        try:
            fields[field] = _usage_value(field, value)
        except UsageError as error:
            return _usage_error(str(error))
        index += 1

    if document is not None:
        if any(key in document for key in ("usage", "step", "role")):
            if step is None:
                document_step = document.get("step")
                if isinstance(document_step, str) and document_step:
                    step = document_step
                elif document_step is not None:
                    return _usage_error("step must be a non-empty string")
            if role is None:
                document_role = document.get("role")
                if isinstance(document_role, str) and document_role:
                    role = document_role
                elif document_role is not None:
                    return _usage_error("role must be a non-empty string")
            source = document.get("usage", document)
            if not isinstance(source, Mapping):
                return _usage_error("usage must be a JSON object")
            fields = {**_clean_document_usage(source), **fields}
        else:
            fields = {**_clean_document_usage(document), **fields}

    if not fields:
        return _usage_error("usage-record requires usage fields")

    record: dict[str, Any] = {"role": role or "reviewer", "usage": fields}
    if step is not None:
        record["step"] = step
    append(project, record)
    return 0


def _hook(text: str, fallback_cwd: str) -> Decision:
    try:
        raw = json.loads(text)
    except ValueError as error:
        if _current_project(fallback_cwd) is None:
            return Decision("allow")
        return Decision("block", reason=f"invalid protocol event: invalid JSON: {error}")
    if not isinstance(raw, dict):
        if _current_project(fallback_cwd) is None:
            return Decision("allow")
        return Decision("block", reason="invalid protocol event: expected a JSON object")

    cwd = raw.get("cwd")
    project = _current_project(cwd if isinstance(cwd, str) and cwd else fallback_cwd)
    if project is None:
        return Decision("allow")

    try:
        event: Event = decode_event(raw)
    except ProtocolError as error:
        return Decision("block", reason=f"invalid protocol event: {error}")

    decision = decide(event, _RuleView(project))
    if event.kind != "turn_end":
        return decision
    try:
        return _turn_end(event, project, decision)
    except UsageError as error:
        return Decision("block", reason=f"usage ledger: {error}")
    except BacklogError as error:
        return Decision("block", reason=f"backlog: {error}")


def _turn_end(event: Event, project: Project, decision: Decision) -> Decision:
    closing = pinned_step(project)
    step = active_step(project)
    # Leave `step` unnamed so `append` resolves it and consumes the finished
    # slice's one closing-turn claim.
    record: dict[str, object] = {"role": "builder"}
    if event.usage is not None:
        record["usage"] = event.usage
    if event.final:
        record["final"] = True
    append(project, record)

    stage_block = _stage_block(project)
    guard = _completion_guard(project)
    if not event.final:
        if guard is not None and guard.decision == "block":
            return Decision("block", reason=f"{stage_block}\n\n{guard.reason}")
        if guard is not None:
            return Decision(
                "inject",
                text=f"{stage_block}\n\n{guard.text}",
                report=guard.report,
            )
        return Decision("inject", text=stage_block)

    report: str | None = None
    if closing is not None and step == closing:
        report = format_table(row for row in steps(project) if row["step"] == step)
        if not report_once(project, step):
            report = None
    if guard is not None and guard.decision == "block":
        return Decision("block", reason=guard.reason, report=report)
    if guard is not None:
        combined = (
            f"{report}\n\n{guard.report}" if report and guard.report else report or guard.report
        )
        return Decision("inject", text=guard.text, report=combined)
    if decision.decision == "block":
        return Decision("block", reason=decision.reason, report=report)
    return Decision("allow", report=report)


def _run_hook(stdin: TextIO, fallback_cwd: str) -> int:
    decision = _hook(stdin.read(), fallback_cwd)
    print(encode(decision))
    return 0


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)

    if not args or args[0] in ("help", "--help", "-h"):
        print(USAGE, end="")
        return 0

    command, rest = args[0], args[1:]
    if command == "hook":
        return _run_hook(sys.stdin, os.getcwd())

    project = _current_project()
    if project is None:
        return _fail("not a loom project: no .loom marker in this directory or its parents")

    try:
        if command == "config":
            return _config(project)
        if command == "context":
            return _context(project, rest)
        if command == "gate":
            if not rest:
                return _usage_error("gate requires a document path")
            return _gate(project, rest[0])
        if command == "stage":
            return _stage(project, rest)
        if command == "status":
            return _status(project)
        if command == "next":
            return _next(project)
        if command == "set-status":
            return _set_status(project, rest)
        if command == "note":
            return _note(project, rest)
        if command == "archive":
            return _archive(project, rest)
        if command == "trace":
            return _trace(project)
        if command == "usage":
            return _usage(project)
        if command == "usage-record":
            return _usage_record(project, rest)
        if command == "review":
            return _review(project, rest)
        if command == "deliver":
            return _deliver(project, rest)
        if command == "explore":
            return _explore(project, rest)
        if command == "budget":
            return _budget(project)
        if command == "verify":
            return _verify(project, rest)
    except LoomError as error:
        return _fail(str(error))

    return _usage_error(f"unknown command '{command}' (version {__version__})")
