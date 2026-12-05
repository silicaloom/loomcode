"""Automated pre-merge slice delivery through git and gh (R8, R9, R20)."""

from __future__ import annotations

import json
import re
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from loom.backlog import slices
from loom.project import LoomError, Project
from loom.review import cached_review, reviewed_commit, saved_review

MAIN = "main"
BOOKKEEPING_PATHS = ("docs/backlog.md",)
PR_URL_RE = re.compile(r"/pull/(\d+)")
VERDICT_RE = re.compile(r"^\s*VERDICT:\s*([A-Za-z_]+)", re.MULTILINE)
OUTPUT_TAIL = 30

Runner = Callable[[Sequence[str]], "CommandResult"]


class DeliveryError(LoomError):
    """Slice delivery refused or stopped because a precondition or step failed."""


@dataclass(frozen=True)
class CommandResult:
    """One command's exit status and captured output."""

    code: int
    stdout: str = ""
    stderr: str = ""


@dataclass(frozen=True)
class Delivery:
    """The delivered branch, reviewed commit, pull request, and command log."""

    branch: str
    commit: str
    pr: str
    commands: tuple[tuple[str, ...], ...]
    output: tuple[str, ...]


def review_verdict(text: str) -> str | None:
    """The reviewer's verdict keyword, or None when the review has no verdict line."""

    match = VERDICT_RE.search(text)
    return match.group(1).lower() if match else None


def _tail(result: CommandResult) -> str:
    combined = f"{result.stdout}\n{result.stderr}".strip()
    lines = [line for line in combined.splitlines() if line.strip()]
    return "\n".join(lines[-OUTPUT_TAIL:]) or "no output"


def _default_runner(project: Project) -> Runner:
    def run(argv: Sequence[str]) -> CommandResult:
        try:
            result = subprocess.run(
                list(argv),
                cwd=project.root,
                capture_output=True,
                text=True,
                check=False,
            )
        except OSError as error:
            return CommandResult(127, "", str(error))
        return CommandResult(result.returncode, result.stdout, result.stderr)

    return run


def _json_list(text: str) -> list[Any]:
    try:
        value = json.loads(text or "[]")
    except ValueError as error:
        raise DeliveryError(f"gh returned unusable JSON: {error}") from None
    if not isinstance(value, list):
        raise DeliveryError("gh returned an unexpected pull-request list")
    return value


def _pr_number(text: str) -> str | None:
    match = PR_URL_RE.search(text)
    if match:
        return match.group(1)
    number = text.strip().rstrip("/").rsplit("/", 1)[-1]
    return number if number.isdigit() else None


def _pr_body(slice_id: str, title: str, review: str) -> str:
    return (
        f"## {slice_id}: {title}\n\n"
        "Delivered after an approved independent read-only review.\n\n"
        "## Independent review\n\n"
        f"{review.strip()}\n"
    )


