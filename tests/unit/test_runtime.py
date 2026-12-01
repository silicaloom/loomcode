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
    assert "gate <document>" in capsys.readouterr().out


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
    make_project(tmp_path, architecture="Draft")
    monkeypatch.chdir(tmp_path)
    assert main(["status"]) == 0
    assert capsys.readouterr().out.splitlines() == [
        "stage: design",
        "gate docs/requirements.md: Approved",
        "gate docs/architecture.md: Draft",
        "gate docs/backlog.md: Approved",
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
        "text": "Approved: docs/requirements.md, docs/backlog.md",
    }
    for path in ("docs/requirements.md", "docs/backlog.md"):
        assert "Status: Approved" in (tmp_path / path).read_text(encoding="utf-8")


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
