# Architecture

Status: Approved

How `loom` is built. What it must do is in
[requirements.md](requirements.md). Decisions that are costly to reverse
are recorded in `docs/adr/`. This document holds what spans modules;
module-internal design lives in `docs/design/<module>.md`.

## Overview

`loom` separates four concerns that must not blend into each other:

| Part | Responsibility | Form |
|---|---|---|
| Stage prompts (`stages/`) | Judgment: clarifying questions, design, TDD implementation, defect triage, release notes | Markdown, injected by commands |
| Core (`loom/`, `scripts/loom.py`) | Deterministic logic: config, gates, backlog, traceability, protocol rules, usage ledger, red-before-green verification, review prompt assembly | Python 3, standard library only |
| Adapters (`adapters/<harness>/`) | Translation: native events to the protocol, decisions back to the harness, commands, and running the independent reviewer | The harness's own language |
| Templates (`templates/`) | Starter files and the standalone vendored document checker | Markdown, JSON, Python |

Events flow in one direction: a harness emits a native event, its adapter
translates it into **one protocol event** and invokes `scripts/loom.py hook`,
the core inspects the project's plain-text files and prints **one protocol
decision**, and the adapter surfaces that decision natively. The core never
imports, names, detects, or guesses a harness.

## Terminology: slice delivery vs release

- **Slice delivery** (`loom deliver Snn`, R20): the per-slice pre-merge path.
  It pushes the slice branch, opens or reuses one pull request, waits for the
  required CI checks, squash-merges into `main`, deletes the slice branch,
  and fast-forwards the local checkout. It does not cut a version.
- **Release** (the `release` stage, R11): the versioned release cut. It
  updates `CHANGELOG.md`, archives completed slices, tags an annotated
  `vX.Y.Z`, and stops for human acceptance.
- **Release report**: the human-approved `docs/releases/vX.Y.Z.md` artifact
  produced by a release. It maps requirements to results and proving tests;
  it is not a pull-request delivery log.

## Stack

| Concern | Choice | Why |
|---|---|---|
| Core language | Python 3, standard library only | Runs with zero install step on macOS, Linux, and CI (R17, ADR 0001) |
| Core entry | `scripts/loom.py`, one subcommand per capability | Shared deterministic surface for adapters, prompts, and CI |
| First adapter | TypeScript pi package (`adapters/pi/`) | Loaded natively by pi with no extra runtime packages (R13, ADR 0002) |
| Harness seam | Versioned JSON protocol (`protocol: 1`) | Thin adapters; workflow rules live and are tested once (R16, ADR 0002) |
| Build & review model | Warm-session red-before-green TDD + deterministic verification + 1 fresh read-only reviewer | Eliminates multi-subagent cold-start latency while preserving independent pre-merge review (R5, R8, R14, ADR 0003) |
| Slice delivery | `loom deliver` after an approved review and green required checks | One automated path to `main` without a separate human review per slice (R8, R20) |
| Dev tooling | `pytest`, `ruff`, `node --test`, via `Makefile` | Fast offline checks; zero runtime dependencies (R15) |
| CI | GitHub Actions, required jobs `check` and `e2e` | Same entry points locally and in CI (R6, R15) |

## Modules

Each module exposes a small public interface and hides its implementation
behind it (R19). Tests exercise modules through their public interfaces.

| Module | Public Interface | Hides |
|---|---|---|
| `loom/project.py` | `find(start)`, `Project.settings()`, `Project.gated()`, `Project.status(path)`, `Project.status_or_none(path)`, `Project.approve()`, `Project.attempted_status(tool, input)`, `Project.stage()` | `.loom` parsing and validation, gated document paths, status-line parsing and rewriting |
| `loom/backlog.py` | `Slice`, `slices(project)`, `next_slice(project)`, `set_status(project, id, status)`, `notes_naming(project, id)`, `problems(project)`, `archive(project, version)` | Slice section parsing, status validation, single-`In progress` invariant, `Notes:` validation, note carry-forward, release archiving |
| `loom/trace.py` | `build(project)`, `problems(trace)`, `report(trace)` | Extracting `R<n>` from requirements (FR and NFR), backlog criteria `(R<n>)`, and test markers `(R<n>)` |
| `loom/stages.py` | `stage_names()`, `get(name)`, `render(name, request)`, `prerequisite_problem(project, name)`, `prompt_problems(root)` | Stage frontmatter, line budgets, package-root substitution, prerequisite gate mapping |
| `loom/usage.py` | `active_step(project)`, `pin_step(project, step)`, `append(project, record)`, `steps(project)`, `format_table(steps)` | `.git/loom/usage.jsonl` persistence, separated token fields, `n/a` rendering, step boundaries, finished-slice pinning |
| `loom/protocol.py` | `PROTOCOL_VERSION`, `decode_event(text)`, `Decision`, `encode(decision)` | Event schema, tool normalization (`edit`, `write`, `bash`), validation errors, JSON serialization |
| `loom/rules.py` | `decide(event, view) -> Decision` | Approval matching, gated-document write protection, `main`/force-push protection, stop-guard logic. Pure: no I/O, no harness, no clock |
| `loom/verify.py` | `verify_slice(project, slice_id)` | Temporary git worktree replay of test commit (must fail), `HEAD` run (must pass), anti-weakening test/config diff check |
| `loom/review.py` | `build_prompt(project, slice_id)`, `saved_review(project, slice_id, commit)`, `save_review(...)` | Four-path read-only review set assembly, path-only prompts, commit-keyed caching under `.git/loom/review-Snn.md`, input-size reporting |
| `loom/deliver.py` | `deliver_slice(project, slice_id)` | Approved-review gate, PR creation/reuse, required-check watch, squash merge, branch cleanup, local `main` fast-forward, failure reporting |
| `loom/runtime.py` | `main(argv)` — `config`, `gate`, `stage`, `next`, `set-status`, `archive`, `status`, `trace`, `usage`, `usage-record`, `hook`, `verify`, `review`, `deliver` | CLI dispatch, filesystem and git I/O, state under `.git/loom/` |
| `templates/check-docs.py` | `check(root)`, `main(argv)` | Standalone vendored document check (`--version`) runnable with no plugin installed (ADR 0004) |

