from __future__ import annotations

import json
from pathlib import Path

import pytest

from loom.project import Project
from loom.review import (
    build_prompt,
    design_documents,
    diff_path,
    from_events,
    prompt_path,
    prompt_size,
    review_path,
    review_set,
    reviewed_commit,
    save_review,
    saved_review,
    stream_path,
)
from loom.usage import UsageError, total

COMMIT = "a" * 40
NEXT = "b" * 40
APPROVED = "Sta" + "tus: " + "Appro" + "ved\n"


def make_project(root: Path) -> Project:
    (root / ".loom").write_text("language: English\nci: yes\nstop-after-slice: yes\n")
    for path in ("docs/requirements.md", "docs/architecture.md", "docs/backlog.md"):
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(f"# Document\n\n{APPROVED}", encoding="utf-8")
    return Project(root)


def event(kind: str, **fields: object) -> str:
    return json.dumps({"type": kind, **fields})


def review_stream(*, cost: object = 0) -> str:
    usage = {"input": 1200, "output": 400, "cacheRead": 9000, "cacheWrite": 0, "reasoning": 150}
    usage["cost"] = {"total": cost} if cost is not None else None
    if usage["cost"] is None:
        del usage["cost"]
    return "\n".join(
        [
            event("turn_start"),
            event("message_update", usage={"input": 10, "output": 5}),
            event(
                "message_end",
                message={"role": "assistant", "usage": usage, "content": [{"type": "text"}]},
            ),
            event(
                "turn_end",
                message={
                    "role": "assistant",
                    "usage": usage,
                    "content": [{"type": "text", "text": "VERDICT: approved"}],
                },
            ),
            event("agent_end", messages=[]),
        ]
    )


def test_review_paths_are_commit_keyed_files_under_git(tmp_path: Path) -> None:
    """Test the review artifacts live under .git/loom and name the slice (R14)."""

    assert diff_path("S08") == ".git/loom/s08.diff"
    assert prompt_path("S08") == ".git/loom/review-S08-prompt.md"
    assert stream_path("S08") == ".git/loom/review-S08.jsonl"
    assert review_path("S08") == ".git/loom/review-S08.md"


def test_design_documents_maps_changed_modules_to_design_docs(tmp_path: Path) -> None:
    """Test only touched, existing module designs are declared (R8)."""

    project = make_project(tmp_path)
    (tmp_path / "docs/design").mkdir(parents=True, exist_ok=True)
    (tmp_path / "docs/design/usage.md").write_text("# Usage\n", encoding="utf-8")
    (tmp_path / "docs/design").mkdir(parents=True, exist_ok=True)
    (tmp_path / "docs/design/trace.md").write_text("# Trace\n", encoding="utf-8")
    (tmp_path / "docs/protocol.md").write_text("# Protocol\n", encoding="utf-8")

    changed = ["loom/usage.py", "loom/trace.py", "loom/backlog.py", "docs/protocol.md"]
    assert design_documents(project, changed) == [
        "docs/design/usage.md",
        "docs/design/trace.md",
        "docs/protocol.md",
    ]
    assert design_documents(project, ["README.md"]) == []
    assert design_documents(project, ["docs/design/usage.md"]) == ["docs/design/usage.md"]


def test_review_set_names_at_most_four_absolute_inputs(tmp_path: Path) -> None:
    """Test the review set names four absolute path-only inputs (R8, R14)."""

    project = make_project(tmp_path)
    (tmp_path / "docs/design").mkdir(parents=True, exist_ok=True)
    (tmp_path / "docs/design/usage.md").write_text("# Usage\n", encoding="utf-8")

    declarations = review_set(project, "S08", ["loom/usage.py"])
    assert len(declarations) == 4
    assert declarations[0] == str(tmp_path / ".git/loom/s08.diff")
    assert declarations[1] == f"{tmp_path / 'docs/backlog.md'} (section S08 only)"
    assert declarations[2] == str(tmp_path / "docs/architecture.md")
    assert declarations[3] == str(tmp_path / "docs/design/usage.md")


