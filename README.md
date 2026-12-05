# loomcode

`loom` is a harness-agnostic workflow plugin for coding agents that keeps the
human in charge of *what* gets built and makes automated tests the proof that
it was built. The human approves the requirements, the design, and the
release report; agents draft the documents, write failing tests before code,
and implement each slice with an independent read-only review before merge. v1
ships the pi integration and reports what every step cost in tokens (input,
output, cache read, and cache write kept apart).

- What it must do: [docs/requirements.md](docs/requirements.md)
- How it is built: [docs/architecture.md](docs/architecture.md)
- The harness seam: [docs/protocol.md](docs/protocol.md)
- Decisions that are costly to reverse: [docs/adr/](docs/adr/)
- What is left to build: [docs/backlog.md](docs/backlog.md)

## Development

All checks run offline with zero model calls. The core uses only the Python
3 standard library; `pytest`, `pytest-cov`, and `ruff` are development-only
tooling, and the pi adapter tests run under `node --test`:

```sh
uv venv .venv
uv pip install --python .venv/bin/python -r requirements-dev.txt
make check
make e2e
```

## Usage reporting

Every turn is recorded under `.git/loom/usage.jsonl` with input, output,
cache-read, cache-write, reasoning, and cost kept apart, plus a per-step context
budget (turn count and mean context per turn). The final turn of a step prints
that step's table to the human only; it never enters agent context. Use the
summary command for project-wide totals by step and role, `budget` for the
per-step context regression line, and record a spawned review session
explicitly (the `review` command below does this for you):

```sh
python3 scripts/loom.py usage
python3 scripts/loom.py budget     # a per-slice context-cost regression line
python3 scripts/loom.py usage-record --role reviewer input=1200 output=300
```

## Bounded exploration

Context cost, not schema count, drives a slice, so raw discovery belongs in a
child session whose result reaches the main context only as its final summary.
`explore` runs a bounded read-only child (no slice needs to be selected beyond
the one `In progress`) and records its usage under the slice step:

```sh
python3 scripts/loom.py explore -- "where is the usage ledger writer"
```

It refuses while no slice is `In progress`, keeps the child read-only and
without extensions, refuses to nest, prints only the child's final summary, and
passes its exit status through. The child command comes from
`LOOM_EXPLORE_COMMAND`; the pi adapter's `/loom:explore` command does this for
you.

## Independent review

`review` assembles the path-only prompt for one slice, refuses while the
deterministic gate is red, runs the configured reviewer, caches the review
under `.git/loom/review-Snn.md` keyed by commit, and records the reviewer's
token usage against the slice step. With no command configured it prints the
prompt so you can pipe it to any harness:

```sh
python3 scripts/loom.py review S08            # print the prompt only
python3 scripts/loom.py review S08 --fresh    # ignore the commit cache
LOOM_REVIEW_COMMAND="pi --mode json --no-session -ne --tools read" \
  python3 scripts/loom.py review S08          # run the reviewer and record usage
```

The reviewer's event stream is kept at `.git/loom/review-Snn.jsonl`, so the
recorded usage is read from what the harness reported, never estimated. The
pi adapter's `/loom:review Snn` command runs the same core review with its
fresh read-only reviewer command and hands the findings back to the session.

## Slice delivery

After the independent review is approved, `deliver` pushes the slice branch,
opens or reuses one pull request, watches the required checks, squash-merges,
deletes the slice branch, and fast-forwards local `main`. The build stage runs
it as its final step, so a completed slice reaches `main` without a separate
human merge. It refuses unless the cached review is approved (or the only
commits after it are backlog bookkeeping), `make check` and `make e2e` pass,
the working tree is clean, and the current branch is a feature branch:

```sh
python3 scripts/loom.py deliver S08
```

A failed required check, merge conflict, or unapproved review stops delivery
and reports the failure without merging. Delivery never force-pushes or
bypasses required checks, and the human-only gates for requirements, design,
backlog, and release acceptance still apply.

## Backlog progress


The backlog is the progress record. `next` prints the next slice and the
notes left by the most recently completed slice (plus earlier notes that name
the next slice), and `set-status` enforces the single-`In progress` invariant
and requires a `Notes:` subsection before a slice can be marked `Done`.
`note` appends those notes as a core write, so an approved backlog does not
have to be reopened to `Draft` for the build stage's completion notes:

```sh
python3 scripts/loom.py status
python3 scripts/loom.py next
python3 scripts/loom.py note S05 "Next (S06): reuse the backlog parser."
python3 scripts/loom.py set-status S05 Done
```

## Requirement traceability

Every requirement is numbered, every acceptance criterion ends with the
`(R<n>)` marker it serves, and every test docstring carries the same marker.
`loom trace` fails naming a requirement no slice serves, a criterion without a
marker or without a proving test once its slice is `Done` or `In progress`,
and a test that names a requirement the documents do not state. It prints the
requirement-to-tests report when everything is consistent, and `make check`
runs it offline with zero model calls:

```sh
python3 scripts/loom.py trace
```

## Workflow stages

The five human-triggered stages are pi commands that inject the matching prompt
from `stages/`. The core checks each stage's prerequisite gates first and
stops, naming the closed gate and the prior stage, when an earlier stage is
not approved. Free text after the command is appended to the prompt:

```text
/loom:spec                 clarify and approve user-visible requirements
/loom:design               architecture and the vertical-slice backlog
/loom:build                select and confirm one slice, red-before-green TDD, one review, deliver
/loom:fix                  triage issues into prioritized fix slices
/loom:release              changelog, archive, tag, and release report
/loom:explore              bounded read-only exploration; keeps only the summary
/loom:review               one fresh read-only review for a slice, cached by commit
```

The same rendering is available without the adapter, which keeps the stage
contract testable offline:

```sh
python3 scripts/loom.py stage spec "focus on the login flow"
```

## Guardrails

The hooks protect `main` and the quality bar without asking the agent to
remember them. Direct commits to `main`, pushes to `main`, and any force push
are blocked; commits and pushes on feature branches are allowed, including
when `cd`, `git -C`, `git switch -c`, or `git checkout` earlier in the same
shell command selects the branch. While a slice is `In progress`, a finished
turn with a changed working tree runs `make check`: a failure blocks the turn
with the tail of the output, and after three consecutive failures the agent is
asked to hand control back to the human. A clean working tree skips the check.
Each turn also receives the current `[Loom]` stage status block.

## Self-hosting

This repository runs its own workflow. `.loom` holds the project settings and
`.pi/settings.json` loads the adapter from the working tree (`../adapters/pi`,
relative to `.pi/`) once pi trusts the project, so `/loom:status`, `/loom:
explore`, and the `input`/`tool_call`/`turn_end` hooks are active here without
reinstalling the package, including human-only step usage reports. The same
settings add `grep` and `find` to the default `read,bash,edit,write` tool set,
so discovery prefers structured search over shell globbing. Hooks in any
directory without a `.loom` marker return `allow` immediately, keeping the
package inert in repositories that have not adopted `loom`.

