from __future__ import annotations

import io
import json
import subprocess
import sys
from pathlib import Path

from loom.runtime import USAGE, main

SETTINGS = "language: English\nci: yes\nstop-after-slice: yes\n"


def run_hook(monkeypatch, payload: str) -> int:
    monkeypatch.setattr("sys.stdin", io.StringIO(payload))
    return main(["hook"])


def make_project(
    root: Path,
    *,
    settings: str | None = SETTINGS,
    requirements: str | None = "Approved",
    architecture: str | None = "Approved",
    backlog: str | None = "Approved",
) -> None:
    if settings is not None:
        (root / ".loom").write_text(settings, encoding="utf-8")
    for path, status in (
        ("docs/requirements.md", requirements),
        ("docs/architecture.md", architecture),
        ("docs/backlog.md", backlog),
    ):
        if status is None:
            continue
        (root / path).parent.mkdir(parents=True, exist_ok=True)
        (root / path).write_text(f"# Document\n\nStatus: {status}\n", encoding="utf-8")


def test_help_is_printed_for_no_arguments(capsys) -> None:
    assert main([]) == 0
    assert capsys.readouterr().out == USAGE


def test_help_command(capsys) -> None:
    assert main(["help"]) == 0
    output = capsys.readouterr().out
    assert "gate <document>" in output
    assert "next" in output
    assert "set-status" in output


