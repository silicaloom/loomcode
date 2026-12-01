"""CLI dispatch and filesystem I/O for the loom core."""

from __future__ import annotations

import json
import os
import sys
from typing import TextIO

from loom import __version__
from loom.project import DEFAULTS, DocumentError, LoomError, Project
from loom.protocol import Decision, Event, ProtocolError, decode_event, encode
from loom.rules import decide

USAGE = """\
usage: loom.py <command> [arguments]

commands:
  config           print every .loom setting and its default
  gate <document>  exit 0 only when a gated document is Approved
  status           print the current stage and gate statuses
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


def _status(project: Project) -> int:
    print(f"stage: {project.stage()}")
    for path in project.gated():
        try:
            print(f"gate {path}: {project.status(path)}")
        except DocumentError as error:
            print(f"gate {error.path}: {error.problem}")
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
    return decide(event, project)


def _run_hook(stdin: TextIO, fallback_cwd: str) -> int:
    decision = _hook(stdin.read(), fallback_cwd)
    print(encode(decision))
    return 0


def main(argv: list[str] | None = None, stdin: TextIO | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    stdin = sys.stdin if stdin is None else stdin

    if not args or args[0] in ("help", "--help", "-h"):
        print(USAGE, end="")
        return 0

    command, rest = args[0], args[1:]
    if command == "hook":
        return _run_hook(stdin, os.getcwd())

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
        if command == "status":
            return _status(project)
    except LoomError as error:
        return _fail(str(error))

    return _usage_error(f"unknown command '{command}' (version {__version__})")
