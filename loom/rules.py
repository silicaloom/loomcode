"""Pure workflow rules: protocol event plus project view to one decision."""

from __future__ import annotations

import posixpath
import re
import shlex
from typing import Any

from loom.protocol import Decision, Event

APPROVAL_RE = re.compile(r"^\s*(?:approve|approved)\s*(?:[^\w\s]+)?\s*$", re.IGNORECASE)
APPROVED_STATUS_RE = re.compile(r"Status\s*:\s*Approved")

ONLY_HUMAN_APPROVES = "only the human approves gated documents"
MAIN_COMMIT = (
    "direct commits to main are blocked; create a feature branch "
    "(git switch -c <name>) and commit there"
)
MAIN_PUSH = "pushes to main are blocked; push the feature branch and open a pull request"
FORCE_PUSH = "force pushes are blocked; push a new commit instead"
UNKNOWN_COMMIT = "cannot determine the current branch; verify it is not main before committing"
UNKNOWN_PUSH = (
    "cannot determine which branch the push would update; push an explicit feature branch"
)

MAIN_BRANCH = "main"
_FORCE_FLAGS = (
    "--force",
    "-f",
    "--force-if-includes",
    "--mirror",
)
_SWITCH_CREATE_FLAGS = ("-c", "-C", "--create", "--force-create")
_CHECKOUT_CREATE_FLAGS = ("-b", "-B", "--orphan")


def _is_standalone_approval(text: str | None) -> bool:
    return bool(text) and APPROVAL_RE.match(text) is not None


def _approval_notice(text: str, notice: str) -> str:
    """Keep the human's message and append the [Loom] machine notice."""

    return f"{text}\n\n[Loom] {notice}"


def _human_prompt(event: Event, view: Any) -> Decision:
    if event.source != "interactive" or not _is_standalone_approval(event.text):
        return Decision("allow")
    approved = list(view.approve())
    text = event.text or ""
    if not approved:
        return Decision(
            "transform",
            text=_approval_notice(text, "No gated documents were waiting for approval."),
        )
    return Decision(
        "transform",
        text=_approval_notice(text, f"Approved: {', '.join(approved)}"),
    )


def _write_protection(event: Event, view: Any) -> Decision:
    attempt = view.attempted_status(event.tool, event.input)
    if attempt is None:
        return Decision("allow")
    path, after = attempt
    if after != "Approved":
        return Decision("allow")
    if view.status_or_none(path) == "Approved":
        return Decision(
            "block",
            reason=f"{path}: reopen it to Draft first; {ONLY_HUMAN_APPROVES}",
        )
    return Decision(
        "block",
        reason=(
            f"{path}: {ONLY_HUMAN_APPROVES}; edit body text or set the status back to Draft instead"
        ),
    )


def _shell_segments(command: str) -> list[str]:
    """Split one shell line into simple commands, honoring quotes and escapes."""

    segments: list[str] = []
    current: list[str] = []
    quote: str | None = None
    escaped = False
    index = 0
    while index < len(command):
        character = command[index]
        if escaped:
            current.append(character)
            escaped = False
            index += 1
            continue
        if character == "\\" and quote != "'":
            current.append(character)
            escaped = True
            index += 1
            continue
        if quote is not None:
            current.append(character)
            if character == quote:
                quote = None
            index += 1
            continue
        if character in ("'", '"'):
            quote = character
            current.append(character)
            index += 1
            continue
        if command.startswith("&&", index) or command.startswith("||", index):
            segments.append("".join(current))
            current = []
            index += 2
            continue
        if character in (";", "|", "\n"):
            segments.append("".join(current))
            current = []
            index += 1
            continue
        current.append(character)
        index += 1
    segments.append("".join(current))
    return [segment for segment in segments if segment.strip()]


def _words(segment: str) -> list[str]:
    try:
        return shlex.split(segment)
    except ValueError:
        return []


def _path(base: str, raw: str) -> str:
    return posixpath.normpath(posixpath.join(base, raw))


def _git_call(words: list[str], cwd: str) -> tuple[str, str, list[str]] | None:
    """The repository path, subcommand, and arguments of one `git` invocation."""

    if not words or posixpath.basename(words[0]) != "git":
        return None
    repository = cwd
    index = 1
    while index < len(words):
        argument = words[index]
        if argument == "-C" and index + 1 < len(words):
            repository = _path(repository, words[index + 1])
            index += 2
        elif argument in ("-c", "--git-dir", "--work-tree") and index + 1 < len(words):
            index += 2
        elif argument.startswith("-"):
            index += 1
        else:
            break
    if index >= len(words):
        return None
    return repository, words[index], words[index + 1 :]


