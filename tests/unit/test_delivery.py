"""Automated pre-merge slice delivery (S10, R8, R9, R12, R20)."""

from __future__ import annotations

from pathlib import Path

import pytest

from loom.project import Project
from loom.runtime import main
from loom.usage import append, format_table, steps

COMMIT = "a" * 40
NEXT = "b" * 40
BRANCH = "slice/S01"
PR_URL = "https://github.com/acme/repo/pull/42"
REVIEW_FINDING = "- [loom/deliver.py:10] (R20) the first delivery lacked a check watch"


def make_project(root: Path, *, branch: str = BRANCH, status: str = "Approved") -> Project:
    (root / ".loom").write_text("language: English\nci: yes\nstop-after-slice: yes\n")
    for path in ("docs/requirements.md", "docs/architecture.md", "docs/backlog.md"):
        document = root / path
        document.parent.mkdir(parents=True, exist_ok=True)
        document.write_text(f"# Document\n\nStatus: {status}\n", encoding="utf-8")
    (root / "docs/backlog.md").write_text(
        "# Backlog\n\nStatus: Approved\n\n## S01: Demo slice\n\nStatus: Done\n\n"
        "Acceptance criteria:\n- Delivery works. (R20)\n\n"
        "Notes:\n- Delivery notes.\n",
        encoding="utf-8",
    )
    return Project(root)


def write_review(
    root: Path,
    *,
    commit: str = COMMIT,
    verdict: str = "approved",
    blocking: str = "- None.",
) -> None:
    path = root / ".git/loom/review-S01.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        f"commit: {commit}\nslice: S01\npass: 1\n\n"
        f"VERDICT: {verdict}\nBLOCKING FINDINGS:\n{blocking}\nMINOR FINDINGS:\n- None.\n",
        encoding="utf-8",
    )


class FakeRunner:
    """A deterministic git/gh/make runner that records every command."""

    def __init__(
        self,
        *,
        branch: str = BRANCH,
        status: str = "",
        head: str = COMMIT,
        overrides: dict[tuple[str, ...], object] | None = None,
        prs: list[dict[str, object]] | None = None,
    ) -> None:
        self.branch = branch
        self.status = status
        self.head = head
        self.overrides = overrides or {}
        self.prs = prs or []
        self.calls: list[tuple[str, ...]] = []

    def __call__(self, argv: list[str]) -> object:
        from loom.deliver import CommandResult

        command = tuple(argv)
        self.calls.append(command)
        if command in self.overrides:
            return self.overrides[command]
        if command == ("git", "branch", "--show-current"):
            return CommandResult(0, f"{self.branch}\n")
        if command == ("git", "status", "--porcelain"):
            return CommandResult(0, self.status)
        if command == ("git", "rev-parse", "HEAD"):
            return CommandResult(0, f"{self.head}\n")
        if command[:2] == ("gh", "pr") and command[2] == "list":
            import json

            return CommandResult(0, json.dumps(self.prs))
        if command[:3] == ("gh", "pr", "create"):
            return CommandResult(0, f"{PR_URL}\n")
        return CommandResult(0, "ok\n")

    def matching(self, *prefix: str) -> list[tuple[str, ...]]:
        return [command for command in self.calls if command[: len(prefix)] == prefix]


def delivery_project(tmp_path: Path, **kwargs: object) -> Project:
    project = make_project(tmp_path, **kwargs)
    write_review(tmp_path)
    return project


def test_delivery_success_pushes_reviews_merges_and_fast_forwards(tmp_path: Path) -> None:
    """Test delivery opens the PR, watches checks, merges, and updates main (R20)."""

    from loom.deliver import deliver_slice

    project = delivery_project(tmp_path)
    runner = FakeRunner()

    result = deliver_slice(project, "S01", runner=runner)

    assert result.branch == BRANCH
    assert result.pr == "42"
    assert runner.calls[:7] == [
        ("git", "branch", "--show-current"),
        ("git", "status", "--porcelain"),
        ("git", "rev-parse", "HEAD"),
        ("make", "check"),
        ("make", "e2e"),
        ("git", "push", "-u", "origin", "HEAD"),
        ("gh", "pr", "list", "--head", BRANCH, "--state", "open", "--json", "number,url"),
    ]
    create = runner.calls[7]
    assert create[:8] == (
        "gh",
        "pr",
        "create",
        "--base",
        "main",
        "--head",
        BRANCH,
        "--title",
    )
    assert create[8] == "S01: Demo slice"
    assert create[9] == "--body"
    assert runner.calls[8:] == [
        ("gh", "pr", "checks", "42", "--watch", "--fail-fast"),
        ("gh", "pr", "merge", "42", "--squash", "--delete-branch"),
        ("git", "fetch", "origin"),
        ("git", "checkout", "main"),
        ("git", "merge", "--ff-only", "origin/main"),
        ("git", "branch", "--list", BRANCH),
        ("git", "branch", "-D", BRANCH),
    ]
    assert all("--force" not in command for command in runner.calls)


