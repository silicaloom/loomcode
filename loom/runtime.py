"""CLI dispatch and filesystem I/O for the loom core."""

from __future__ import annotations

import json
import os
import sys
from collections.abc import Mapping
from typing import Any, TextIO

from loom import __version__
from loom.backlog import BacklogError, next_slice, notes_naming, set_status, slices
from loom.project import DEFAULTS, DocumentError, LoomError, Project
from loom.protocol import Decision, Event, ProtocolError, decode_event, encode
from loom.rules import decide
from loom.stages import StageError, prerequisite_problem, render, stage_names
from loom.trace import build as build_trace
from loom.trace import problems as trace_problems
from loom.trace import report as trace_report
from loom.usage import (
    FIELD_ALIASES,
    UsageError,
    active_step,
    append,
    format_table,
    pin_step,
    steps,
)

USAGE = """\
usage: loom.py <command> [arguments]

commands:
  config           print every .loom setting and its default
  gate <document>  exit 0 only when a gated document is Approved
  status           print the current stage, gate statuses, and next slice
  stage <name>     print one stage prompt after checking its prerequisite gates
  next             print the next slice and notes from completed slices
  set-status       set a slice to Todo, In progress, or Done
  trace            print the requirement-to-tests report, failing on gaps
  usage            print project-wide token totals per step and role
  usage-record     record one spawned session's usage against the active step
  hook             read one protocol:1 event on stdin, print one decision
  help             show this message
"""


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


def _usage(project: Project) -> int:
    print(format_table(steps(project)))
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

    decision = decide(event, project)
    if event.kind != "turn_end":
        return decision
    try:
        return _turn_end(event, project, decision)
    except UsageError as error:
        return Decision("block", reason=f"usage ledger: {error}")
    except BacklogError as error:
        return Decision("block", reason=f"backlog: {error}")


def _turn_end(event: Event, project: Project, decision: Decision) -> Decision:
    step = active_step(project)
    record: dict[str, object] = {"step": step, "role": "builder"}
    if event.usage is not None:
        record["usage"] = event.usage
    if event.final:
        record["final"] = True
    append(project, record)
    if not event.final:
        return decision
    report = format_table(row for row in steps(project) if row["step"] == step)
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
        if command == "trace":
            return _trace(project)
        if command == "usage":
            return _usage(project)
        if command == "usage-record":
            return _usage_record(project, rest)
    except LoomError as error:
        return _fail(str(error))

    return _usage_error(f"unknown command '{command}' (version {__version__})")
