from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOOM = ROOT / "scripts" / "loom.py"
CHECK_DOCS = ROOT / "scripts" / "check-docs.py"

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"


def core(*args: str, cwd: Path, stdin: str | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(LOOM), *args],
        cwd=cwd,
        input=stdin,
        capture_output=True,
        text=True,
        check=False,
    )


def make_project(root: Path, *, settings: str = SETTINGS, status: str = "Approved") -> None:
    (root / ".loom").write_text(settings, encoding="utf-8")
    for path in ("docs/requirements.md", "docs/architecture.md", "docs/backlog.md"):
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(f"# Document\n\nStatus: {status}\n", encoding="utf-8")


def test_config_prints_settings_and_defaults(tmp_path: Path) -> None:
    make_project(tmp_path)
    result = core("config", cwd=tmp_path)
    assert result.returncode == 0
    assert result.stdout.splitlines() == [
        "language=English (default: English)",
        "ci=yes (default: yes)",
        "stop-after-slice=yes (default: yes)",
    ]


def test_config_names_bad_setting_lines(tmp_path: Path) -> None:
    for settings, expected in (
        ("colour: blue\n", ".loom: line 1: unknown setting 'colour'"),
        ("language: \n", ".loom: line 1: empty value for 'language'"),
        (": English\n", ".loom: line 1: empty key"),
        ("ci: yes\nci: no\n", ".loom: line 2: duplicate setting 'ci'"),
    ):
        make_project(tmp_path, settings=settings)
        result = core("config", cwd=tmp_path)
        assert result.returncode == 1
        assert result.stderr.strip() == expected


def test_context_prints_the_resolved_policy_for_a_window(tmp_path: Path) -> None:
    """Test the context report resolves a window and names each source (R12, R14)."""
    make_project(
        tmp_path,
        settings=SETTINGS + "context:\n  compaction-trigger: 0.1\n",
    )
    result = core("context", "--window", "200000", cwd=tmp_path)
    assert result.returncode == 0, result.stderr
    assert "window: 200000 tokens" in result.stdout
    assert "compaction-trigger: 20000 tokens (.loom:" in result.stdout
    assert "keep-recent: 20000 tokens (default:" in result.stdout
    assert "free context above trigger: 180000 tokens" in result.stdout


def test_context_check_fails_when_the_trigger_starves_the_smallest_window(
    tmp_path: Path,
) -> None:
    """Test make check's context gate names the offending .loom key (R14, R19)."""
    make_project(tmp_path, settings=SETTINGS + "context:\n  compaction-trigger: 0.9\n")
    result = core("context", "--check", cwd=tmp_path)
    assert result.returncode == 1
    assert ".loom: context.compaction-trigger:" in result.stderr
    assert "64000" in result.stderr


def test_context_check_passes_the_documented_default(tmp_path: Path) -> None:
    """Test the default context policy passes the free-context floor (R14, R19)."""
    make_project(tmp_path)
    result = core("context", "--check", cwd=tmp_path)
    assert result.returncode == 0, result.stderr
    assert "free context above trigger: 68000 tokens" in result.stdout


def test_gate_names_malformed_status_documents(tmp_path: Path) -> None:
    make_project(tmp_path)
    cases = (
        ("# Document\n\nStatus: done\n", "invalid status 'done'"),
        ("Status: Draft\nStatus: Approved\n", "more than one Status line"),
    )
    for body, expected in cases:
        (tmp_path / "docs/requirements.md").write_text(body, encoding="utf-8")
        result = core("gate", "docs/requirements.md", cwd=tmp_path)
        assert result.returncode == 1
        assert "docs/requirements.md" in result.stderr
        assert expected in result.stderr


def test_gate_passes_only_for_approved_documents(tmp_path: Path) -> None:
    make_project(tmp_path, status="Draft")
    draft = core("gate", "docs/requirements.md", cwd=tmp_path)
    assert draft.returncode == 1
    assert "docs/requirements.md" in draft.stderr
    assert "Draft" in draft.stderr

    make_project(tmp_path, status="Approved")
    approved = core("gate", "docs/requirements.md", cwd=tmp_path)
    assert approved.returncode == 0
    assert approved.stdout == "docs/requirements.md: Approved\n"


def test_status_reports_stage_and_gates(tmp_path: Path) -> None:
    """Test status reports stage and gates (R1)."""
    make_project(tmp_path, status="Draft")
    result = core("status", cwd=tmp_path)
    assert result.returncode == 0
    assert result.stdout.splitlines()[0] == "stage: spec"
    assert "gate docs/requirements.md: Draft" in result.stdout


def write_backlog(root: Path, slices: str) -> None:
    (root / "docs/backlog.md").write_text(
        f"# Backlog\n\nStatus: Approved\n\n{slices}", encoding="utf-8"
    )