def test_review_set_says_when_no_module_design_is_touched(tmp_path: Path) -> None:
    """Test an untouched module design is named as absent, never invented."""

    project = make_project(tmp_path)
    assert review_set(project, "S08", ["README.md"])[3] == "none (no touched module design)"


def test_review_set_never_names_more_than_four_declared_files(tmp_path: Path) -> None:
    """Test the review set stays at four files even when several designs move (R8)."""

    project = make_project(tmp_path)
    (tmp_path / "docs/design").mkdir(parents=True, exist_ok=True)
    (tmp_path / "docs/design/usage.md").write_text("# Usage\n", encoding="utf-8")
    (tmp_path / "docs/design/trace.md").write_text("# Trace\n", encoding="utf-8")

    declarations = review_set(project, "S08", ["loom/usage.py", "loom/trace.py"])
    assert len(declarations) == 4
    assert declarations[3] == str(tmp_path / "docs/design/usage.md")
    assert "trace.md" not in declarations[3]


def test_build_prompt_never_copies_a_declared_file(tmp_path: Path) -> None:
    """Test the prompt carries paths only and never a file body (R8, R14)."""

    project = make_project(tmp_path)
    diff = tmp_path / ".git/loom/s08.diff"
    diff.parent.mkdir(parents=True, exist_ok=True)
    diff.write_text("+SECRET_DIFF_BODY = 1\n", encoding="utf-8")

    declarations = review_set(project, "S08", ["loom/usage.py"])
    prompt = build_prompt(project, "S08", COMMIT, declarations)

    assert "SECRET_DIFF_BODY" not in prompt
    for declaration in declarations:
        assert declaration in prompt
    assert "MISSING_CONTEXT: <path>" in prompt
    assert f"commit: {COMMIT}" in prompt
    assert "VERDICT: changes_requested" in prompt


def test_prompt_size_reports_characters_and_a_rough_token_estimate() -> None:
    assert prompt_size("12345678") == (8, 2)
    assert prompt_size("") == (0, 0)


def test_saved_review_reuses_only_the_same_commit(tmp_path: Path) -> None:
    """Test a cached review is reused for its commit and never for another (R14)."""

    project = make_project(tmp_path)
    assert saved_review(project, "S08", COMMIT) is None

    save_review(project, "S08", COMMIT, "VERDICT: approved\n")
    cached = saved_review(project, "S08", COMMIT)
    assert cached is not None and cached.startswith(f"commit: {COMMIT}")
    assert saved_review(project, "S08", NEXT) is None


def test_save_review_keeps_the_reviewer_header_and_the_commit_key(tmp_path: Path) -> None:
    """Test a reviewer-supplied header is preserved and keyed to the reviewed commit."""

    project = make_project(tmp_path)
    text = f"commit: {COMMIT}\nslice: S08\n\nVERDICT: approved\n"
    save_review(project, "S08", COMMIT, text)
    assert (tmp_path / ".git/loom/review-S08.md").read_text(encoding="utf-8") == text
    assert reviewed_commit(text) == COMMIT
    assert reviewed_commit("no header") is None
    assert reviewed_commit("commit:   \n") is None


def test_save_review_rekeys_a_stale_or_missing_header(tmp_path: Path) -> None:
    """Test a review taken at another commit is re-keyed, never reused silently."""

    project = make_project(tmp_path)
    save_review(project, "S08", NEXT, f"commit: {COMMIT}\n\nVERDICT: approved\n")
    text = (tmp_path / ".git/loom/review-S08.md").read_text(encoding="utf-8")
    assert text.startswith(f"commit: {NEXT}\n\n")

    save_review(project, "S08", NEXT, "VERDICT: approved\n")
    assert saved_review(project, "S08", NEXT) is not None


def test_saved_review_is_none_for_an_empty_review(tmp_path: Path) -> None:
    project = make_project(tmp_path)
    save_review(project, "S08", COMMIT, "   \n")
    assert saved_review(project, "S08", COMMIT) is None