def test_delivery_tolerates_gh_deleting_the_local_branch(tmp_path: Path) -> None:
    """Test delivery succeeds when gh already deleted the local branch after merge."""

    from loom.deliver import CommandResult, deliver_slice

    project = delivery_project(tmp_path)
    runner = FakeRunner(overrides={("git", "branch", "--list", BRANCH): CommandResult(0, "")})

    result = deliver_slice(project, "S01", runner=runner)

    assert result.pr == "42"
    assert runner.matching("git", "branch", "-D") == []
    assert list(result.output[-1:]) == ["[deliver] S01 merged as PR #42 and fast-forwarded main"]


def test_delivery_reuses_an_open_pull_request(tmp_path: Path) -> None:
    """Test an existing open PR is reused instead of duplicated (R20)."""

    from loom.deliver import deliver_slice

    project = delivery_project(tmp_path)
    runner = FakeRunner(prs=[{"number": 7, "url": "https://example.invalid/pull/7"}])

    result = deliver_slice(project, "S01", runner=runner)

    assert result.pr == "7"
    assert runner.matching("gh", "pr", "create") == []
    assert runner.matching("gh", "pr", "checks") == [
        ("gh", "pr", "checks", "7", "--watch", "--fail-fast")
    ]


def test_delivery_refuses_without_an_approved_review_for_head(tmp_path: Path) -> None:
    """Test a missing, stale, or unapproved review stops before the push (R8, R20)."""

    from loom.deliver import DeliveryError, deliver_slice

    for review in (None, "stale", "changes_requested"):
        root = tmp_path / (review or "missing")
        root.mkdir()
        project = make_project(root)
        if review == "stale":
            write_review(root, commit=NEXT)
        elif review == "changes_requested":
            write_review(root, verdict="changes_requested", blocking=REVIEW_FINDING)
        runner = FakeRunner()

        with pytest.raises(DeliveryError, match="review"):
            deliver_slice(project, "S01", runner=runner)
        assert runner.matching("git", "push") == []
        assert runner.matching("gh", "pr") == []


def test_delivery_accepts_a_review_followed_only_by_backlog_bookkeeping(tmp_path: Path) -> None:
    """Test a review stands while only backlog bookkeeping follows it (R20)."""

    from loom.deliver import CommandResult, deliver_slice

    project = delivery_project(tmp_path)
    runner = FakeRunner(
        head=NEXT,
        overrides={
            ("git", "merge-base", "--is-ancestor", COMMIT, NEXT): CommandResult(0, ""),
            ("git", "diff", "--name-only", COMMIT, NEXT): CommandResult(0, "docs/backlog.md\n"),
        },
    )

    result = deliver_slice(project, "S01", runner=runner)

    assert result.pr == "42"
    assert any("bookkeeping commit" in line for line in result.output)
    assert runner.matching("gh", "pr", "merge")


def test_delivery_refuses_a_review_when_code_changed_after_it(tmp_path: Path) -> None:
    """Test a later code commit invalidates the cached review before the push (R20)."""

    from loom.deliver import CommandResult, DeliveryError, deliver_slice

    project = delivery_project(tmp_path)
    runner = FakeRunner(
        head=NEXT,
        overrides={
            ("git", "merge-base", "--is-ancestor", COMMIT, NEXT): CommandResult(0, ""),
            ("git", "diff", "--name-only", COMMIT, NEXT): CommandResult(0, "loom/deliver.py\n"),
        },
    )

    with pytest.raises(DeliveryError, match="review for HEAD"):
        deliver_slice(project, "S01", runner=runner)
    assert runner.matching("git", "push") == []


def test_delivery_refuses_a_dirty_tree_or_the_main_branch(tmp_path: Path) -> None:
    """Test delivery refuses a dirty tree or main branch before any remote action (R20)."""

    from loom.deliver import DeliveryError, deliver_slice

    dirty = tmp_path / "dirty"
    dirty.mkdir()
    dirty_runner = FakeRunner(status=" M loom/deliver.py\n")
    with pytest.raises(DeliveryError, match="clean"):
        deliver_slice(delivery_project(dirty), "S01", runner=dirty_runner)
    assert dirty_runner.matching("git", "push") == []

    main_root = tmp_path / "main"
    main_root.mkdir()
    main_runner = FakeRunner(branch="main")
    with pytest.raises(DeliveryError, match="feature branch"):
        deliver_slice(delivery_project(main_root), "S01", runner=main_runner)
    assert main_runner.matching("git", "push") == []


