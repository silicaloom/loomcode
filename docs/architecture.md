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

The workflow has five human-triggered stages: `spec`, `design`, `build`,
`fix`, and `release`. Slice selection is folded into `build`, which begins by
selecting and confirming exactly one backlog slice and marking it `In
progress`; there is no separate `slice` stage or command.

## Terminology: slice delivery vs release

- **Slice delivery** (`loom deliver Snn`, R20): the per-slice pre-merge path.
  It pushes the slice branch, opens or reuses one pull request, waits for the
  required CI checks, squash-merges into `main`, deletes the slice branch,
  and fast-forwards the local checkout. It does not cut a version.
- **Release** (the `release` stage, R11): the versioned release cut. It
  updates `CHANGELOG.md`, archives completed slices into
  `docs/backlog/vX.Y.Z.md`, tags an annotated `vX.Y.Z`, generates the release
  report, and stops for human acceptance. Archiving leaves `docs/backlog.md`
  as a new, empty `Draft` backlog for the next version; archived slices keep
  serving their requirements through the archive-aware `trace`.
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
| `loom/project.py` | `find(start)`, `Project.file(path)`, `Project.settings()`, `Project.gated()`, `Project.status(path)`, `Project.status_or_none(path)`, `Project.approve()`, `Project.attempted_status(tool, input)`, `Project.stage()` | `.loom` parsing and validation, gated document paths, status-line parsing and rewriting |
| `loom/backlog.py` | `Slice`, `slices(project)`, `archived_slices(project)`, `next_slice(project)`, `set_status(project, id, status)`, `notes_naming(project, id)`, `problems(project)`, `archive(project, version)` | Slice section parsing, status validation, single-`In progress` invariant, `Notes:` validation, note carry-forward, release archiving, the empty `Draft` backlog |
| `loom/trace.py` | `build(project)`, `problems(trace)`, `report(trace)` | Extracting `R<n>` from requirements (FR and NFR), current and archived backlog criteria `(R<n>)`, and test markers `(R<n>)`; archive-aware trace input |
| `loom/stages.py` | `stage_names()`, `get(name)`, `render(name, request)`, `prerequisite_problem(project, name)`, `prompt_problems(root)` | Stage frontmatter, line budgets, package-root substitution, prerequisite gate mapping |
| `loom/usage.py` | `active_step(project)`, `pin_step(project, step)`, `unpin_step(project)`, `report_once(project, key)`, `append(project, record)`, `steps(project)`, `total(sources)`, `format_table(steps)`, `format_summary(steps)`, `context_summary(steps)` | `.git/loom/usage.jsonl` persistence, separated token fields, `n/a` rendering, turns and mean-context-per-turn budget columns, step boundaries, one-shot finished-slice pinning, one report per step |
| `loom/child.py` | `run(argv, *, input, cwd, timeout)`, `summary(stream)`, `usage_objects(stream)`, `messages_end(text, *, characters, lines)` | The bounded child-session boundary: spawning one sub-session, reading only its final summary, extracting one usage object per completed response, and hard character/line limits |
| `loom/protocol.py` | `PROTOCOL_VERSION`, `decode_event(text)`, `Decision`, `encode(decision)` | Event schema, tool normalization (`edit`, `write`, `bash`), validation errors, JSON serialization |
| `loom/rules.py` | `decide(event, view) -> Decision` | Approval matching, gated-document write protection, `main`/force-push protection, stop-guard logic. Pure: no I/O, no harness, no clock |
| `loom/verify.py` | `verify_slice(project, slice_id, *, test_commit=None)`, `record_test_commit(project, slice_id, commit)`, `format_verdicts(verdicts)` | Temporary git worktree replay of the test commit (slice's own tests must fail) and `HEAD` (must pass), per-criterion verdicts, deletion/skip, lint-rule, and coverage-floor anti-weakening, the `.git/loom/verify` test-commit marker |
| `loom/review.py` | `build_prompt(project, slice_id)`, `saved_review(project, slice_id, commit)`, `save_review(...)` | Four-path read-only review set assembly, path-only prompts, commit-keyed caching under `.git/loom/review-Snn.md`, input-size reporting |
| `loom/deliver.py` | `deliver_slice(project, slice_id)` | Approved-review gate, PR creation/reuse, required-check watch, squash merge, branch cleanup, local `main` fast-forward, failure reporting |
| `loom/runtime.py` | `main(argv)` — `config`, `gate`, `stage`, `next`, `set-status`, `archive`, `status`, `trace`, `usage`, `usage-record`, `budget`, `explore`, `hook`, `verify`, `review`, `deliver` | CLI dispatch, filesystem and git I/O, state under `.git/loom/` |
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
- `loom/child.py` depends only on the standard library, never on `runtime`,
  any other core module, or a harness.
- `loom/verify.py` and `loom/review.py` depend on `project`, `backlog`, and
  `trace` (and `review` on `child`), never on `runtime`.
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
     passes, no test was deleted/skipped/loosened, no lint rule or coverage
     floor was lowered, and `loom trace` binds every `(R<n>)` criterion to a
     passing test. See [design/verify.md](design/verify.md).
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

### Gated-document write protection

Gated-document write protection is reopen-first. When a gated document is
`Approved`, an agent `edit` or `write` that would leave it `Approved` is
blocked with a reason naming the document and asking the agent to reopen it
to `Draft` first. An edit or write that leaves the document `Draft` is
allowed, and editing a document already `Draft` is unchanged. Reopening is
never approval: the standalone interactive human approval remains the only
path from `Draft` to `Approved`. Core writes that maintain the approved
backlog (`loom set-status` and `loom archive`) are not agent edits and are
not blocked.

## Context Budget and the Child-Session Boundary

On this repository a slice spends ~98% of its tokens on cache-read context and
<1% on output, so cost is driven by turn count and per-turn context size, not
by tool schemas (R12, R14). Two mechanisms keep that visible and bounded:

- **Budget accounting.** `loom/usage.py` adds `turns` and `mean_ctx` (mean of
  `input + cache_read + cache_write` per turn) to every step and role row. The
  mean counts only context classes every turn reported and stays `n/a` when a
  class is unreported, so it is never an estimate. `loom budget` and the
  `make check` `budget` target print a per-step regression line offline, and
  it never fails a build on cost.
- **Child sessions.** `loom/child.py` is the single boundary both `loom review`
  and `loom explore` sit behind: it spawns one child, reads one usage object
  per completed response, and returns only the child's final summary. Raw tool
  output from the child never reaches the main context. `loom explore` feeds a
  fixed read-only prompt to a bounded child (`read,grep,find` only, no
  extensions), refuses while no slice is `In progress`, refuses to nest, prints
  only the final summary, and passes the child's exit status through. `loom
  review` reuses the same boundary but keys its result to a commit and never
  truncates findings, so a review is reproduced verbatim.

The core never names a harness: the explore and review child commands come
from `LOOM_EXPLORE_COMMAND` / `LOOM_REVIEW_COMMAND`, which the adapter documents
(R16). The declared discovery surface prefers `grep` and `find` over shell
`glob`; the pi project settings add them to the default `read,bash,edit,write`
tool set.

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
  reviews, stop-guard counter, the per-slice red test commit); never committed
  and never injected into agent context.