def _switched_branch(subcommand: str, arguments: list[str]) -> str | None:
    create_flags = _SWITCH_CREATE_FLAGS if subcommand == "switch" else _CHECKOUT_CREATE_FLAGS
    for index, argument in enumerate(arguments):
        if argument in create_flags and index + 1 < len(arguments):
            return arguments[index + 1]
        if argument == "--":
            return None
        if argument.startswith("-"):
            continue
        return argument
    return None


def _force_push(arguments: list[str]) -> bool:
    for argument in arguments:
        if argument in _FORCE_FLAGS:
            return True
        if argument == "--force-with-lease" or argument.startswith("--force-with-lease="):
            return True
        if argument.startswith("+"):
            return True
    return False


def _positional(arguments: list[str]) -> list[str]:
    return [argument for argument in arguments if not argument.startswith("-")]


def _pushes_main(arguments: list[str], branch: str | None) -> bool:
    if any(argument in ("--all", "--mirror") for argument in arguments):
        return True
    positional = _positional(arguments)
    refspecs = positional[1:] if positional else []
    if not refspecs:
        return branch == MAIN_BRANCH or branch is None
    for refspec in refspecs:
        target = refspec.lstrip("+").split(":", 1)[-1]
        if target in (MAIN_BRANCH, f"refs/heads/{MAIN_BRANCH}"):
            return True
        if target == "HEAD" and (branch == MAIN_BRANCH or branch is None):
            return True
    return False


def _branch_of(view: Any, repository: str) -> str | None:
    lookup = getattr(view, "branch_at", None)
    if not callable(lookup):
        return None
    return lookup(repository)


def _branch_violation(command: str, view: Any) -> str | None:
    """The first `main` or force-push violation in one shell command, if any."""

    cwd = "."
    declared: dict[str, str] = {}
    for segment in _shell_segments(command):
        words = _words(segment)
        if not words:
            continue
        if words[0] == "cd":
            if len(words) > 1 and words[1] != "--":
                cwd = _path(cwd, words[1])
            elif len(words) > 2:
                cwd = _path(cwd, words[2])
            continue
        call = _git_call(words, cwd)
        if call is None:
            continue
        repository, subcommand, arguments = call
        if subcommand in ("switch", "checkout"):
            branch = _switched_branch(subcommand, arguments)
            if branch is not None:
                declared[repository] = branch
            continue
        branch = declared.get(repository) or _branch_of(view, repository)
        if subcommand == "commit":
            if branch is None:
                return UNKNOWN_COMMIT
            if branch == MAIN_BRANCH:
                return MAIN_COMMIT
        elif subcommand == "push":
            if _force_push(arguments):
                return FORCE_PUSH
            if _pushes_main(arguments, branch):
                return MAIN_PUSH if branch is not None else UNKNOWN_PUSH
    return None


def _bash_protection(event: Event, view: Any) -> Decision:
    command = event.input.get("command") if event.input else None
    if not isinstance(command, str):
        return Decision("allow")
    if APPROVED_STATUS_RE.search(command):
        return Decision(
            "block",
            reason=(
                f"{ONLY_HUMAN_APPROVES}; use the edit tool to change body text, never "
                "the Status line"
            ),
        )
    violation = _branch_violation(command, view)
    if violation is not None:
        return Decision("block", reason=violation)
    return Decision("allow")


def decide(event: Event, view: Any | None = None) -> Decision:
    """Evaluate one event against the project view.

    Approval, reopen-first gated-document write protection, main/force-push
    protection, and the completion guard's pure inputs live here so every
    harness gets the same behavior. The view is the decoded project state;
    rules never touch the filesystem, a harness, or a clock.
    """

    if view is None:
        return Decision("allow")
    if event.kind == "human_prompt":
        return _human_prompt(event, view)
    if event.kind == "tool_call" and event.tool in ("edit", "write"):
        return _write_protection(event, view)
    if event.kind == "tool_call" and event.tool == "bash":
        return _bash_protection(event, view)
    return Decision("allow")