def test_delivery_refuses_red_checks_before_the_push(tmp_path: Path) -> None:
    """Test failing make check or make e2e stops delivery before the push (R6, R20)."""

    from loom.deliver import CommandResult, DeliveryError, deliver_slice

    for target in ("check", "e2e"):
        root = tmp_path / target
        root.mkdir()
        runner = FakeRunner(
            overrides={("make", target): CommandResult(1, "", f"{target} exploded")}
        )
        with pytest.raises(DeliveryError, match=f"make {target}") as error:
            deliver_slice(delivery_project(root), "S01", runner=runner)
        assert f"{target} exploded" in str(error.value)
        assert runner.matching("git", "push") == []


def test_delivery_leaves_the_pull_request_unmerged_when_required_checks_fail(
    tmp_path: Path,
) -> None:
    """Test a failed required check reports the failure and never merges (R9, R20)."""

    from loom.deliver import CommandResult, DeliveryError, deliver_slice

    project = delivery_project(tmp_path)
    runner = FakeRunner(
        overrides={
            ("gh", "pr", "checks", "42", "--watch", "--fail-fast"): CommandResult(
                1, "", "required check failed: e2e"
            )
        }
    )

    with pytest.raises(DeliveryError, match="required checks") as error:
        deliver_slice(project, "S01", runner=runner)
    assert "required check failed: e2e" in str(error.value)
    assert runner.matching("gh", "pr", "merge") == []
    assert all("--force" not in command for command in runner.calls)


def test_delivery_reports_a_merge_conflict_without_fast_forwarding(tmp_path: Path) -> None:
    """Test a merge conflict reports the failure and leaves main untouched (R9, R20)."""

    from loom.deliver import CommandResult, DeliveryError, deliver_slice

    project = delivery_project(tmp_path)
    runner = FakeRunner(
        overrides={
            ("gh", "pr", "merge", "42", "--squash", "--delete-branch"): CommandResult(
                1, "", "merge conflict in loom/deliver.py"
            )
        }
    )

    with pytest.raises(DeliveryError, match="merge") as error:
        deliver_slice(project, "S01", runner=runner)
    assert "merge conflict" in str(error.value)
    assert runner.matching("git", "merge", "--ff-only") == []
    assert runner.matching("git", "checkout", "main") == []


def test_delivery_accounts_for_every_blocking_finding_in_the_pr_body(tmp_path: Path) -> None:
    """Test the PR body carries the cached review and its blocking findings (R8, R20)."""

    from loom.deliver import deliver_slice

    project = make_project(tmp_path)
    write_review(tmp_path, blocking=f"- {REVIEW_FINDING}")
    runner = FakeRunner()

    deliver_slice(project, "S01", runner=runner)

    create = next(command for command in runner.calls if command[:3] == ("gh", "pr", "create"))
    body = create[-1]
    assert "VERDICT: approved" in body
    assert REVIEW_FINDING in body


def test_delivery_needs_no_separate_human_review_but_keeps_document_gates(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test delivery uses only the cached review while document gates stay human (R2, R20)."""

    from loom.deliver import deliver_slice

    project = delivery_project(tmp_path, status="Draft")
    runner = FakeRunner()

    deliver_slice(project, "S01", runner=runner)
    assert runner.matching("gh", "pr", "merge")

    monkeypatch.chdir(tmp_path)
    assert main(["gate", "docs/requirements.md"]) == 1
    assert "only Approved documents pass" in capsys.readouterr().err


def test_delivery_keeps_independent_review_usage_in_the_slice_totals(
    tmp_path: Path, capsys
) -> None:
    """Test independent review usage stays in the slice totals after delivery (R12)."""

    from loom.deliver import deliver_slice

    project = delivery_project(tmp_path)
    append(
        project,
        {
            "step": "S01",
            "role": "reviewer",
            "usage": {"input": 1200, "output": 400, "cacheRead": 9000},
        },
    )

    deliver_slice(project, "S01", runner=FakeRunner())

    table = format_table(steps(project))
    assert "S01" in table
    assert "reviewer" in table
    assert "1200" in table
    assert "9000" in table
    assert "10200" in table
    assert capsys.readouterr().out == ""