def test_config_prints_every_setting_with_its_default(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert main(["config"]) == 0
    assert capsys.readouterr().out.splitlines() == [
        "language=English (default: English)",
        "ci=yes (default: yes)",
        "stop-after-slice=yes (default: yes)",
    ]


def test_config_prints_configured_values(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path, settings="language: Chinese\nci: no\nstop-after-slice: no\n")
    monkeypatch.chdir(tmp_path)
    assert main(["config"]) == 0
    assert capsys.readouterr().out.splitlines() == [
        "language=Chinese (default: English)",
        "ci=no (default: yes)",
        "stop-after-slice=no (default: yes)",
    ]


def test_config_fails_naming_the_bad_line(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path, settings="language: English\nci: maybe\n")
    monkeypatch.chdir(tmp_path)
    assert main(["config"]) == 1
    assert capsys.readouterr().err == (
        ".loom: line 2: invalid value for 'ci': expected 'yes' or 'no'\n"
    )


def test_commands_outside_a_project_fail_cleanly(tmp_path: Path, monkeypatch, capsys) -> None:
    monkeypatch.chdir(tmp_path)
    assert main(["config"]) == 1
    assert "not a loom project" in capsys.readouterr().err


def test_gate_passes_for_an_approved_document(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test gate passes for an approved document (R2)."""
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert main(["gate", "docs/requirements.md"]) == 0
    assert capsys.readouterr().out == "docs/requirements.md: Approved\n"


def test_gate_fails_for_a_draft_document(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path, requirements="Draft")
    monkeypatch.chdir(tmp_path)
    assert main(["gate", "docs/requirements.md"]) == 1
    error = capsys.readouterr().err
    assert "docs/requirements.md" in error
    assert "Draft" in error
    assert "only Approved documents pass" in error


def test_gate_fails_for_a_missing_document(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path, requirements=None)
    monkeypatch.chdir(tmp_path)
    assert main(["gate", "docs/requirements.md"]) == 1
    assert "docs/requirements.md: missing" in capsys.readouterr().err


def test_gate_requires_a_path(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert main(["gate"]) == 2
    assert "gate requires a document path" in capsys.readouterr().err


def test_status_reports_stage_and_every_gate(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test status reports stage and every gate (R1)."""
    make_project(tmp_path, architecture="Draft")
    monkeypatch.chdir(tmp_path)
    assert main(["status"]) == 0
    assert capsys.readouterr().out.splitlines() == [
        "stage: design",
        "gate docs/requirements.md: Approved",
        "gate docs/architecture.md: Draft",
        "gate docs/backlog.md: Approved",
        "next: none planned",
    ]


def test_status_reports_a_missing_gate_without_failing(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path, requirements=None)
    monkeypatch.chdir(tmp_path)
    assert main(["status"]) == 0
    assert "gate docs/requirements.md: missing" in capsys.readouterr().out


def test_hook_allows_outside_a_project(tmp_path: Path, monkeypatch, capsys) -> None:
    monkeypatch.chdir(tmp_path)
    event = {"protocol": 1, "kind": "session_start", "cwd": str(tmp_path)}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    assert json.loads(capsys.readouterr().out) == {"decision": "allow"}


def test_hook_allows_outside_a_project_even_for_a_bad_version(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    monkeypatch.chdir(tmp_path)
    event = {"protocol": 2, "kind": "session_start", "cwd": str(tmp_path)}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    assert json.loads(capsys.readouterr().out) == {"decision": "allow"}


def test_hook_allows_inside_a_project(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    event = {"protocol": 1, "kind": "session_start", "cwd": str(tmp_path)}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    assert json.loads(capsys.readouterr().out) == {"decision": "allow"}


def test_hook_blocks_invalid_json(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert run_hook(monkeypatch, "nope") == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "invalid JSON" in body["reason"]


def test_hook_allows_malformed_events_outside_a_project(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    monkeypatch.chdir(tmp_path)
    for payload in ("nope", "[]"):
        assert run_hook(monkeypatch, payload) == 0
        assert json.loads(capsys.readouterr().out) == {"decision": "allow"}


def test_hook_blocks_a_non_object_event(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert run_hook(monkeypatch, "[]") == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "expected a JSON object" in body["reason"]


def test_hook_blocks_a_bad_version_inside_a_project(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    event = {"protocol": 2, "kind": "session_start", "cwd": str(tmp_path)}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "unsupported protocol 2" in body["reason"]


def test_hook_blocks_a_missing_field_inside_a_project(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    event = {"protocol": 1, "kind": "human_prompt", "cwd": str(tmp_path), "text": "hi"}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "source must be a non-empty string" in body["reason"]


def test_hook_uses_process_cwd_when_the_event_omits_it(tmp_path: Path, monkeypatch, capsys) -> None:
    monkeypatch.chdir(tmp_path)
    assert run_hook(monkeypatch, '{"protocol": 1, "kind": "session_start"}') == 0
    assert json.loads(capsys.readouterr().out) == {"decision": "allow"}


def test_unknown_command_inside_a_project(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert main(["frobnicate"]) == 2
    assert "unknown command 'frobnicate'" in capsys.readouterr().err


def test_main_reads_process_arguments(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("sys.argv", ["loom.py", "config"])
    assert main() == 0
    assert "language=English" in capsys.readouterr().out


def test_hook_approves_every_draft_gated_document_on_an_interactive_approval(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test hook approves every draft gated document on an interactive approval (R2)."""
    make_project(tmp_path, requirements="Draft", architecture="Approved", backlog="Draft")
    monkeypatch.chdir(tmp_path)
    event = {
        "protocol": 1,
        "kind": "human_prompt",
        "cwd": str(tmp_path),
        "text": " Approve. ",
        "source": "interactive",
    }
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body == {
        "decision": "transform",
        "text": (" Approve. \n\n[Loom] Approved: docs/requirements.md, docs/backlog.md"),
    }
    for path in ("docs/requirements.md", "docs/backlog.md"):
        assert "Status: Approved" in (tmp_path / path).read_text(encoding="utf-8")
    assert "Status: Approved" in (tmp_path / "docs/architecture.md").read_text(encoding="utf-8")


def test_hook_ignores_an_approval_from_a_non_interactive_source(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path, requirements="Draft")
    monkeypatch.chdir(tmp_path)
    event = {
        "protocol": 1,
        "kind": "human_prompt",
        "cwd": str(tmp_path),
        "text": "approve",
        "source": "agent",
    }
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    assert json.loads(capsys.readouterr().out) == {"decision": "allow"}
    assert "Status: Draft" in (tmp_path / "docs/requirements.md").read_text(encoding="utf-8")


def test_hook_blocks_an_edit_that_would_approve_a_draft_document(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test hook blocks an edit that would approve a draft document (R2)."""
    make_project(tmp_path, requirements="Draft")
    monkeypatch.chdir(tmp_path)
    event = {
        "protocol": 1,
        "kind": "tool_call",
        "cwd": str(tmp_path),
        "tool": "edit",
        "input": {
            "path": "docs/requirements.md",
            "edits": [{"oldText": "Status: Draft", "newText": "Status: Approved"}],
        },
    }
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "only the human approves" in body["reason"]


def test_core_set_status_and_archive_keep_writing_an_approved_backlog(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test core set-status and archive keep writing an approved backlog (R2, R18)."""
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: In progress\n\nAcceptance criteria:\n"
        "- It works. (R1)\n\nNotes:\n- Ready.\n",
    )
    monkeypatch.chdir(tmp_path)
    event = {
        "protocol": 1,
        "kind": "tool_call",
        "cwd": str(tmp_path),
        "tool": "edit",
        "input": {
            "path": "docs/backlog.md",
            "edits": [{"oldText": "Status: Approved", "newText": "Status: Approved\n\nExtra."}],
        },
    }

    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "reopen it to Draft first" in body["reason"]

    assert main(["note", "S01", "Review returned VERDICT: approved."]) == 0
    assert capsys.readouterr().out == "S01: noted\n"
    noted = (tmp_path / "docs/backlog.md").read_text(encoding="utf-8")
    assert noted.startswith("# Backlog\n\nStatus: Approved\n")
    assert "VERDICT: approved." in noted

    assert main(["set-status", "S01", "Done"]) == 0
    assert capsys.readouterr().out == "S01: Done\n"
    assert main(["archive", "v0.1.0"]) == 0
    archived = (tmp_path / "docs/backlog/v0.1.0.md").read_text(encoding="utf-8")
    assert "Status: Done" in archived
    assert "Status: Draft" in (tmp_path / "docs/backlog.md").read_text(encoding="utf-8")


def test_hook_blocks_bash_writing_the_approved_status(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    event = {
        "protocol": 1,
        "kind": "tool_call",
        "cwd": str(tmp_path),
        "tool": "bash",
        "input": {"command": 'echo "Status: Approved" > docs/backlog.md'},
    }
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "edit tool" in body["reason"]


def write_backlog(root: Path, slices: str) -> None:
    (root / "docs/backlog.md").write_text(
        f"# Backlog\n\nStatus: Approved\n\n{slices}", encoding="utf-8"
    )


def test_status_reports_the_next_slice(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test status reports the next slice (R1)."""
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: Done\n\nNotes:\n- Next (S02): go.\n\n## S02: Two\n\nStatus: Todo\n",
    )
    monkeypatch.chdir(tmp_path)
    assert main(["status"]) == 0
    assert "next: S02: Two" in capsys.readouterr().out


def test_next_prints_the_slice_and_completed_slice_notes(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test next prints the slice and completed slice notes (R18)."""
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: Done\n\nNotes:\n- Next (S02): first.\n\n"
        "## S02: Two\n\nStatus: Done\n\nNotes:\n- Next (S05): revisit notes.\n\n"
        "## S03: Three\n\nStatus: Done\n\nNotes:\n- Next (S04): third.\n\n"
        "## S04: Four\n\nStatus: Done\n\nNotes:\n- Next (S05): start the backlog module.\n\n"
        "## S05: Five\n\nStatus: Todo\n",
    )
    monkeypatch.chdir(tmp_path)

    assert main(["next"]) == 0
    output = capsys.readouterr().out
    assert "S05: Five" in output
    assert "Notes from S04 (most recently completed):" in output
    assert "Next (S05): start the backlog module." in output
    assert "Notes from S02:" in output
    assert "Next (S05): revisit notes." in output
    assert "Next (S04): third." not in output


def test_next_reports_nothing_planned_for_an_empty_backlog(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert main(["next"]) == 0
    assert capsys.readouterr().out == "No slices planned.\n"


def test_next_fails_loudly_naming_a_slice_without_a_status(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    write_backlog(tmp_path, "## S01: One\n\nNo status.\n")
    monkeypatch.chdir(tmp_path)
    assert main(["next"]) == 1
    assert "slice 'S01' is missing a status line" in capsys.readouterr().err


def test_set_status_marks_a_slice_done_and_keeps_it_active(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test set status marks a slice done and keeps it active (R18)."""
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: In progress\n\nNotes:\n- Next (S02): go.\n\n"
        "## S02: Two\n\nStatus: Todo\n",
    )
    monkeypatch.chdir(tmp_path)

    assert main(["set-status", "S01", "Done"]) == 0
    assert capsys.readouterr().out == "S01: Done\n"
    assert "Status: Done" in (tmp_path / "docs/backlog.md").read_text(encoding="utf-8")

    assert (
        main(
            [
                "usage-record",
                "--role",
                "reviewer",
                "input=10",
                "output=2",
            ]
        )
        == 0
    )
    assert usage_ledger(tmp_path) == [{"step": "S01", "role": "reviewer", "input": 10, "output": 2}]


def test_set_status_refuses_done_without_notes(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    write_backlog(tmp_path, "## S01: One\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)

    assert main(["set-status", "S01", "Done"]) == 1
    error = capsys.readouterr().err
    assert "S01" in error
    assert "Notes: subsection" in error
    assert "Status: In progress" in (tmp_path / "docs/backlog.md").read_text(encoding="utf-8")


def test_set_status_refuses_a_second_in_progress_slice(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: In progress\n\nNotes:\n- guidance.\n\n"
        "## S02: Two\n\nStatus: Todo\n",
    )
    monkeypatch.chdir(tmp_path)

    assert main(["set-status", "S02", "In progress"]) == 1
    error = capsys.readouterr().err
    assert "S01" in error
    assert "S02" in error


def usage_ledger(root: Path) -> list[dict]:
    path = root / ".git" / "loom" / "usage.jsonl"
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line]


FULL_USAGE = {
    "input": 12480,
    "output": 3902,
    "cacheRead": 96320,
    "cacheWrite": 4118,
    "reasoning": 1204,
    "cost": 0.0214,
}


def test_hook_records_each_turn_end_against_the_active_slice(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test hook records each turn end against the active slice (R12)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S01: One\n\nStatus: Done\n\n## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)

    event = {
        "protocol": 1,
        "kind": "turn_end",
        "cwd": str(tmp_path),
        "final": False,
        "usage": FULL_USAGE,
    }
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "inject"
    assert "[Loom] stage: build" in body["text"]
    assert usage_ledger(tmp_path) == [
        {
            "step": "S02",
            "role": "builder",
            "input": 12480,
            "output": 3902,
            "cache_read": 96320,
            "cache_write": 4118,
            "reasoning": 1204,
            "cost": 0.0214,
        }
    ]


def test_hook_final_turn_end_reports_the_step_table_to_the_human(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S02: Two\n\nStatus: In progress\n\nNotes:\n- Closing turn.\n",
    )
    monkeypatch.chdir(tmp_path)

    assert (
        run_hook(
            monkeypatch,
            json.dumps(
                {
                    "protocol": 1,
                    "kind": "turn_end",
                    "cwd": str(tmp_path),
                    "final": False,
                    "usage": FULL_USAGE,
                }
            ),
        )
        == 0
    )
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "inject"
    assert "[Loom] stage: build" in body["text"]

    assert main(["set-status", "S02", "Done"]) == 0
    capsys.readouterr()

    assert (
        run_hook(
            monkeypatch,
            json.dumps({"protocol": 1, "kind": "turn_end", "cwd": str(tmp_path), "final": True}),
        )
        == 0
    )
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "allow"
    assert "step role    input output" in body["report"]
    assert "S02  builder 12480   3902" in body["report"]
    assert "1204" in body["report"]
    assert usage_ledger(tmp_path) == [
        {
            "step": "S02",
            "role": "builder",
            "input": 12480,
            "output": 3902,
            "cache_read": 96320,
            "cache_write": 4118,
            "reasoning": 1204,
            "cost": 0.0214,
        },
        {"step": "S02", "role": "builder", "final": True},
    ]


def test_hook_reports_usage_once_at_the_closing_turn_of_a_finished_slice(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test usage is reported once, at the finished slice's closing turn (R12, R14)."""
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: Done\n\nNotes:\n- Done.\n\n"
        "## S02: Two\n\nStatus: In progress\n\nNotes:\n- Closing turn.\n",
    )
    monkeypatch.chdir(tmp_path)
    usage = {
        "protocol": 1,
        "kind": "turn_end",
        "cwd": str(tmp_path),
        "final": False,
        "usage": FULL_USAGE,
    }
    assert run_hook(monkeypatch, json.dumps(usage)) == 0
    capsys.readouterr()
    assert main(["set-status", "S02", "Done"]) == 0
    capsys.readouterr()

    closing = {"protocol": 1, "kind": "turn_end", "cwd": str(tmp_path), "final": True}
    assert run_hook(monkeypatch, json.dumps(closing)) == 0
    body = json.loads(capsys.readouterr().out)
    assert "S02" in body["report"]

    assert run_hook(monkeypatch, json.dumps(closing)) == 0
    later = json.loads(capsys.readouterr().out)
    assert later == {"decision": "allow"}
    assert usage_ledger(tmp_path)[-1] == {"step": "build", "role": "builder", "final": True}


def test_hook_records_an_unreported_turn_without_inventing_zero(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)

    event = {"protocol": 1, "kind": "turn_end", "cwd": str(tmp_path), "final": False}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "inject"
    assert "[Loom] stage: build" in body["text"]
    assert usage_ledger(tmp_path) == [{"step": "S02", "role": "builder"}]


def test_hook_reports_a_missing_ledger_as_having_no_usage(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    write_backlog(
        tmp_path,
        "## S01: One\n\nStatus: In progress\n\nNotes:\n- Closing turn.\n",
    )
    monkeypatch.chdir(tmp_path)
    assert main(["set-status", "S01", "Done"]) == 0
    capsys.readouterr()
    event = {"protocol": 1, "kind": "turn_end", "cwd": str(tmp_path), "final": True}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body == {"decision": "allow", "report": "No usage recorded."}
    assert usage_ledger(tmp_path) == [{"step": "S01", "role": "builder", "final": True}]


def test_usage_prints_project_wide_totals_per_step_and_role(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test usage prints project wide totals per step and role (R12)."""
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    ledger = tmp_path / ".git" / "loom" / "usage.jsonl"
    ledger.parent.mkdir(parents=True)
    ledger.write_text(
        '{"step": "S01", "role": "builder", "input": 10, "output": 2}\n'
        '{"step": "S01", "role": "reviewer", "input": 20, "output": 3}\n'
        '{"step": "S02", "role": "builder", "input": 30, "output": 4}\n',
        encoding="utf-8",
    )

    assert main(["usage"]) == 0
    out = capsys.readouterr().out
    assert "step role" in out
    assert "S01  builder" in out
    assert "S01  reviewer" in out
    assert "S01  total" in out
    assert "S02  builder" in out
    assert "all  total" in out
    assert "n/a" in out


def test_usage_reports_no_usage_yet(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    assert main(["usage"]) == 0
    assert capsys.readouterr().out == "No usage recorded.\n"


def test_usage_record_logs_a_reviewer_session_against_the_active_slice(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test usage record logs a reviewer session against the active slice (R12)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)

    assert (
        main(
            [
                "usage-record",
                "--role",
                "reviewer",
                "input=10",
                "output=2",
                "cacheRead=30",
                "cacheWrite=0",
                "reasoning=4",
                "cost=0.5",
            ]
        )
        == 0
    )
    assert capsys.readouterr().out == ""
    assert usage_ledger(tmp_path) == [
        {
            "step": "S02",
            "role": "reviewer",
            "input": 10,
            "output": 2,
            "cache_read": 30,
            "cache_write": 0,
            "reasoning": 4,
            "cost": 0.5,
        }
    ]


def test_usage_record_accepts_json_and_an_explicit_step(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)

    assert (
        main(
            [
                "usage-record",
                "--step",
                "S02",
                "--json",
                '{"input": 10, "output": 2, "cacheRead": 30}',
            ]
        )
        == 0
    )
    assert capsys.readouterr().out == ""
    assert usage_ledger(tmp_path) == [
        {"step": "S02", "role": "reviewer", "input": 10, "output": 2, "cache_read": 30}
    ]


def test_usage_record_rejects_unusable_arguments(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)

    assert main(["usage-record", "unknown=1"]) == 2
    assert "unknown usage field 'unknown'" in capsys.readouterr().err

    assert main(["usage-record", "input=nope"]) == 2
    assert "input must be a non-negative integer" in capsys.readouterr().err

    assert main(["usage-record"]) == 2
    assert "usage-record requires usage fields" in capsys.readouterr().err


def turn_end_event(root: Path, *, final: bool = False) -> str:
    return json.dumps({"protocol": 1, "kind": "turn_end", "cwd": str(root), "final": final})


def test_hook_blocks_a_dirty_turn_end_with_the_tail_of_the_check_failure(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test a dirty turn end is blocked with the check failure tail (R9)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S01: One\n\nStatus: Done\n\n## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: True)
    monkeypatch.setattr(
        "loom.runtime._make_check",
        lambda project: (2, "first line\nmake: *** [check] Error 2"),
    )

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "make check" in body["reason"]
    assert "make: *** [check] Error 2" in body["reason"]


def test_hook_skips_make_check_when_the_working_tree_is_unchanged(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test an unchanged working tree skips running make check (R6)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: False)
    calls: list[object] = []

    def make_check(project: object) -> tuple[int, str]:
        calls.append(project)
        return (1, "must not run")

    monkeypatch.setattr("loom.runtime._make_check", make_check)

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "inject"
    assert "[Loom] stage: build" in body["text"]
    assert calls == []


def test_hook_skips_make_check_when_no_slice_is_in_progress(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: Todo\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: True)
    monkeypatch.setattr("loom.runtime._make_check", lambda project: (1, "must not run"))

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "inject"
    assert "[Loom] stage: build" in body["text"]
    assert "next: S02: Two" in body["text"]


def test_hook_injects_the_loom_stage_block_on_each_turn(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test the loom stage status block is injected on each turn (R13)."""
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: False)

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "inject"
    assert body["text"] == (
        "[Loom] stage: build | docs/requirements.md: Approved | "
        "docs/architecture.md: Approved | docs/backlog.md: Approved | next: none planned"
    )


def test_hook_hands_off_to_the_human_after_three_consecutive_check_failures(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test three consecutive check failures hand control to the human (R9)."""
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: True)
    monkeypatch.setattr("loom.runtime._make_check", lambda project: (1, "still failing"))

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    first = json.loads(capsys.readouterr().out)
    assert first["decision"] == "block"

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    second = json.loads(capsys.readouterr().out)
    assert second["decision"] == "block"

    assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
    third = json.loads(capsys.readouterr().out)
    assert third["decision"] == "inject"
    assert "[Loom] stage: build" in third["text"]
    assert "take over" in third["text"]
    assert "human" in third["text"]


def test_hook_resets_the_failure_counter_after_a_passing_check(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    make_project(tmp_path)
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._working_tree_changed", lambda project: True)
    results = iter([(1, "first failure"), (0, "ok"), (1, "later failure")])
    monkeypatch.setattr("loom.runtime._make_check", lambda project: next(results))

    decisions: list[str] = []
    for _ in range(3):
        assert run_hook(monkeypatch, turn_end_event(tmp_path)) == 0
        decisions.append(json.loads(capsys.readouterr().out)["decision"])
    assert decisions == ["block", "inject", "block"]


def test_hook_blocks_a_bash_commit_on_main_through_the_project_view(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test the runtime supplies the branch for main protection (R9)."""
    make_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._branch_at", lambda project, path: "main")
    event = {
        "protocol": 1,
        "kind": "tool_call",
        "cwd": str(tmp_path),
        "tool": "bash",
        "input": {"command": "git commit -m 'S08'"},
    }

    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body["decision"] == "block"
    assert "main" in body["reason"]


GIT_IDENTITY = ("-c", "user.email=loom@example.com", "-c", "user.name=Loom")


def git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, check=False)


def committed_project(root: Path) -> str:
    """A git project with `main`, a `slice/S01` branch, and one slice change."""

    make_project(root)
    (root / "docs/design").mkdir(parents=True, exist_ok=True)
    (root / "docs/design/usage.md").write_text("# Usage\n", encoding="utf-8")
    (root / "docs/backlog.md").write_text(
        "# Backlog\n\nStatus: Approved\n\n## S01: Demo slice\n\nStatus: Todo\n\n"
        "Acceptance criteria:\n- x\n",
        encoding="utf-8",
    )
    (root / "Makefile").write_text("check:\n\t@echo ok\ne2e:\n\t@echo ok\n", encoding="utf-8")
    assert git(root, "init", "-q", "-b", "main").returncode == 0
    assert git(root, "add", ".").returncode == 0
    assert git(root, *GIT_IDENTITY, "commit", "-qm", "base").returncode == 0
    assert git(root, "checkout", "-q", "-b", "slice/S01").returncode == 0
    (root / "module.py").write_text("x = 1\n", encoding="utf-8")
    (root / "loom").mkdir(exist_ok=True)
    (root / "loom/usage.py").write_text("y = 2\n", encoding="utf-8")
    assert git(root, "add", ".").returncode == 0
    assert git(root, *GIT_IDENTITY, "commit", "-qm", "work").returncode == 0
    return git(root, "rev-parse", "HEAD").stdout.strip()


def reviewer_script(root: Path, usage: object, text: str, exit_code: int = 0) -> Path:
    """A stand-in reviewer that reads the prompt stream and prints JSONL events."""

    script = root / "reviewer.py"
    events = [
        {"type": "turn_start"},
        {
            "type": "turn_end",
            "message": {
                "role": "assistant",
                "usage": usage,
                "content": [{"type": "text", "text": text}],
            },
        },
    ]
    script.write_text(
        "import json, sys\n"
        "prompt = sys.stdin.read()\n"
        "assert prompt\n"
        f"events = {events!r}\n"
        "for event in events:\n"
        "    print(json.dumps(event))\n"
        f"raise SystemExit({exit_code})\n",
        encoding="utf-8",
    )
    return script


def review_command(script: Path) -> str:
    return f"{sys.executable} {script}"


def passing_gate(monkeypatch) -> None:
    monkeypatch.setattr("loom.runtime._make_check", lambda project: (0, "ok"))
    monkeypatch.setattr("loom.runtime._make_e2e", lambda project: (0, "ok"))
    monkeypatch.setattr("loom.runtime._verify_gate", lambda project, slice_id: None)


REVIEW_USAGE = {
    "input": 1200,
    "output": 400,
    "cacheRead": 9000,
    "cacheWrite": 0,
    "reasoning": 150,
    "cost": {"total": 0},
}


def test_review_help_is_listed(capsys) -> None:
    assert main(["help"]) == 0
    assert "review" in capsys.readouterr().out


def test_review_writes_the_path_only_prompt_and_declared_inputs(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test the prompt names declared paths and reports its size (R8)."""

    commit = committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("LOOM_REVIEW_COMMAND", raising=False)
    passing_gate(monkeypatch)

    assert main(["review", "S01"]) == 0
    out, err = capsys.readouterr()
    assert "MISSING_CONTEXT: <path>" in out
    assert f"commit: {commit}" in out
    assert "declared inputs" in err
    assert str(tmp_path / "docs/design/usage.md") in err
    assert (tmp_path / ".git/loom/review-S01-prompt.md").is_file()
    assert (tmp_path / ".git/loom/s01.diff").is_file()
    assert "module.py" in (tmp_path / ".git/loom/s01.diff").read_text(encoding="utf-8")


def test_review_records_reviewer_usage_against_the_slice(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test reviewer token usage lands in the slice's step totals (R12)."""

    commit = committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("LOOM_REVIEW_COMMAND", raising=False)
    passing_gate(monkeypatch)
    script = reviewer_script(tmp_path, REVIEW_USAGE, "VERDICT: approved\n")

    assert main(["review", "S01", "--command", review_command(script)]) == 0
    out, err = capsys.readouterr()
    assert out.strip() == "VERDICT: approved"
    assert "reviewer" in err

    ledger = [
        json.loads(line)
        for line in (tmp_path / ".git/loom/usage.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    record = ledger[-1]
    assert (record["step"], record["role"]) == ("S01", "reviewer")
    assert (record["input"], record["output"], record["cache_read"]) == (1200, 400, 9000)
    assert record["reasoning"] == 150
    assert record["cost"] == 0

    cached = (tmp_path / ".git/loom/review-S01.md").read_text(encoding="utf-8")
    assert cached.startswith(f"commit: {commit}")
    assert "VERDICT: approved" in cached
    assert (tmp_path / ".git/loom/review-S01.jsonl").is_file()

    assert main(["usage"]) == 0
    assert "reviewer" in capsys.readouterr().out


def test_review_reuses_the_cached_review_for_the_same_commit(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test a resumed slice never re-reviews an unchanged commit (R14)."""

    commit = committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    path = tmp_path / ".git/loom/review-S01.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"commit: {commit}\n\nVERDICT: approved\n", encoding="utf-8")
    monkeypatch.setattr(
        "loom.runtime._review_gate", lambda project, slice_id: "the gate must not run"
    )

    assert main(["review", "S01"]) == 0
    out, err = capsys.readouterr()
    assert out == f"commit: {commit}\n\nVERDICT: approved\n"
    assert "cached" in err


def test_review_reruns_when_the_commit_moves(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test a cached review for another commit is never reused (R14)."""

    commit = committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("LOOM_REVIEW_COMMAND", raising=False)
    passing_gate(monkeypatch)
    path = tmp_path / ".git/loom/review-S01.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("commit: " + "f" * 40 + "\n\nVERDICT: approved\n", encoding="utf-8")
    script = reviewer_script(tmp_path, REVIEW_USAGE, "VERDICT: approved\n")

    assert main(["review", "S01", "--command", review_command(script)]) == 0
    assert path.read_text(encoding="utf-8").startswith(f"commit: {commit}")


def test_review_refuses_to_review_a_red_tree(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test a failing check stops the review before any model call (R6, R8)."""

    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._make_check", lambda project: (1, "boom: assertion failed"))
    script = reviewer_script(tmp_path, REVIEW_USAGE, "VERDICT: approved\n")

    assert main(["review", "S01", "--command", review_command(script)]) == 1
    err = capsys.readouterr().err
    assert "make check failed" in err
    assert "boom: assertion failed" in err
    assert not (tmp_path / ".git/loom/review-S01.md").exists()
    assert not (tmp_path / ".git/loom/usage.jsonl").exists()


def test_review_refuses_when_the_end_to_end_suite_fails(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._make_check", lambda project: (0, "ok"))
    monkeypatch.setattr("loom.runtime._make_e2e", lambda project: (1, "e2e broke"))
    script = reviewer_script(tmp_path, REVIEW_USAGE, "VERDICT: approved\n")

    assert main(["review", "S01", "--command", review_command(script)]) == 1
    err = capsys.readouterr().err
    assert "make e2e failed" in err
    assert "e2e broke" in err


def test_verify_gate_calls_verify_and_refuses_an_unproven_slice(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test the review gate really runs verify and refuses on its problems (R5, R14)."""

    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    called: list[str] = []

    class FakeResult:
        ok = False
        exit_code = 1
        problems = ("verify S01: no proving test for 'x'",)

    def fake(project, slice_id, **kwargs):
        called.append(slice_id)
        return FakeResult()

    monkeypatch.setattr("loom.runtime.verify_slice", fake)
    assert main(["review", "S01"]) == 1
    assert called == ["S01"]
    err = capsys.readouterr().err
    assert "loom verify failed" in err
    assert "no proving test" in err


def test_review_refuses_when_deterministic_verification_fails(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test a failing loom verify stops the review before any model call (R5, R6)."""

    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("LOOM_REVIEW_COMMAND", raising=False)
    monkeypatch.setattr("loom.runtime._make_check", lambda project: (0, "ok"))
    monkeypatch.setattr("loom.runtime._make_e2e", lambda project: (0, "ok"))
    monkeypatch.setattr(
        "loom.runtime._verify_gate", lambda project, slice_id: "loom verify failed for S01"
    )

    assert main(["review", "S01"]) == 1
    assert "loom verify failed for S01" in capsys.readouterr().err


def test_review_prompt_only_never_runs_the_reviewer(tmp_path: Path, monkeypatch, capsys) -> None:
    commit = committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("LOOM_REVIEW_COMMAND", "false")
    passing_gate(monkeypatch)

    assert main(["review", "S01", "--prompt"]) == 0
    out = capsys.readouterr().out
    assert f"commit: {commit}" in out
    assert not (tmp_path / ".git/loom/review-S01.jsonl").exists()
    assert not (tmp_path / ".git/loom/usage.jsonl").exists()


def test_review_reports_size_even_when_several_designs_are_touched(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test review reports a size and at most four declared files (R8)."""

    committed_project(tmp_path)
    (tmp_path / "loom/trace.py").write_text("z = 3\n", encoding="utf-8")
    (tmp_path / "docs/design/trace.md").write_text("# Trace\n", encoding="utf-8")
    assert git(tmp_path, "add", ".").returncode == 0
    assert git(tmp_path, *GIT_IDENTITY, "commit", "-qm", "touch trace").returncode == 0
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("LOOM_REVIEW_COMMAND", raising=False)
    passing_gate(monkeypatch)

    assert main(["review", "S01", "--prompt"]) == 0
    err = capsys.readouterr().err
    declarations = [line for line in err.splitlines() if line.startswith("[review]   ")]
    assert len(declarations) == 4
    assert sum(line.count("docs/design/") for line in declarations) == 1
    assert "characters" in err
    assert "declared inputs" in err


def test_review_runs_the_configured_environment_command(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test the reviewer command can come from the environment, not the core (R13)."""

    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)
    script = reviewer_script(tmp_path, REVIEW_USAGE, "VERDICT: approved\n")
    monkeypatch.setenv("LOOM_REVIEW_COMMAND", review_command(script))

    assert main(["review", "S01"]) == 0
    assert "VERDICT: approved" in capsys.readouterr().out


def test_review_reports_a_failing_reviewer_and_keeps_the_stream(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)
    script = reviewer_script(tmp_path, REVIEW_USAGE, "VERDICT: approved\n", exit_code=1)

    assert main(["review", "S01", "--command", review_command(script)]) == 1
    err = capsys.readouterr().err
    assert "reviewer exited 1" in err
    assert (tmp_path / ".git/loom/review-S01.jsonl").is_file()
    assert not (tmp_path / ".git/loom/review-S01.md").exists()


def test_review_reports_a_reviewer_that_produces_no_text(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)
    script = reviewer_script(tmp_path, REVIEW_USAGE, "")

    assert main(["review", "S01", "--command", review_command(script)]) == 1
    assert "produced no review text" in capsys.readouterr().err
    assert not (tmp_path / ".git/loom/review-S01.md").exists()


def test_review_rejects_unusable_reviewer_usage(tmp_path: Path, monkeypatch, capsys) -> None:
    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)
    script = reviewer_script(tmp_path, {"input": -1}, "VERDICT: approved\n")

    assert main(["review", "S01", "--command", review_command(script)]) == 1
    assert "usage is unusable" in capsys.readouterr().err


def test_review_reports_a_command_that_cannot_start(tmp_path: Path, monkeypatch, capsys) -> None:
    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)

    assert main(["review", "S01", "--command", str(tmp_path / "missing-binary")]) == 1
    assert "could not run" in capsys.readouterr().err


def test_review_rejects_an_empty_or_malformed_command(tmp_path: Path, monkeypatch, capsys) -> None:
    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)

    assert main(["review", "S01", "--command", "  "]) == 1
    assert "is empty" in capsys.readouterr().err
    assert main(["review", "S01", "--command", 'echo "unbalanced']) == 1
    assert "not a valid command line" in capsys.readouterr().err


def test_review_reports_the_slice_and_option_problems(tmp_path: Path, monkeypatch, capsys) -> None:
    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)

    assert main(["review"]) == 2
    assert "requires a slice id" in capsys.readouterr().err
    assert main(["review", "S01", "S02"]) == 2
    assert "exactly one slice id" in capsys.readouterr().err
    assert main(["review", "--bogus", "S01"]) == 2
    assert "unknown option" in capsys.readouterr().err
    assert main(["review", "S99"]) == 1
    assert "unknown slice" in capsys.readouterr().err
    assert main(["review", "S01", "--command"]) == 2
    assert "requires a reviewer command" in capsys.readouterr().err


def test_review_fails_without_a_main_branch(tmp_path: Path, monkeypatch, capsys) -> None:
    committed_project(tmp_path)
    assert git(tmp_path, "branch", "-m", "main", "trunk").returncode == 0
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)
    monkeypatch.delenv("LOOM_REVIEW_COMMAND", raising=False)

    assert main(["review", "S01"]) == 1
    assert "needs a main branch" in capsys.readouterr().err


def test_review_fails_without_any_commit(tmp_path: Path, monkeypatch, capsys) -> None:
    make_project(tmp_path)
    (tmp_path / "docs/backlog.md").write_text(
        "# Backlog\n\nStatus: Approved\n\n## S01: Demo slice\n\nStatus: Todo\n\n- x\n",
        encoding="utf-8",
    )
    assert git(tmp_path, "init", "-q", "-b", "main").returncode == 0
    monkeypatch.chdir(tmp_path)

    assert main(["review", "S01"]) == 1
    assert "at least one commit" in capsys.readouterr().err


def test_review_refuses_when_the_candidate_commit_moves_during_the_gate(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test a candidate that moves during the gate is never reviewed (R6, R8, R14)."""

    commit = committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("loom.runtime._make_e2e", lambda project: (0, "ok"))
    monkeypatch.setattr("loom.runtime._verify_gate", lambda project, slice_id: None)

    def moving_check(project):
        (project.root / "moved.txt").write_text("moved\n", encoding="utf-8")
        assert git(project.root, "add", "moved.txt").returncode == 0
        assert git(project.root, *GIT_IDENTITY, "commit", "-qm", "move").returncode == 0
        return 0, "ok"

    monkeypatch.setattr("loom.runtime._make_check", moving_check)

    assert main(["review", "S01", "--prompt"]) == 1
    err = capsys.readouterr().err
    assert "candidate commit" in err
    assert git(tmp_path, "rev-parse", "HEAD").stdout.strip() != commit
    assert not (tmp_path / ".git/loom/review-S01-prompt.md").exists()


def test_review_caches_only_the_candidate_commit_it_started_from(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test a review is keyed to the candidate commit, even if HEAD moves (R8, R14)."""

    commit = committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)
    script = tmp_path / "moving-reviewer.py"
    events = [
        {
            "type": "turn_end",
            "message": {
                "role": "assistant",
                "usage": REVIEW_USAGE,
                "content": [{"type": "text", "text": "VERDICT: approved"}],
            },
        }
    ]
    script.write_text(
        "import json, pathlib, subprocess, sys\n"
        "sys.stdin.read()\n"
        "pathlib.Path('review-moved.txt').write_text('moved')\n"
        "subprocess.run(['git', 'add', 'review-moved.txt'], check=True)\n"
        "subprocess.run(['git', '-c', 'user.name=Loom', '-c', 'user.email=loom@example.invalid',\n"
        "                'commit', '-qm', 'move'], check=True)\n"
        f"events = {events!r}\n"
        "for event in events:\n"
        "    print(json.dumps(event))\n",
        encoding="utf-8",
    )

    assert main(["review", "S01", "--command", review_command(script)]) == 0
    cached = (tmp_path / ".git/loom/review-S01.md").read_text(encoding="utf-8")
    moved = git(tmp_path, "rev-parse", "HEAD").stdout.strip()
    assert moved != commit
    assert cached.startswith(f"commit: {commit}")
    assert not cached.startswith(f"commit: {moved}")


def test_review_stops_and_names_missing_context_instead_of_caching(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test missing reviewer context stops the review and names the file (R14)."""

    committed_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    passing_gate(monkeypatch)
    text = "A long finding that must not be truncated.\n" + ("detail " * 400)
    text += "\nMISSING_CONTEXT: docs/design/undeclared.md\n"
    script = reviewer_script(tmp_path, REVIEW_USAGE, text)

    assert main(["review", "S01", "--command", review_command(script)]) == 1
    err = capsys.readouterr().err
    assert "docs/design/undeclared.md" in err
    assert "missing context" in err.lower()
    assert not (tmp_path / ".git/loom/review-S01.md").exists()


EXPLORE_USAGE = {
    "input": 2400,
    "output": 300,
    "cacheRead": 60000,
    "cacheWrite": 1000,
    "reasoning": 80,
    "cost": {"total": 0},
}


def fake_child(monkeypatch, *, text: str = "Found src/loom.py.", status: int = 0, usage=None):
    """A stand-in child session that records its argv and returns a bounded summary."""

    from loom.child import Result

    calls: list = []

    def run(argv, *, input, cwd, timeout=None):
        calls.append({"argv": argv, "input": input, "cwd": cwd, "timeout": timeout})
        stream = ""
        if usage is not None:
            stream = (
                '{"type": "turn_end", "message": {"role": "assistant", '
                f'"usage": {json.dumps(usage)}, '
                '"content": [{"type": "text", "text": "raw"}]}}\n'
            )
        return Result(status=status, stdout=stream + (text + "\n" if text else ""), stderr="")

    monkeypatch.setattr("loom.runtime.child_run", run)
    monkeypatch.setenv("LOOM_EXPLORE_COMMAND", "read-only-child --tools read,grep,find")
    return calls


# Assemble the status-line phrase so this guard file never writes it directly.
IN_PROGRESS = "In" + " progress"


def in_progress_project(root: Path) -> None:
    """A loom project with S01 In progress, so the explore gate is open."""

    make_project(root)
    (root / "docs/backlog.md").write_text(
        "# Backlog\n\nStatus: Approved\n\n## S01: Demo slice\n\n"
        f"Status: {IN_PROGRESS}\n\nAcceptance criteria:\n- x\n",
        encoding="utf-8",
    )


def test_explore_help_is_listed(capsys) -> None:
    assert main(["help"]) == 0
    assert "explore" in capsys.readouterr().out


def test_explore_refuses_while_no_slice_is_in_progress(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test explore refuses while no slice is In progress (R14)."""

    make_project(tmp_path)
    (tmp_path / "docs/backlog.md").write_text(
        "# Backlog\n\nStatus: Approved\n\n## S01: Demo slice\n\nStatus: Todo\n",
        encoding="utf-8",
    )
    monkeypatch.chdir(tmp_path)
    calls = fake_child(monkeypatch)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()

    assert main(["explore", "--", "echo", "hi"]) == 1
    assert "no slice is In progress" in capsys.readouterr().err
    assert calls == []


def test_explore_uses_the_read_only_child_command(tmp_path: Path, monkeypatch) -> None:
    """Test explore keeps the child read-only and without extensions (R14, R16)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    calls = fake_child(monkeypatch)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()

    assert main(["explore", "--", "Find the usage ledger writer"]) == 0
    assert len(calls) == 1
    argv = calls[0]["argv"]
    assert "read,grep,find" in argv
    assert "read-only-child" in argv
    assert calls[0]["input"].strip()


def test_explore_prints_the_summary_changed_by_nothing(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test the child summary is printed to stdout unchanged (R14)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    fake_child(monkeypatch, text="## Summary\n- ledger: loom/usage.py")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()

    assert main(["explore", "--", "where is the ledger"]) == 0
    out, err = capsys.readouterr()
    assert out == "## Summary\n- ledger: loom/usage.py\n"
    assert "read-only" in err


def test_explore_records_the_child_usage_under_the_slice_step(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test the child token usage lands in the slice step totals (R12)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    fake_child(monkeypatch, text="Summary.", usage=EXPLORE_USAGE)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()

    assert main(["explore", "--", "find the ledger"]) == 0
    ledger = [
        json.loads(line)
        for line in (tmp_path / ".git/loom/usage.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    record = ledger[-1]
    assert (record["step"], record["role"]) == ("S01", "explorer")
    assert (record["input"], record["output"], record["cache_read"]) == (2400, 300, 60000)

    assert main(["usage"]) == 0
    assert "explorer" in capsys.readouterr().out


def test_explore_passes_the_child_exit_status_through(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test explore keeps the child's exit status (R14)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    fake_child(monkeypatch, text="Summary.", status=7)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()

    assert main(["explore", "--", "find the ledger"]) == 7
    assert "Summary." in capsys.readouterr().out


def test_explore_accepts_the_configured_child_command(tmp_path: Path, monkeypatch) -> None:
    """Test a configured explore command replaces the read-only default (R16)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    calls = fake_child(monkeypatch)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("LOOM_EXPLORE_COMMAND", "explore-child")

    assert main(["explore", "--", "find"]) == 0
    assert calls[0]["argv"] == ["explore-child"]


def test_explore_refuses_to_nest_inside_an_explore_child(
    tmp_path: Path, monkeypatch, capsys
) -> None:
    """Test an explore child cannot start another explore (R14)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)
    calls = fake_child(monkeypatch)
    monkeypatch.setattr("loom.runtime._within_explore", lambda project: True)

    assert main(["explore", "--", "find"]) == 1
    assert "already inside" in capsys.readouterr().err
    assert calls == []


def test_explore_reports_a_child_that_could_not_run(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test a child that cannot start is reported, never a crash (R16)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)

    def run(argv, *, input, cwd, timeout=None):
        from loom.child import Result

        return Result(status=127, stdout="", stderr="", problem="could not run: missing")

    monkeypatch.setattr("loom.runtime.child_run", run)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    (tmp_path / "home").mkdir()
    monkeypatch.setenv("LOOM_EXPLORE_COMMAND", "read-only-child")

    assert main(["explore", "--", "x"]) == 1
    assert "could not run" in capsys.readouterr().err


def test_explore_requires_a_bounded_prompt(tmp_path: Path, monkeypatch, capsys) -> None:
    """Test explore rejects an empty prompt and unparseable options (R14)."""

    in_progress_project(tmp_path)
    monkeypatch.chdir(tmp_path)

    assert main(["explore", "--"]) == 2
    assert "requires a bounded prompt" in capsys.readouterr().err
    assert main(["explore", "find"]) == 2
    assert "--" in capsys.readouterr().err
