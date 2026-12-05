"""Independent review prompts, commit-keyed review cache, and event usage capture."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from pathlib import PurePosixPath
from typing import Any

from loom.child import summary, usage_objects
from loom.project import Project

REVIEWS_DIR = ".git/loom"
BACKLOG = "docs/backlog.md"
ARCHITECTURE = "docs/architecture.md"
DESIGN_DIR = "docs/design"
PROTOCOL = "docs/protocol.md"

DIFF_SUFFIX = ".diff"
PROMPT_SUFFIX = "-prompt.md"
STREAM_SUFFIX = ".jsonl"
REVIEW_SUFFIX = ".md"

_PROMPT = """\
You are a fresh, read-only independent code reviewer for slice {slice_id} at
commit {commit}.

Read ONLY these declared files:
{declared}

Do not run commands and do not edit, write, or create anything. If you need a
file outside these declared paths to verify a claim, STOP immediately and
output `MISSING_CONTEXT: <path>` instead of guessing or reviewing from
incomplete context.

Audit {slice_id} against its acceptance criteria and the approved design:
- Is every criterion genuinely met and proved by strong tests (no proxy or
  tautological assertions)?
- Was any test deleted, skipped, or loosened, or any quality bar lowered?
- Did the change stay strictly within {slice_id}'s scope?
- Does the implementation honor module boundaries and dependency direction?

## Severity Rubric (Strict)

Report every genuine finding without capping or truncating the list, but apply
this strict boundary.

A finding is BLOCKING ONLY if it is one of:
1. Unmet acceptance criterion (missing, broken, or unproven by real tests).
2. Concrete correctness or safety defect with a reproducible failure scenario.
3. Architecture, protocol, stdlib-only, or harness-neutrality violation.
4. Weakened tests/checks or unrequested scope outside {slice_id}.

Every BLOCKING finding MUST cite `file:line`, the exact criterion or invariant,
and a concrete failure scenario.

Do NOT mark as BLOCKING:
- Hypothetical edge cases outside {slice_id}'s criteria.
- Style, naming, or refactoring preferences when linters pass.
- Asking for duplicate coverage at another test layer unless required by a
  criterion.
- Work explicitly deferred to a later slice in `docs/backlog.md`.

## Verdict Rule
- If BLOCKING FINDINGS is empty, you MUST output `VERDICT: approved`.
- Only output `VERDICT: changes_requested` when at least one finding meets the
  strict BLOCKING rubric.

## Required Output Format
commit: {commit}
slice: {slice_id}
pass: 1
reviewed_files: <COMMA_SEPARATED_PATHS>

VERDICT: approved | changes_requested
BLOCKING FINDINGS:
- None.
(or one bullet per blocking finding:
`- [file:line] (Criterion/Invariant) <issue and failure scenario>`)
MINOR FINDINGS:
- None.
(or one bullet per genuinely useful note; omit trivial nitpicks)
"""


def _review_path(slice_id: str, suffix: str) -> str:
    return f"{REVIEWS_DIR}/review-{slice_id}{suffix}"


def diff_path(slice_id: str) -> str:
    """The slice diff file the builder writes before running the review."""

    return f"{REVIEWS_DIR}/{slice_id.lower()}{DIFF_SUFFIX}"


def prompt_path(slice_id: str) -> str:
    return _review_path(slice_id, PROMPT_SUFFIX)


def stream_path(slice_id: str) -> str:
    """The reviewer event stream captured for audit and usage accounting."""

    return _review_path(slice_id, STREAM_SUFFIX)


def review_path(slice_id: str) -> str:
    return _review_path(slice_id, REVIEW_SUFFIX)


def design_documents(project: Project, changed: Iterable[str]) -> list[str]:
    """The touched module design documents named by the changed paths, when present."""

    documents: list[str] = []
    for path in changed:
        parts = PurePosixPath(path).parts
        candidate: str | None = None
        if len(parts) >= 3 and parts[:2] == ("docs", "design") and path.endswith(".md"):
            candidate = path
        elif len(parts) >= 2 and parts[0] == "loom" and path.endswith(".py"):
            candidate = f"{DESIGN_DIR}/{PurePosixPath(path).stem}.md"
        if candidate is None or candidate in documents:
            continue
        if (project.root / candidate).is_file():
            documents.append(candidate)
    if PROTOCOL in changed and (project.root / PROTOCOL).is_file():
        documents.append(PROTOCOL)
    return documents


def review_set(project: Project, slice_id: str, changed: Iterable[str]) -> tuple[str, ...]:
    """At most four declared review inputs, as absolute paths: diff, slice, design."""

    declarations = [
        str(project.file(diff_path(slice_id))),
        f"{project.file(BACKLOG)} (section {slice_id} only)",
        str(project.file(ARCHITECTURE)),
    ]
    designs = design_documents(project, changed)[:1]
    declared = ", ".join(str(project.root / design) for design in designs)
    declarations.append(declared or "none (no touched module design)")
    return tuple(declarations)


def build_prompt(project: Project, slice_id: str, commit: str, declarations: Iterable[str]) -> str:
    """The path-only review prompt; it never copies a declared file's contents."""

    del project  # the declarations are paths, so nothing here reads a file body
    listed = "\n".join(f"{number}. {path}" for number, path in enumerate(declarations, 1))
    return _PROMPT.format(slice_id=slice_id, commit=commit, declared=listed)


def prompt_size(prompt: str) -> tuple[int, int]:
    """The prompt's character count and a rough token estimate, for cost reporting."""

    return len(prompt), len(prompt) // 4


def reviewed_commit(text: str) -> str | None:
    """The commit a saved review was taken at, from its `commit:` header line."""

    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("commit:"):
            return stripped.partition(":")[2].strip() or None
    return None


def cached_review(project: Project, slice_id: str) -> str | None:
    """The cached review text for this slice, regardless of the commit it names."""

    path = project.file(review_path(slice_id))
    if not path.is_file():
        return None
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return None
    return text if _body(text) else None


def saved_review(project: Project, slice_id: str, commit: str) -> str | None:
    """The cached review for this slice at this commit, never a review of another commit."""

    text = cached_review(project, slice_id)
    if text is None or reviewed_commit(text) != commit:
        return None
    return text


def save_review(project: Project, slice_id: str, commit: str, text: str) -> str:
    """Cache the review under `.git/loom/review-Snn.md`, keyed by commit SHA."""

    body = text if text.endswith("\n") else f"{text}\n"
    if reviewed_commit(body) != commit:
        body = f"commit: {commit}\n\n{body}"
    path = project.file(review_path(slice_id))
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body, encoding="utf-8")
    return review_path(slice_id)


def _body(text: str) -> str:
    """The review body after its first header line, so header-only files never count."""

    lines = text.splitlines()
    if lines and lines[0].strip().startswith("commit:"):
        lines = lines[1:]
    return "\n".join(lines).strip()


def from_events(events: str) -> tuple[str, list[Mapping[str, Any]]]:
    """The final review text and one usage object per finished reviewer response."""

    return summary(events), usage_objects(events)