def write_trace_documents(root: Path) -> None:
    (root / "docs/requirements.md").write_text(
        "# Requirements\n\nStatus: Approved\n\n## Functional Requirements\n\n"
        "1. **Alpha (R1).** Alpha behavior.\n"
        "2. **Beta (R2).** Beta behavior.\n",
        encoding="utf-8",
    )
    write_backlog(
        root,
        "## S01: One\n\nStatus: Done\n\nAcceptance criteria:\n- Alpha works. (R1)\n\n"
        "## S02: Two\n\nStatus: In progress\n\nAcceptance criteria:\n- Beta works. (R2)\n",
    )
    tests = root / "tests"
    tests.mkdir(exist_ok=True)
    (tests / "test_alpha.py").write_text(
        'def test_alpha() -> None:\n    """Alpha is observable (R1)."""\n',
        encoding="utf-8",
    )
    (tests / "test_beta.py").write_text(
        'def test_beta() -> None:\n    """Beta is observable (R2)."""\n',
        encoding="utf-8",
    )


def test_trace_prints_the_requirement_to_tests_report(tmp_path: Path) -> None:
    """Test trace prints the requirement to tests report (R4)."""
    make_project(tmp_path)
    write_trace_documents(tmp_path)

    result = core("trace", cwd=tmp_path)

    assert result.returncode == 0, result.stderr
    assert "R1: Alpha" in result.stdout
    assert "R2: Beta" in result.stdout
    assert "tests/test_alpha.py::test_alpha" in result.stdout
    assert "tests/test_beta.py::test_beta" in result.stdout


def test_trace_fails_naming_an_unproved_criterion(tmp_path: Path) -> None:
    """Test trace fails naming an unproved criterion (R4)."""
    make_project(tmp_path)
    write_trace_documents(tmp_path)
    (tmp_path / "tests" / "test_beta.py").unlink()

    result = core("trace", cwd=tmp_path)

    assert result.returncode == 1
    assert "docs/backlog.md: S02" in result.stderr
    assert "no proving test for R2" in result.stderr


def test_trace_passes_on_this_repository() -> None:
    """Test trace passes on this repository (R4, R15)."""
    result = core("trace", cwd=ROOT)

    assert result.returncode == 0, result.stderr
    assert "R1:" in result.stdout
    assert "tests/" in result.stdout


def test_cli_archive_copies_done_slices_and_leaves_a_draft_backlog(tmp_path: Path) -> None:
    """Test cli archive copies done slices and leaves a draft backlog (R11, R18)."""
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: Done\n\nAcceptance criteria:\n"
        "- Alpha works. (R1)\n\nNotes:\n- Next (S02): go.\n\n"
        "## S02: Two\n\nStatus: Done\n\nAcceptance criteria:\n"
        "- Beta works. (R2)\n\nNotes:\n- Done.\n",
    )

    result = core("archive", "v0.1.0", cwd=tmp_path)

    assert result.returncode == 0, result.stderr
    archive = (tmp_path / "docs/backlog/v0.1.0.md").read_text(encoding="utf-8")
    for phrase in (
        "## S01: One",
        "Status: Done",
        "- Alpha works. (R1)",
        "Notes:\n- Next (S02): go.",
        "## S02: Two",
        "- Beta works. (R2)",
    ):
        assert phrase in archive, phrase
    backlog = (tmp_path / "docs/backlog.md").read_text(encoding="utf-8")
    assert backlog.startswith("# Backlog\n\nStatus: Draft\n")
    assert "## S" not in backlog

    status = core("status", cwd=tmp_path)
    assert "stage: design" in status.stdout
    assert "next: none planned" in status.stdout


def test_cli_trace_counts_a_requirement_served_only_by_an_archive(tmp_path: Path) -> None:
    """Test cli trace counts a requirement served only by an archive (R4, R15)."""
    make_project(tmp_path)
    (tmp_path / "docs/requirements.md").write_text(
        "# Requirements\n\nStatus: Approved\n\n## Functional Requirements\n\n"
        "1. **Alpha (R1).** Alpha behavior.\n",
        encoding="utf-8",
    )
    write_backlog(tmp_path, "")
    archive = tmp_path / "docs/backlog"
    archive.mkdir()
    (archive / "v0.1.0.md").write_text(
        "# Backlog v0.1.0\n\nStatus: Approved\n\n## S01: One\n\nStatus: Done\n\n"
        "Acceptance criteria:\n- Alpha works. (R1)\n",
        encoding="utf-8",
    )
    tests = tmp_path / "tests"
    tests.mkdir()
    (tests / "test_alpha.py").write_text(
        'def test_alpha() -> None:\n    """Alpha is observable (R1)."""\n',
        encoding="utf-8",
    )

    result = core("trace", cwd=tmp_path)

    assert result.returncode == 0, result.stderr
    assert "R1: Alpha" in result.stdout
    assert "slices: S01" in result.stdout
    assert "tests/test_alpha.py::test_alpha" in result.stdout


