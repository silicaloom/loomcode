"""Shared bounded child-session runner for review and explore (S15, R14, R16)."""

from __future__ import annotations

import json
import sys

from loom.child import messages_end, run, summary, usage_objects


def event(kind: str, **fields: object) -> str:
    return json.dumps({"type": kind, **fields})


def text_events(*responses: str, usage: object = None) -> str:
    """A JSONL event stream with one text response per turn, as a harness emits."""

    lines = [event("turn_start")]
    for response in responses:
        message: dict[str, object] = {
            "role": "assistant",
            "content": [{"type": "text", "text": response}],
        }
        if usage is not None:
            message["usage"] = usage
        lines.append(event("turn_end", message=message))
    lines.append(event("agent_end", messages=[]))
    return "\n".join(lines)


def test_summary_returns_the_last_text_response_only() -> None:
    """Test only the final child response reaches the caller (R14)."""

    stream = text_events("reading files", "reading more files", "## Summary\nDone.")
    assert summary(stream) == "## Summary\nDone."


def test_summary_ignores_unparseable_stream_diagnostics() -> None:
    """Test diagnostics on the child stream never abort the summary (R14)."""

    stream = "debug: connecting\n" + text_events("Summary.") + "\npartial{"
    assert summary(stream) == "Summary."


def test_summary_uses_the_final_session_messages_when_no_turn_reports_text() -> None:
    """Test the final session messages still reach the caller (R14)."""

    stream = event(
        "agent_end",
        messages=[
            {"role": "user", "content": "explore"},
            {"role": "assistant", "content": [{"type": "text", "text": "Final summary."}]},
        ],
    )
    assert summary(stream) == "Final summary."


def test_summary_of_plain_text_is_the_text_itself() -> None:
    """Test a harness that prints plain text is passed through unchanged (R16)."""

    assert summary("A plain text summary\n") == "A plain text summary"


def test_summary_of_an_empty_stream_is_empty() -> None:
    assert summary("") == ""
    assert summary("\n \n") == ""


def test_summary_never_returns_raw_tool_output() -> None:
    """Test tool result bodies never leak into the caller's context (R14)."""

    stream = "\n".join(
        [
            event("tool_result", content="RAW: entire file body"),
            event(
                "turn_end",
                message={
                    "role": "assistant",
                    "content": [{"type": "text", "text": "Located two files."}],
                },
            ),
        ]
    )
    assert summary(stream) == "Located two files."


def test_usage_objects_reads_one_usage_per_finished_turn() -> None:
    """Test usage is read per finished response, never from partial fragments (R12)."""

    usage = {"input": 100, "output": 10, "cacheRead": 500, "cacheWrite": 0}
    stream = "\n".join(
        [
            event("message_update", usage={"input": 5}),
            text_events("one", "two", usage=usage),
        ]
    )
    assert usage_objects(stream) == [usage, usage]


def test_messages_end_is_bounded_by_characters_and_lines() -> None:
    """Test the returned child output keeps a hard character and line bound (R14)."""

    full = "\n".join(f"line {number}" for number in range(40))
    bounded_lines = messages_end(full, lines=5).splitlines()
    assert len(bounded_lines) == 5
    assert bounded_lines[-1] == "line 39"
    assert len(messages_end("x" * 5000, characters=200)) <= 200
    assert messages_end("short", characters=200, lines=5) == "short"


def test_run_spawns_the_command_and_returns_its_stream_and_status() -> None:
    """Test the shared runner spawns one bounded child and returns its stream (R14)."""

    result = run(
        [sys.executable, "-c", "import sys; sys.stdin.read(); print('Summary.')"],
        input="prompt",
        cwd=".",
    )
    assert result.status == 0
    assert result.text == "Summary.\n"
    assert result.summary == "Summary."


def test_run_reports_a_child_that_cannot_start() -> None:
    """Test a missing child command is reported, never raised (R16)."""

    result = run(["/nonexistent/binary"], input="", cwd=".")
    assert result.status == 127
    assert "could not run" in result.problem


def test_run_reports_a_child_that_exceeds_its_bound() -> None:
    """Test a child that exceeds the bound is reported with its timeout (R14)."""

    result = run([sys.executable, "-c", "import time; time.sleep(5)"], input="", cwd=".", timeout=1)
    assert "did not finish" in result.problem
