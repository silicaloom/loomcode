from __future__ import annotations

import io
import json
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
    write_backlog(tmp_path, "## S02: Two\n\nStatus: In progress\n")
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
    monkeypatch.chdir(tmp_path)
    event = {"protocol": 1, "kind": "turn_end", "cwd": str(tmp_path), "final": True}
    assert run_hook(monkeypatch, json.dumps(event)) == 0
    body = json.loads(capsys.readouterr().out)
    assert body == {"decision": "allow", "report": "No usage recorded."}
    assert usage_ledger(tmp_path) == [{"step": "build", "role": "builder", "final": True}]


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