def test_end_to_end_release_from_spec_to_accepted_v0_1_0(tmp_path: Path) -> None:
    """Test an end-to-end release from spec to accepted v0.1.0 (R2, R4, R11, R12, R13, R18)."""
    assert git(tmp_path, "init", "-q", "-b", "main").returncode == 0
    (tmp_path / ".loom").write_text(SETTINGS, encoding="utf-8")
    documents = {
        "docs/requirements.md": (
            "# Requirements\n\nStatus: Draft\n\n## Functional Requirements\n\n"
            "1. **Alpha (R1).** Alpha behavior.\n"
        ),
        "docs/architecture.md": "# Architecture\n\nStatus: Draft\n\nAlpha design.\n",
        "docs/backlog.md": (
            "# Backlog\n\nStatus: Draft\n\n## S01: Alpha\n\nStatus: In progress\n\n"
            "Acceptance criteria:\n- Alpha works. (R1)\n\nNotes:\n- Built with a passing test.\n"
        ),
    }
    for path, text in documents.items():
        document = tmp_path / path
        document.parent.mkdir(parents=True, exist_ok=True)
        document.write_text(text, encoding="utf-8")

    def approve(path: str) -> None:
        document = tmp_path / path
        document.write_text(
            document.read_text(encoding="utf-8").replace("Status: Draft", "Status: Approved", 1),
            encoding="utf-8",
        )

    status = core("status", cwd=tmp_path)
    assert "stage: spec" in status.stdout
    assert core("stage", "spec", cwd=tmp_path).returncode == 0
    approve("docs/requirements.md")
    assert "stage: design" in core("status", cwd=tmp_path).stdout
    assert core("stage", "design", cwd=tmp_path).returncode == 0
    approve("docs/architecture.md")
    approve("docs/backlog.md")
    assert "stage: build" in core("status", cwd=tmp_path).stdout
    assert core("stage", "build", cwd=tmp_path).returncode == 0

    tests = tmp_path / "tests"
    tests.mkdir()
    (tests / "test_alpha.py").write_text(
        'def test_alpha() -> None:\n    """Alpha is observable (R1)."""\n    assert True\n',
        encoding="utf-8",
    )
    passing = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "tests"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert passing.returncode == 0, passing.stderr
    trace = core("trace", cwd=tmp_path)
    assert trace.returncode == 0, trace.stderr
    assert "tests/test_alpha.py::test_alpha" in trace.stdout

    recorded = core(
        "usage-record",
        "--step",
        "S01",
        "input=100",
        "output=20",
        "cacheRead=300",
        cwd=tmp_path,
    )
    assert recorded.returncode == 0, recorded.stderr
    assert "S01" in core("usage", cwd=tmp_path).stdout
    assert core("set-status", "S01", "Done", cwd=tmp_path).returncode == 0

    (tmp_path / "CHANGELOG.md").write_text(
        "# Changelog\n\n## v0.1.0\n\n- Alpha behavior.\n", encoding="utf-8"
    )
    release_report = tmp_path / "docs/releases/v0.1.0.md"
    release_report.parent.mkdir(parents=True)
    release_report.write_text(
        "# Release v0.1.0\n\nStatus: Draft\n\n## Requirements\n\n"
        "- R1: Alpha — delivered. Proving test: tests/test_alpha.py::test_alpha.\n\n"
        "## Known limits\n\n- None.\n\n## Release token totals\n\n- See `loom usage`.\n\n"
        "## Version\n\n- Released in v0.1.0.\n",
        encoding="utf-8",
    )
    release_prompt = core("stage", "release", cwd=tmp_path)
    assert release_prompt.returncode == 0, release_prompt.stderr
    assert "loom.py archive vX.Y.Z" in release_prompt.stdout
    archived = core("archive", "v0.1.0", cwd=tmp_path)
    assert archived.returncode == 0, archived.stderr

    assert core("trace", cwd=tmp_path).returncode == 0
    assert "slices: S01" in core("trace", cwd=tmp_path).stdout
    assert "No slices planned." in core("next", cwd=tmp_path).stdout

    commit_all(tmp_path, "release v0.1.0")
    tagged = git(
        tmp_path,
        "-c",
        "user.name=Loom",
        "-c",
        "user.email=loom@example.invalid",
        "tag",
        "-a",
        "v0.1.0",
        "-m",
        "Release v0.1.0",
    )
    assert tagged.returncode == 0, tagged.stderr
    assert git(tmp_path, "cat-file", "-t", "v0.1.0").stdout.strip() == "tag"

    unaccepted = core("gate", "docs/releases/v0.1.0.md", cwd=tmp_path)
    assert unaccepted.returncode == 1
    approve("docs/releases/v0.1.0.md")
    accepted = core("gate", "docs/releases/v0.1.0.md", cwd=tmp_path)
    assert accepted.returncode == 0, accepted.stderr

    closed = core("status", cwd=tmp_path)
    assert "stage: design" in closed.stdout
    assert "docs/requirements.md: Approved" in closed.stdout
    assert "docs/architecture.md: Approved" in closed.stdout
    assert "docs/backlog.md: Draft" in closed.stdout
    assert "next: none planned" in closed.stdout
    assert "No slices planned." in core("next", cwd=tmp_path).stdout
    assert (tmp_path / "docs/backlog/v0.1.0.md").is_file()