### Dependency direction

Enforced by a structure test (R19):

- `loom/protocol.py` depends only on the Python standard library.
- `loom/rules.py` depends only on `loom/protocol.py` and a read-only view.
- `loom/project.py` and `loom/backlog.py` depend on the standard library
  (and `project` where needed), never on `runtime`, `verify`, or `review`.
  `loom/trace.py` depends on `project` and `backlog`, never on `runtime`,
  `verify`, or `review`.
- `loom/stages.py` depends on `project` and the standard library, never on
  `runtime`, `verify`, or `review`.
- `loom/usage.py` depends on `project`, `backlog`, and the standard library,
  never on `runtime`, `verify`, or `review`.
- `loom/verify.py` and `loom/review.py` depend on `project`, `backlog`, and
  `trace`, never on `runtime`.
- `loom/deliver.py` depends on `project`, `backlog`, and `review`, never on
  `runtime` or any harness adapter.
- `loom/runtime.py` wires all modules together.
- Nothing under `loom/` imports or mentions any harness name.

## Execution Model: Warm-Session TDD + One Independent Reviewer

A prior prototype split every slice across four separate agent roles (test
author, implementer, verifier, reviewer), resulting in 84 minutes of wall
clock and 8 agent runs for a single slice (ADR 0003). `loom` replaces that
serial handoff chain with two roles and deterministic tooling:

1. **Builder (main agent, single warm session):**
   - Writes failing tests covering every acceptance criterion of the slice
     and commits them as the slice's red test commit.
   - Implements the production code in the same context (no cold-start
     re-reading, no blind-API mismatch).
   - Fixes failing checks in batches and runs `make check` / `make e2e` once
     per batch.
2. **Deterministic Verification (`loom verify Snn` — zero model calls):**
   - Confirms the slice's test commit fails in a temporary worktree, `HEAD`
     passes, no test was deleted/skipped/loosened, and `loom trace` binds
     every `(R<n>)` criterion to a passing test.
3. **Independent Reviewer (one fresh read-only context spawned by the adapter):**
   - Reads only four declared paths: the slice diff, the slice backlog
     section, `docs/architecture.md`, and the touched module design document
     (when present). Prompts carry paths, never file contents.
   - Audits whether tests genuinely prove the criteria (catching weak or
     proxy assertions), whether scope stayed within criteria, and whether the
     code honors the architecture.
   - Returns `VERDICT` (`approved` or `changes_requested`) with blocking and
     minor findings. Cached under `.git/loom/review-Snn.md` keyed by commit
     SHA so a resumed slice never re-reviews an unchanged commit (R14).
4. **Slice delivery (`loom deliver Snn` — after an approved review and green CI):**
   - Refuses unless the cached review for `HEAD` is approved, `make check`
     and `make e2e` pass, the working tree is clean, and the current branch is
     a feature branch.
   - Pushes the slice branch, opens or reuses a PR whose description accounts
     for every blocking finding, waits for the required CI checks, squash-merges
     into `main`, deletes the slice branch, and fast-forwards local `main`.
   - A failed check, conflict, or unapproved review leaves the PR unmerged and
     reports the failure. It never force-pushes or bypasses required checks;
     the human-only gates for requirements, design/backlog, and release
     acceptance remain (R9, R20).

## Protocol

See [protocol.md](protocol.md) for the complete `protocol: 1` specification
and event/decision tables. Adapters translate native events to protocol JSON
on stdin and surface decisions (`allow`, `block`, `transform`, `inject`, plus
human-only `report`) back to the harness.

## Quality & Verification Surface

- `make check` runs: format check (`ruff format --check`), lint (`ruff check`),
  unit tests (`pytest tests/unit`) with an **85% coverage floor** measured
  over in-process Python code (`loom/` and `templates/check-docs.py`, per
  ADR 0006), adapter unit tests (`node --test`), `scripts/check-docs.py`, and
  (from S06 onward) `loom trace`.
- `make e2e` runs end-to-end tests (`pytest tests/e2e`), which also prove
  the thin CLI entry points (`scripts/loom.py` and `scripts/check-docs.py`).
- All checks run offline with zero model calls and zero network access (R15).

## Project Contract

A repository adopting `loom` stores its plain-text state at fixed paths
(R18):

- `.loom` — settings (`language`, `ci`, `stop-after-slice`)
- `docs/requirements.md` — gated (`Status: Draft` / `Approved`)
- `docs/architecture.md` — gated
- `docs/backlog.md` — gated
- `docs/adr/`, `docs/design/` — architectural decisions and module designs
- `docs/backlog/vX.Y.Z.md` — archived slices per release
- `docs/releases/vX.Y.Z.md` — gated release report per release
- `CHANGELOG.md` — release history
- `scripts/check-docs.py` — vendored standalone document checker
- `.git/loom/` — local ephemeral state (usage ledger, active-step pin, cached
  reviews, stop-guard counter); never committed and never injected into agent
  context.