def deliver_slice(project: Project, slice_id: str, *, runner: Runner | None = None) -> Delivery:
    """Push, review, merge, and fast-forward one completed slice to `main`."""

    run = runner or _default_runner(project)
    commands: list[tuple[str, ...]] = []
    output: list[str] = []

    def invoke(command: Sequence[str], label: str) -> CommandResult:
        recorded = tuple(command)
        commands.append(recorded)
        result = run(list(recorded))
        if result.code != 0:
            raise DeliveryError(
                f"{label} failed (exit {result.code}): {' '.join(recorded)}\n\n{_tail(result)}"
            )
        output.append(f"[deliver] {label}")
        return result

    def probe(command: Sequence[str]) -> CommandResult:
        """Run a read-only probe, recording it but leaving failure to the caller."""

        recorded = tuple(command)
        commands.append(recorded)
        return run(list(recorded))

    item = next((candidate for candidate in slices(project) if candidate.id == slice_id), None)
    if item is None:
        raise DeliveryError(f"{slice_id}: unknown slice")
    if item.status != "Done":
        raise DeliveryError(f"{slice_id} is {item.status}; delivery needs a Done slice")
    if not (item.notes and item.notes.strip()):
        raise DeliveryError(f"{slice_id} has no Notes: subsection; record it before delivery")

    branch = invoke(["git", "branch", "--show-current"], "git branch").stdout.strip()
    if not branch or branch in (MAIN, "master"):
        raise DeliveryError("delivery needs a feature branch, not main or a detached HEAD")
    if invoke(["git", "status", "--porcelain"], "git status").stdout.strip():
        raise DeliveryError("delivery needs a clean working tree")

    commit = invoke(["git", "rev-parse", "HEAD"], "git rev-parse HEAD").stdout.strip()
    review = saved_review(project, slice_id, commit)
    reviewed = commit
    if review is None:
        # The build stage records its Notes and Done status after the review;
        # accept that review while the only later commit is backlog bookkeeping.
        candidate = cached_review(project, slice_id)
        reviewed = reviewed_commit(candidate) if candidate else None
        if candidate is not None and reviewed and reviewed != commit:
            ancestor = probe(["git", "merge-base", "--is-ancestor", reviewed, commit])
            delta = probe(["git", "diff", "--name-only", reviewed, commit])
            changed = {line.strip() for line in delta.stdout.splitlines() if line.strip()}
            if ancestor.code == 0 and delta.code == 0 and changed <= set(BOOKKEEPING_PATHS):
                review = candidate
                output.append(
                    f"[deliver] review {reviewed} applies through bookkeeping commit {commit}"
                )
    if review is None:
        raise DeliveryError(f"delivery needs a cached review for HEAD ({commit})")
    verdict = review_verdict(review)
    if verdict != "approved":
        raise DeliveryError(
            f"the cached review for {commit} is not approved (VERDICT: {verdict or 'missing'})"
        )

    for target in ("check", "e2e"):
        invoke(["make", target], f"make {target}")

    invoke(["git", "push", "-u", "origin", "HEAD"], "git push")
    open_prs = _json_list(
        invoke(
            ["gh", "pr", "list", "--head", branch, "--state", "open", "--json", "number,url"],
            "gh pr list",
        ).stdout
    )
    if open_prs and isinstance(open_prs[0], dict):
        number_value = open_prs[0].get("number")
        if not isinstance(number_value, (int, str)) or not str(number_value).isdigit():
            raise DeliveryError("gh returned a pull request without a number")
        number = str(number_value)
    else:
        created = invoke(
            [
                "gh",
                "pr",
                "create",
                "--base",
                MAIN,
                "--head",
                branch,
                "--title",
                f"{slice_id}: {item.title}",
                "--body",
                _pr_body(slice_id, item.title, review),
            ],
            "gh pr create",
        )
        parsed = _pr_number(created.stdout)
        if parsed is None:
            viewed = invoke(["gh", "pr", "view", branch, "--json", "number"], "gh pr view")
            try:
                raw_number = json.loads(viewed.stdout).get("number")
            except (ValueError, AttributeError):
                raw_number = None
            if not isinstance(raw_number, (int, str)) or not str(raw_number).isdigit():
                raise DeliveryError("gh created a pull request without a usable number")
            parsed = str(raw_number)
        number = parsed

    invoke(["gh", "pr", "checks", number, "--watch", "--fail-fast"], "required checks")
    invoke(["gh", "pr", "merge", number, "--squash", "--delete-branch"], "merge")
    try:
        invoke(["git", "fetch", "origin"], "git fetch")
        invoke(["git", "checkout", MAIN], "git checkout main")
        invoke(["git", "merge", "--ff-only", f"origin/{MAIN}"], "git fast-forward")
        remains = invoke(["git", "branch", "--list", branch], "git branch --list")
        if remains.stdout.strip():
            # gh pr merge --delete-branch usually removes the local branch too;
            # only delete it when it is still present, so delivery stays idempotent.
            invoke(["git", "branch", "-D", branch], "git delete local branch")
    except DeliveryError as error:
        raise DeliveryError(f"post-merge local update failed: {error}") from None

    output.append(f"[deliver] {slice_id} merged as PR #{number} and fast-forwarded {MAIN}")
    return Delivery(branch, commit, number, tuple(commands), tuple(output))