def test_next_and_set_status_keep_the_backlog_as_the_progress_record(
    tmp_path: Path,
) -> None:
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: Done\n\nNotes:\n- Next (S02): go.\n\n"
        "## S02: Two\n\nStatus: In progress\n\nNotes:\n- Next (S03): later.\n\n"
        "## S03: Three\n\nStatus: Todo\n",
    )

    next_slice = core("next", cwd=tmp_path)
    assert next_slice.returncode == 0
    assert next_slice.stdout.startswith("S02: Two\n")
    assert "Notes from S01 (most recently completed):" in next_slice.stdout
    assert "Next (S02): go." in next_slice.stdout

    status = core("status", cwd=tmp_path)
    assert "next: S02: Two" in status.stdout

    marked = core("set-status", "S02", "Done", cwd=tmp_path)
    assert marked.returncode == 0
    assert marked.stdout == "S02: Done\n"


def test_set_status_marks_done_and_pins_the_finished_slice(tmp_path: Path) -> None:
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: In progress\n\nNotes:\n- Next (S02): go.\n\n"
        "## S02: Two\n\nStatus: Todo\n",
    )
    marked = core("set-status", "S01", "Done", cwd=tmp_path)
    assert marked.returncode == 0
    assert marked.stdout == "S01: Done\n"
    assert "Status: Done" in (tmp_path / "docs/backlog.md").read_text(encoding="utf-8")
    pinned = core("status", cwd=tmp_path)
    assert "next: S02: Two" in pinned.stdout


def test_hook_round_trips_one_decision(tmp_path: Path) -> None:
    make_project(tmp_path)
    event = json.dumps({"protocol": 1, "kind": "session_start", "cwd": str(tmp_path)})
    result = core("hook", cwd=tmp_path, stdin=event)
    assert result.returncode == 0
    assert json.loads(result.stdout) == {"decision": "allow"}


def test_hook_returns_allow_outside_a_loom_project(tmp_path: Path) -> None:
    event = json.dumps({"protocol": 1, "kind": "session_start", "cwd": str(tmp_path)})
    result = core("hook", cwd=tmp_path, stdin=event)
    assert result.returncode == 0
    assert json.loads(result.stdout) == {"decision": "allow"}


def test_hook_blocks_a_malformed_event_without_crashing(tmp_path: Path) -> None:
    make_project(tmp_path)
    result = core("hook", cwd=tmp_path, stdin="not json")
    assert result.returncode == 0
    body = json.loads(result.stdout)
    assert body["decision"] == "block"
    assert "invalid JSON" in body["reason"]


def test_hook_is_inert_outside_a_loom_project_for_every_event(tmp_path: Path) -> None:
    """No `.loom` marker means `allow`, before any protocol rule (R16)."""

    events = (
        {"protocol": 1, "kind": "human_prompt", "text": "approve", "source": "interactive"},
        {
            "protocol": 1,
            "kind": "tool_call",
            "tool": "bash",
            "input": {"command": "echo 'Status: Approved' > docs/backlog.md"},
        },
        {
            "protocol": 1,
            "kind": "tool_call",
            "tool": "write",
            "input": {"path": "docs/backlog.md", "content": "Status: Approved\n"},
        },
        {"protocol": 2, "kind": "session_start"},
    )
    for event in events:
        result = core("hook", cwd=tmp_path, stdin=json.dumps({**event, "cwd": str(tmp_path)}))
        assert result.returncode == 0, result.stderr
        assert json.loads(result.stdout) == {"decision": "allow"}