def test_saved_review_is_none_when_the_file_cannot_be_read(tmp_path: Path, monkeypatch) -> None:
    project = make_project(tmp_path)
    path = tmp_path / ".git/loom/review-S08.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"commit: {COMMIT}\nVERDICT: approved\n", encoding="utf-8")

    def unreadable(self: Path, *_args: object, **_kwargs: object) -> str:
        raise OSError("unreadable")

    monkeypatch.setattr(Path, "read_text", unreadable)
    assert saved_review(project, "S08", COMMIT) is None


def test_from_events_sums_one_usage_per_finished_response() -> None:
    """Test usage is summed once per response and never from partial updates."""

    text, usages = from_events(review_stream())
    assert text == "VERDICT: approved"
    assert total(usages) == {
        "input": 1200,
        "output": 400,
        "cache_read": 9000,
        "cache_write": 0,
        "reasoning": 150,
        "cost": 0,
    }


def test_from_events_sums_every_turn_and_keeps_the_last_review_text() -> None:
    """Test a multi-turn reviewer sums all its turns and reports the final text."""

    stream = "\n".join(
        [
            event(
                "turn_end",
                message={
                    "role": "assistant",
                    "usage": {"input": 10, "output": 2, "cacheRead": 5, "reasoning": 1},
                    "content": [{"type": "toolCall", "name": "read"}],
                },
            ),
            event(
                "turn_end",
                message={
                    "role": "assistant",
                    "usage": {"input": 20, "output": 3, "cacheRead": 6, "reasoning": 2},
                    "content": [
                        {"type": "thinking", "thinking": "hidden"},
                        {"type": "text", "text": "VERDICT: changes_requested"},
                    ],
                },
            ),
        ]
    )
    text, usages = from_events(stream)
    assert text == "VERDICT: changes_requested"
    assert total(usages) == {
        "input": 30,
        "output": 5,
        "cache_read": 11,
        "reasoning": 3,
    }


def test_from_events_ignores_noise_and_missing_cost() -> None:
    """Test malformed or non-JSON stream lines are skipped, never trusted or fatal."""

    stream = "\n".join(
        [
            "not json at all",
            "",
            "[1, 2, 3]",
            event("message_update", usage={"input": 99}),
            event(
                "turn_end",
                message={
                    "role": "assistant",
                    "usage": {"input": 1, "output": 1, "cacheRead": 1},
                    "content": [{"type": "text", "text": "review"}],
                },
            ),
        ]
    )
    text, usages = from_events(stream)
    assert text == "review"
    assert total(usages) == {"input": 1, "output": 1, "cache_read": 1}


def test_from_events_flattens_a_native_cost_object() -> None:
    _text, usages = from_events(review_stream(cost=0.004321))
    assert total(usages)["cost"] == 0.004321


def test_from_events_drops_a_cost_object_without_a_numeric_total() -> None:
    stream = event(
        "turn_end",
        message={
            "role": "assistant",
            "usage": {"input": 1, "output": 1, "cost": {"total": "free"}},
            "content": [{"type": "text", "text": "review"}],
        },
    )
    _text, usages = from_events(stream)
    assert total(usages) == {"input": 1, "output": 1}


def test_from_events_falls_back_to_agent_end_messages() -> None:
    """Test an aborted stream still reports the finalized messages it produced."""

    stream = event(
        "agent_end",
        messages=[
            {"role": "user", "content": "prompt"},
            {
                "role": "assistant",
                "usage": {"input": 5, "output": 2, "cacheRead": 8},
                "content": [{"type": "text", "text": "VERDICT: approved"}],
            },
        ],
    )
    text, usages = from_events(stream)
    assert text == "VERDICT: approved"
    assert total(usages) == {"input": 5, "output": 2, "cache_read": 8}


def test_from_events_returns_nothing_for_an_empty_stream() -> None:
    assert from_events("") == ("", [])


def test_from_events_rejects_an_unusable_usage_value() -> None:
    stream = event(
        "turn_end",
        message={"role": "assistant", "usage": {"input": -1}, "content": []},
    )
    with pytest.raises(UsageError):
        total(from_events(stream)[1])
