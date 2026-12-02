# 0002: One versioned JSON protocol between harnesses and core

Status: Accepted

## Context

Each coding-agent harness exposes a different hook API (typed events in pi,
stdin/exit-code hooks in Claude Code, plugin callbacks in opencode). Rules
must behave identically across harnesses (R16).

## Decision

Adapters communicate with `scripts/loom.py hook` via a versioned JSON
protocol (`protocol: 1`): one event object on stdin, one decision object
(`allow`, `block`, `transform`, `inject`, plus optional human-only `report`)
on stdout, always exiting 0. Recorded native payload fixtures pin every event
kind per harness.

## Consequences

- Adding a new harness touches only `adapters/<harness>/` and its fixtures.
- Core code contains zero harness names or harness-specific branches.
- Version mismatches fail loudly instead of silently misinterpreting events.