def test_check_docs_version_and_healthy_project() -> None:
    """Test check docs version and healthy project (R18)."""
    version = subprocess.run(
        [sys.executable, str(CHECK_DOCS), "--version"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert version.returncode == 0
    assert version.stdout == "check-docs.py 1\n"

    result = subprocess.run(
        [sys.executable, str(CHECK_DOCS), str(ROOT)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr


def test_core_commands_run_with_network_blocked(tmp_path: Path) -> None:
    """Core checks must stay offline: block sockets, then exercise every command (R15)."""

    make_project(tmp_path)
    write_trace_documents(tmp_path)
    marker = tmp_path / "network-blocked.marker"
    blocker = tmp_path / "sitecustomize.py"
    blocker.write_text(
        "from pathlib import Path\n"
        f"Path({str(marker)!r}).write_text('installed', encoding='utf-8')\n"
        "import socket\n"
        "class BlockedSocket(socket.socket):\n"
        "    def __init__(self, *args, **kwargs):\n"
        "        raise RuntimeError('network access blocked during checks')\n"
        "def blocked(*args, **kwargs):\n"
        "    raise RuntimeError('network access blocked during checks')\n"
        "socket.socket = BlockedSocket\n"
        "socket.create_connection = blocked\n"
        "socket.getaddrinfo = blocked\n",
        encoding="utf-8",
    )
    env = {**os.environ, "PYTHONPATH": str(tmp_path)}

    def blocked_core(*args: str, stdin: str | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(LOOM), *args],
            cwd=tmp_path,
            input=stdin,
            capture_output=True,
            text=True,
            check=False,
            env=env,
        )

    for args in (
        ("config",),
        ("status",),
        ("next",),
        ("gate", "docs/requirements.md"),
        ("trace",),
        ("stage", "spec"),
    ):
        result = blocked_core(*args)
        assert result.returncode == 0, result.stderr

    assert marker.is_file(), "the socket blocker was not installed"

    checked = subprocess.run(
        [sys.executable, str(CHECK_DOCS), str(tmp_path)],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )
    assert checked.returncode == 0, checked.stderr

    event = json.dumps({"protocol": 1, "kind": "session_start", "cwd": str(tmp_path)})
    hook = blocked_core("hook", stdin=event)
    assert hook.returncode == 0, hook.stderr
    assert json.loads(hook.stdout) == {"decision": "allow"}


def test_the_core_runs_with_no_adapter_installed(tmp_path: Path) -> None:
    """Copy only the core into a fresh project; adapters must be irrelevant (R17)."""

    make_project(tmp_path)
    shutil.copytree(ROOT / "loom", tmp_path / "loom")
    (tmp_path / "scripts").mkdir()
    shutil.copy2(LOOM, tmp_path / "scripts" / "loom.py")
    assert not (tmp_path / "adapters").exists()

    status = subprocess.run(
        [sys.executable, str(tmp_path / "scripts" / "loom.py"), "status"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
    )
    assert status.returncode == 0, status.stderr
    assert status.stdout.splitlines()[0] == "stage: build"

    event = json.dumps({"protocol": 1, "kind": "session_start", "cwd": str(tmp_path)})
    hook = subprocess.run(
        [sys.executable, str(tmp_path / "scripts" / "loom.py"), "hook"],
        cwd=tmp_path,
        input=event,
        capture_output=True,
        text=True,
        check=False,
    )
    assert hook.returncode == 0, hook.stderr
    assert json.loads(hook.stdout) == {"decision": "allow"}


def test_hook_records_turn_end_usage_and_reports_the_final_step(
    tmp_path: Path,
) -> None:
    """Test hook records turn end usage and reports the final step (R12)."""
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: In progress\n\nNotes:\n- Closing turn.\n",
    )
    first = {
        "protocol": 1,
        "kind": "turn_end",
        "cwd": str(tmp_path),
        "final": False,
        "usage": {
            "input": 12480,
            "output": 3902,
            "cacheRead": 96320,
            "cacheWrite": 4118,
            "reasoning": 1204,
            "cost": 0.0214,
        },
    }
    result = core("hook", cwd=tmp_path, stdin=json.dumps(first))
    assert result.returncode == 0, result.stderr
    first_body = json.loads(result.stdout)
    assert first_body["decision"] == "inject"
    assert "[Loom] stage: build" in first_body["text"]
    ledger = tmp_path / ".git" / "loom" / "usage.jsonl"
    assert ledger.is_file()
    assert json.loads(ledger.read_text(encoding="utf-8").splitlines()[0]) == {
        "step": "S01",
        "role": "builder",
        "input": 12480,
        "output": 3902,
        "cache_read": 96320,
        "cache_write": 4118,
        "reasoning": 1204,
        "cost": 0.0214,
    }

    closed = core("set-status", "S01", "Done", cwd=tmp_path)
    assert closed.returncode == 0, closed.stderr
    final = {"protocol": 1, "kind": "turn_end", "cwd": str(tmp_path), "final": True}
    result = core("hook", cwd=tmp_path, stdin=json.dumps(final))
    assert result.returncode == 0, result.stderr
    body = json.loads(result.stdout)
    assert body["decision"] == "allow"
    assert "S01  builder 12480   3902" in body["report"]
    assert "n/a" not in body["report"]
    assert [json.loads(line) for line in ledger.read_text(encoding="utf-8").splitlines()] == [
        {
            "step": "S01",
            "role": "builder",
            "input": 12480,
            "output": 3902,
            "cache_read": 96320,
            "cache_write": 4118,
            "reasoning": 1204,
            "cost": 0.0214,
        },
        {"step": "S01", "role": "builder", "final": True},
    ]


def test_cli_usage_record_and_usage_report_persisted_totals(tmp_path: Path) -> None:
    """Test cli usage record and usage report persisted totals (R12)."""
    make_project(tmp_path)
    recorded = core(
        "usage-record",
        "--role",
        "reviewer",
        "--step",
        "build",
        "input=10",
        "output=2",
        "cacheRead=30",
        "reasoning=4",
        "cost=0.5",
        cwd=tmp_path,
    )
    assert recorded.returncode == 0, recorded.stderr

    usage = core("usage", cwd=tmp_path)
    assert usage.returncode == 0, usage.stderr
    assert "step" in usage.stdout
    assert "build reviewer" in usage.stdout
    assert "n/a" in usage.stdout


def test_usage_record_without_fields_fails_cleanly(tmp_path: Path) -> None:
    make_project(tmp_path)
    result = core("usage-record", cwd=tmp_path)
    assert result.returncode == 2
    assert "usage-record requires usage fields" in result.stderr


def test_stage_prints_the_rendered_prompt_with_free_text(tmp_path: Path) -> None:
    """Test stage prints the rendered prompt with user free text appended (R1)."""
    make_project(tmp_path)
    result = core("stage", "spec", "Focus on the login flow.", cwd=tmp_path)

    assert result.returncode == 0, result.stderr
    assert "# Spec stage" in result.stdout
    assert str(ROOT) in result.stdout
    assert "{{PACKAGE_ROOT}}" not in result.stdout
    assert result.stdout.rstrip().endswith("Focus on the login flow.")


def test_stage_names_the_closed_prerequisite_gate_and_stops(tmp_path: Path) -> None:
    """Test a stage names the closed prerequisite gate and stops (R1)."""
    make_project(tmp_path, status="Draft")

    result = core("stage", "design", cwd=tmp_path)

    assert result.returncode == 1
    assert "design stage" in result.stderr
    assert "spec stage" in result.stderr
    assert "docs/requirements.md" in result.stderr


def test_stage_names_the_design_gate_for_build(tmp_path: Path) -> None:
    """Test a build stage names the design gate when architecture is closed (R1)."""
    make_project(tmp_path)
    (tmp_path / "docs/architecture.md").write_text(
        "# Architecture\n\nStatus: Draft\n", encoding="utf-8"
    )

    result = core("stage", "build", cwd=tmp_path)

    assert result.returncode == 1
    assert "design stage" in result.stderr
    assert "docs/architecture.md" in result.stderr


def test_stage_rejects_an_unknown_name(tmp_path: Path) -> None:
    make_project(tmp_path)
    result = core("stage", "nope", cwd=tmp_path)

    assert result.returncode == 2
    assert "unknown stage 'nope'" in result.stderr


def test_stage_reports_the_resolved_thinking_level_and_default_fallback(
    tmp_path: Path,
) -> None:
    """Test stage reports the resolved level and names its default fallback (R12, R14, R15)."""
    make_project(tmp_path, settings=SETTINGS + "thinking:\n  spec: high\n")

    configured = core("stage", "spec", cwd=tmp_path)
    assert configured.returncode == 0, configured.stderr
    assert configured.stdout.splitlines()[0] == "thinking: high (.loom)"
    assert "# Spec stage" in configured.stdout

    fallback = core("stage", "design", cwd=tmp_path)
    assert fallback.returncode == 0, fallback.stderr
    assert fallback.stdout.splitlines()[0] == "thinking: medium (default)"


def test_stage_names_an_invalid_thinking_setting(tmp_path: Path) -> None:
    """Test an invalid thinking setting is named with its .loom line (R14, R16)."""
    make_project(tmp_path, settings=SETTINGS + "thinking:\n  build: turbo\n")

    result = core("stage", "spec", cwd=tmp_path)

    assert result.returncode == 1
    assert result.stderr.startswith(".loom: line 5: invalid value for 'thinking.build'")
    assert "# Spec stage" not in result.stdout


def git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(root), *args], capture_output=True, text=True, check=False
    )


def hook_event(root: Path, event: dict) -> dict:
    result = core("hook", cwd=root, stdin=json.dumps({**event, "cwd": str(root)}))
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_hook_protects_main_and_allows_feature_branch_commits_and_pushes(
    tmp_path: Path,
) -> None:
    """Test branch protection blocks main and allows feature branches (R9)."""
    make_project(tmp_path)
    assert git(tmp_path, "init", "-q", "-b", "main").returncode == 0

    commit = {
        "protocol": 1,
        "kind": "tool_call",
        "tool": "bash",
        "input": {"command": "git commit -m 'S08'"},
    }
    main_commit = hook_event(tmp_path, commit)
    assert main_commit["decision"] == "block"
    assert "main" in main_commit["reason"]

    push_main = hook_event(
        tmp_path,
        {
            "protocol": 1,
            "kind": "tool_call",
            "tool": "bash",
            "input": {"command": "git push origin main"},
        },
    )
    assert push_main["decision"] == "block"

    force_push = hook_event(
        tmp_path,
        {
            "protocol": 1,
            "kind": "tool_call",
            "tool": "bash",
            "input": {"command": "git push --force origin feature"},
        },
    )
    assert force_push["decision"] == "block"
    assert "force" in force_push["reason"]

    assert git(tmp_path, "checkout", "-q", "-b", "feature").returncode == 0
    feature_commit = hook_event(tmp_path, commit)
    assert feature_commit == {"decision": "allow"}
    feature_push = hook_event(
        tmp_path,
        {
            "protocol": 1,
            "kind": "tool_call",
            "tool": "bash",
            "input": {"command": "git push origin feature"},
        },
    )
    assert feature_push == {"decision": "allow"}


def test_hook_completion_guard_blocks_failures_then_hands_off_to_the_human(
    tmp_path: Path,
) -> None:
    """Test the completion guard blocks dirty failures and hands off after three (R9)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    assert git(tmp_path, "init", "-q", "-b", "main").returncode == 0
    (tmp_path / "Makefile").write_text(
        "check:\n\t@echo 'make check failed'; exit 2\n", encoding="utf-8"
    )

    event = {"protocol": 1, "kind": "turn_end", "final": False}
    first = hook_event(tmp_path, event)
    assert first["decision"] == "block"
    assert "make check failed" in first["reason"]

    second = hook_event(tmp_path, event)
    assert second["decision"] == "block"

    third = hook_event(tmp_path, event)
    assert third["decision"] == "inject"
    assert "take over" in third["text"]
    assert "[Loom] stage: build" in third["text"]


def test_hook_skips_make_check_when_the_working_tree_is_clean(tmp_path: Path) -> None:
    """Test a clean working tree skips the completion guard check (R6)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    assert git(tmp_path, "init", "-q", "-b", "main").returncode == 0
    (tmp_path / "Makefile").write_text("check:\n\t@touch guard-ran\n", encoding="utf-8")
    assert git(tmp_path, "add", ".").returncode == 0
    committed = git(
        tmp_path,
        "-c",
        "user.name=Loom",
        "-c",
        "user.email=loom@example.invalid",
        "commit",
        "-qm",
        "baseline",
    )
    assert committed.returncode == 0, committed.stderr

    body = hook_event(tmp_path, {"protocol": 1, "kind": "turn_end", "final": False})
    assert body["decision"] == "inject"
    assert "[Loom] stage: build" in body["text"]
    assert not (tmp_path / "guard-ran").exists()


def test_budget_prints_a_context_regression_line_offline(tmp_path: Path) -> None:
    """Test budget reports per-step context cost with no model call (R12, R14)."""

    make_project(tmp_path)
    write_backlog(tmp_path, "## S01: One\n\nStatus: Todo\n")
    ledger = tmp_path / ".git/loom/usage.jsonl"
    ledger.parent.mkdir(parents=True, exist_ok=True)
    record = {"step": "S01", "role": "builder", "input": 10, "output": 1, "cache_read": 290}
    ledger.write_text(json.dumps(record) + "\n", encoding="utf-8")

    result = core("budget", cwd=tmp_path)
    assert result.returncode == 0
    assert result.stdout.startswith("context budget")
    assert "S01" in result.stdout
    assert "300" in result.stdout


def test_explore_runs_a_bounded_read_only_child_and_records_its_usage(tmp_path: Path) -> None:
    """Test explore runs a real child session and keeps only its summary (R14, R15)."""

    make_project(tmp_path)
    write_backlog(tmp_path, "## S01: One\n\nStatus: In progress\n")
    child = tmp_path / "child.py"
    child.write_text(
        "import json, sys\n"
        "sys.stdin.read()\n"
        "usage = {'input': 240, 'output': 30, 'cacheRead': 6000, 'cacheWrite': 100}\n"
        "print(json.dumps({'type': 'tool_result', 'content': 'RAW BODY'}))\n"
        "print(json.dumps({'type': 'turn_end', 'message': {'role': 'assistant',\n"
        "  'usage': usage, 'content': [{'type': 'text', 'text': 'SUMMARY ONLY'}]}}))\n",
        encoding="utf-8",
    )
    env = {
        **os.environ,
        "LOOM_EXPLORE_COMMAND": f"{sys.executable} {child}",
    }

    result = subprocess.run(
        [sys.executable, str(LOOM), "explore", "--", "where is the ledger"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout == "SUMMARY ONLY\n"
    assert "RAW BODY" not in result.stdout
    assert "read-only" in result.stderr

    ledger = (tmp_path / ".git/loom/usage.jsonl").read_text(encoding="utf-8").splitlines()
    record = json.loads(ledger[-1])
    assert (record["step"], record["role"]) == ("S01", "explorer")
    assert record["cache_read"] == 6000


def test_explore_refuses_outside_an_in_progress_slice(tmp_path: Path) -> None:
    """Test explore refuses before spawning any child (R14)."""

    make_project(tmp_path)
    write_backlog(tmp_path, "## S01: One\n\nStatus: Todo\n")
    env = {**os.environ, "LOOM_EXPLORE_COMMAND": "false"}

    result = subprocess.run(
        [sys.executable, str(LOOM), "explore", "--", "anything"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )
    assert result.returncode == 1
    assert "no slice is In progress" in result.stderr


APPROVED_STATUS = "Sta" + "tus: " + "Appro" + "ved"


def write_verify_project(root: Path) -> None:
    """A git project with only the S09 documents and a red test importing v_one."""

    make_project(root)
    (root / "docs/requirements.md").write_text(
        f"# Requirements\n\n{APPROVED_STATUS}\n\n1. **One (R1).** It works.\n",
        encoding="utf-8",
    )
    write_backlog(
        root,
        "## S01: One\n\nStatus: Done\n\nAcceptance criteria:\n- It works. (R1)\n",
    )
    (root / "tests").mkdir(exist_ok=True)
    (root / "tests/test_one.py").write_text(
        "from v_one import value\n\n\ndef test_one() -> None:\n"
        '    """Done (R1)."""\n    assert value() == 1\n',
        encoding="utf-8",
    )
    (root / "v_one.py").write_text("def value() -> int:\n    return 2\n", encoding="utf-8")
    (root / "Makefile").write_text(
        "COVERAGE_FLOOR ?= 85\ncheck:\n\t@true\n\ne2e:\n\t@true\n", encoding="utf-8"
    )
    commit_all(root, "red")
    (root / "v_one.py").write_text("def value() -> int:\n    return 1\n", encoding="utf-8")
    commit_all(root, "green")


def commit_all(root: Path, message: str) -> None:
    if git(root, "rev-parse", "--verify", "HEAD").returncode != 0:
        assert git(root, "init", "-q", "-b", "main").returncode == 0
    assert git(root, "add", "-A").returncode == 0
    assert (
        git(
            root,
            "-c",
            "user.name=Loom",
            "-c",
            "user.email=loom@example.invalid",
            "commit",
            "-qm",
            message,
        ).returncode
        == 0
    ), message


def test_verify_proves_red_before_green_end_to_end_offline(tmp_path: Path) -> None:
    """Test verify proves red-then-green with network blocked in every process (R5, R15)."""

    write_verify_project(tmp_path)
    # A sitecustomize that fails any socket use is inherited by every process
    # verify spawns (the git queries and both pytest worktree runs), so the
    # "zero network access" half of R15 is proven end to end, not proxied.
    blocker = tmp_path / "sitecustomize.py"
    blocker.write_text(
        "import socket\n"
        "def _blocked(*args, **kwargs):\n"
        "    raise OSError('network access is blocked by the offline test')\n"
        "socket.create_connection = _blocked\n"
        "socket.socket.connect = _blocked\n"
        "socket.socket.connect_ex = _blocked\n",
        encoding="utf-8",
    )
    red = git(tmp_path, "rev-parse", "HEAD~1").stdout.strip()
    env = {
        **os.environ,
        "PYTHONPATH": str(tmp_path),
        "LOOM_REVIEW_COMMAND": "false",
        "LOOM_EXPLORE_COMMAND": "false",
    }
    result = subprocess.run(
        [sys.executable, str(LOOM), "verify", "S01", "--test-commit", red],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )
    assert result.returncode == 0, result.stderr
    assert "tests/test_one.py::test_one" in result.stdout
    assert "red: pass, green: pass" in result.stdout
    assert "red-first and green at HEAD" in result.stdout
    assert "network access is blocked" not in result.stderr


def test_verify_fails_end_to_end_on_a_weakened_check(tmp_path: Path) -> None:
    """Test the CLI fails and names a lowered coverage floor (R6)."""

    write_verify_project(tmp_path)
    red = git(tmp_path, "rev-parse", "HEAD~1").stdout.strip()
    (tmp_path / "Makefile").write_text("COVERAGE_FLOOR ?= 60\ncheck:\n\t@true\n", encoding="utf-8")
    commit_all(tmp_path, "lower the floor")
    result = core("verify", "S01", "--test-commit", red, cwd=tmp_path)
    assert result.returncode == 1
    assert "coverage floor" in result.stderr


def test_review_refuses_without_a_red_first_proof_end_to_end(tmp_path: Path) -> None:
    """Test loom review is gated on a real loom verify pass, end to end (R5, R6, R14)."""

    write_verify_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: In progress\n\nAcceptance criteria:\n- It works. (R1)\n",
    )
    commit_all(tmp_path, "in progress")
    # No recorded red commit: verify refuses, so review must refuse before any
    # reviewer is spawned, and the stub reviewer would have proven it ran.
    env = {**os.environ, "LOOM_REVIEW_COMMAND": "touch " + str(tmp_path / "reviewer-ran")}
    result = subprocess.run(
        [sys.executable, str(LOOM), "review", "S01"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        check=False,
        env=env,
    )
    assert result.returncode == 1
    assert "loom verify failed" in result.stderr
    assert not (tmp_path / "reviewer-ran").exists()
