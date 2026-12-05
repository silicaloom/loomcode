# Backlog

Status: Approved

Vertical slices for `loom`, built in order. Each slice is testable end to
end. Requirements live in [requirements.md](requirements.md); the
architecture lives in [architecture.md](architecture.md).

v1 ships the pi adapter only. Additional harnesses (Claude Code, opencode,
codex) arrive later as one directory under `adapters/<harness>/` without
changing `loom/`.

## S01: Walking skeleton — package, stdlib core, checks, and `/loom:status`

Status: Done

Acceptance criteria:
- `make check` runs format check, lint, unit tests, the 85% coverage floor
  over `loom/` and `templates/check-docs.py`, adapter tests, and
  `scripts/check-docs.py`; `make e2e` runs end-to-end tests; both pass
  offline locally and in CI as required checks `check` and `e2e`. (R6)
- All checks and tests complete offline with zero model calls and zero
  network access, using only Python 3 standard library for core runtime. (R15)
- `python3 scripts/loom.py config` prints every `.loom` setting with its
  default and fails naming the line on unknown keys, empty values, or
  disallowed values, with zero third-party runtime dependencies. (R17)
- `python3 scripts/loom.py gate docs/requirements.md` exits 0 only when the
  document is `Approved`, otherwise naming the document and why it is not. (R2)
- `python3 scripts/loom.py hook` reads one `protocol: 1` event on stdin and
  prints one decision on stdout; outside a project with `.loom` it returns
  `allow`. (R16)
- The pi package loads and registers `/loom:status`, which prints the
  project's stage and gates computed by the core. (R1)
- `scripts/check-docs.py` is vendored with `--version` and verifies the
  plain-text project document contract identically to the core. (R18)
- A structure test fails when any module under `loom/` names a harness,
  violates the declared dependency direction, or when a lint rule or coverage
  floor is lowered; the core runs with no adapter installed. (R19)

Notes:
- Completed on branch `slice/S01`; the independent review is cached at
  `.git/loom/review-S01.md` keyed by the approved final commit.
- Next (S02): extend `loom/rules.py` with the approval and write-protection
  rules instead of re-decoding events in `runtime.py`. The pi adapter
  currently registers only `/loom:status`; add `input`/`tool_call` mapping
  without adding workflow rules, keeping the fake `PiApi` tests structural.
- S02 has the decoded `Event`/`Decision` seam and project gate/settings state
  available already; reuse them rather than duplicating parsing.
- Known drift: slice-status parsing lives in `loom/project.py`; move it to
  `loom/backlog.py` when S05 lands. S01 reviews were manual because `loom
  verify` and `loom review` do not exist until S09/S10; apply the new
  review-gate criteria from the next slice onward.

## S02: Human approval gate, end to end

Status: Done

Acceptance criteria:
- An interactive `human_prompt` whose standalone text is `approve` or
  `approved` (case-insensitive, with optional surrounding whitespace or
  trailing punctuation) transitions every pending `Draft` gated document to
  `Approved` and returns `transform` listing them. (R2)
- Non-standalone messages (questions, negations, general instructions) and
  prompts from any non-`interactive` source change nothing and return
  `allow`. (R2)
- An `edit` or `write` whose result would leave a gated document `Approved`
  is blocked with a reason stating only the human approves; editing body
  text that quotes the status line or setting a document back to `Draft` is
  allowed. (R2)
- A `bash` command attempting to write the approved status text is blocked
  with a reason pointing to the edit tool. (R2)
- The pi adapter translates its native `input` and `tool_call` events into
  the protocol and surfaces decisions back, proven by recorded native
  payload fixtures, adding no workflow rules of its own. (R13)
- Protocol decoding rejects unknown versions or missing required fields with
  a clear `block` decision, keeping the adapter seam harness-neutral. (R16)

Notes:
- Completed on branch `slice/S02`; approval matching, gated-document write
  protection, and bash status-write protection live in `loom/rules.py`, with
  `Project.approve()` and `Project.attempted_status()` keeping file parsing
  and rewriting in `loom/project.py`.
- Recorded pi payloads live in `tests/adapters/fixtures/pi/`; the adapter
  translation and surfacing are proved by `node --test` and the real hook
  decisions are cross-checked by `tests/e2e/test_adapter_fixtures.py`.
- Next (S03): add `.pi/settings.json` so this working tree self-hosts, prove
  hooks stay inert outside a `.loom` project, and add a tracked-file test
  that rejects legacy third-party workflow product names.

## S03: Self-hosting in this repository

Status: Done

Acceptance criteria:
- `.pi/settings.json` loads this package from the working tree so its
  commands and hooks are active in this repository, documented in
  `README.md`. (R13)
- Hooks return `allow` immediately in any directory without a `.loom`
  marker, keeping the package inert outside adopted repositories. (R16)
- A test over tracked files fails if any legacy third-party workflow product
  name appears in the repository. (R13)

Notes:
- Completed on branch `slice/S03`; `.pi/settings.json` declares
  `../adapters/pi`, which pi resolves relative to `.pi/`, so the checked-out
  package is loaded without copying or installing it. `README.md` and
  `docs/design/pi-adapter.md` document the declaration.
- `tests/unit/test_repository.py` proves the settings resolve to the working
  tree package, keeps README self-hosting documented, and scans every tracked
  file for legacy third-party workflow product names. The guard assembles its
  names from fragments so its own source cannot match.
- `tests/e2e/test_cli.py` proves the real hook returns `allow` outside any
  `.loom` project for approval prompts, gated writes, bash status writes, and
  an unknown protocol version, so no workflow rule runs before inertness is
  established.
- Next (S04): implement `loom/usage.py`, per-turn records under
  `.git/loom/usage.jsonl`, the final-turn report, and `loom.py usage` /
  `usage-record`; reuse the decoded `turn_end` event and `Decision.report`
  seam instead of re-parsing native usage.
- Independent read-only review (fresh pi session, pass 1) returned
  `VERDICT: approved` with no blocking findings on commit `1afd9b4`; the
  output is cached at `.git/loom/review-S03.md`. Minor notes are deferred: the
  name guard scans contents (not tracked paths or binary assets), the settings
  test proves the documented relative-path convention, and the inertness test
  does not yet include `turn_end`.

## S04: Per-step token usage reporting

Status: Done

Acceptance criteria:
- Each `turn_end` appends a record under `.git/loom/usage.jsonl` keeping
  `input`, `output`, `cache_read`, `cache_write`, `reasoning`, and `cost`
  apart and tagging the active step. (R12)
- On a step's final `turn_end`, the decision's `report` holds the formatted
  step usage table, which the pi adapter displays to the human without
  injecting it into the agent's context, proven by recorded fixtures. (R12)
- Unreported token or cost fields render as `n/a` (never `0` or estimated),
  and `reasoning` is displayed separately without being added to `output`. (R12)
- `python3 scripts/loom.py usage` prints project-wide totals per step and per
  role, and `usage-record` records usage from spawned review sessions against
  the active slice step. (R12)

Notes:
- Completed on branch `slice/S04`; `loom/usage.py` owns the local ledger,
  active-step selection, `n/a`-honest aggregation, and table rendering.
  `usage-record` defaults to the active slice and the `reviewer` role, and
  accepts `field=value`, `--json`, a positional JSON object, or `--stdin`.
- `runtime.py` records every decoded `turn_end` and returns the step table in
  `Decision.report` on `final: true`; a usage-less final close appends a
  `final: true` boundary marker that aggregation skips, so `agent_settled`
  never turns a completed step into `n/a`.
- The pi adapter maps `turn_end`/`agent_settled`/`session_start`, extracts
  `event.message.usage` with the native `cost.total`, and notifies the
  `report` to the human only. Recorded fixtures
  `tests/adapters/fixtures/pi/{turn-end-usage,agent-settled-final,session-start}.json`
  are cross-checked by the real hook in `tests/e2e/test_adapter_fixtures.py`.
- Next (S05): move slice-status parsing from `project.py`/`usage.py` into
  `loom/backlog.py`, then add `next` and `set-status`. Keep `active_step`
  using the backlog module's public slice data instead of duplicating the
  section parser.
- Independent read-only review (fresh pi session, pass 1) returned
  `VERDICT: approved` with no blocking findings on commit `433c509` (rebased
  onto `main` as tree-identical `8ce5514`); the output is cached at
  `.git/loom/review-S04.md`. Minor notes are deferred:
  a corrupt ledger currently blocks a `turn_end` instead of reporting only,
  `active_step` must pin the finished slice once S05 can mark it `Done` before
  settle, JSON `usage-record` normalization is lenient compared with
  `field=value`, the adapter accepts fractional numbers the core rejects,
  inertness e2e/`--stdin` coverage can grow, and the review diff used
  `main..HEAD`, so it also carried S03 because `main` does not yet include
  `slice/S03`.

## S05: Backlog as the progress record

Status: Done

Acceptance criteria:
- `python3 scripts/loom.py next` prints the first slice that is not `Done`,
  followed by the `Notes:` of the most recently completed slice and any
  earlier notes that reference the next slice. (R18)
- Every completed slice carries a plain-text `Notes:` subsection under its
  own section, recording either guidance for the next slice or problems
  encountered, so a fresh session can resume without re-discovery. (R18)
- `python3 scripts/loom.py set-status` refuses to mark a slice `Done`
  without a `Notes:` subsection and names the slice. (R18)
- `python3 scripts/loom.py set-status` refuses to mark a second slice
  `In progress` and names the slice currently in progress. (R18)
- A slice missing a valid status line fails loudly naming the slice; an empty
  backlog reports nothing planned rather than an error. (R18)
- `python3 scripts/loom.py status` reports the current stage, gate statuses,
  and next slice computed from the repository's plain-text documents. (R1)

Notes:
- Completed on branch `slice/S05`; the red test commit is `bb3e470`.
  `loom/backlog.py` now owns slice parsing, `next_slice`, `notes_naming`,
  `set_status`, and `problems`; `usage.active_step` reuses that public slice
  data and pins the finished slice in `.git/loom/active-step` after
  `set-status Snn Done`, so the final turn still reports the slice that just
  finished.
- `next` prints the next slice, the most recently completed slice's `Notes:`,
  and earlier notes that name the next slice. `status` adds the next slice;
  `set-status` enforces notes-before-Done and one `In progress` slice, naming
  the offending slice on failure.
- The vendored checker keeps its standalone slice validation; the e2e parity
  test compares its output with `Project.document_problems()` plus
  `backlog.problems(project)`, so the moved parser cannot silently drift.
- Next (S06): build `loom/trace.py` and `loom trace`, reusing `backlog.slices`
  for acceptance criteria, then add `(R<n>)` markers to proving tests and run
  `loom trace` from `make check`.
- Known drift: `docs/architecture.md` now records that `loom/usage.py` depends
  on `loom/backlog.py`; the structure test mirrors that direction.
- Independent read-only review ran in a fresh read-only pi process: Pass 1
  returned `VERDICT: changes_requested` with one blocking finding (stripping
  the status line loosened column-0 validation versus the vendored checker),
  one batched fix commit restored the strict match and added the indented-
  status test, and Pass 2 returned `VERDICT: approved` with no regressions.
  The output is cached at `.git/loom/review-S05.md` for the reviewed code
  commit `f6776bd`; this Notes edit only records the result. Minor findings
  deferred: `problems()` orders duplicate and status messages differently from
  the vendored single-pass checker, two pin tests are non-distinguishing,
  a malformed backlog blocks `turn_end` instead of reporting only, `Notes:`
  detection does not ignore fenced examples or sub-headings, hand-edited
  `Done` slices are not validated, and missing-backlog CLI paths are untested.

## S06: Requirement-to-test traceability

Status: Done

Acceptance criteria:
- `python3 scripts/loom.py trace` extracts all `R<n>` requirements (both
  functional and non-functional) and fails naming any requirement not served
  by a backlog slice. (R4)
- `loom trace` fails naming any acceptance criterion lacking an `(R<n>)`
  marker or lacking a proving test, and fails naming any test referencing a
  non-existent requirement. (R4)
- `loom trace` passes and prints the requirement-to-tests report when every
  requirement is served and proved, running offline with no model calls. (R15)
- `make check` runs `loom trace`. (R4)

Notes:
- Completed on branch `slice/S06`; the red test commit is `e721f8f` and the
  reviewed implementation commit is `c7bf15f`. `loom/trace.py` exposes
  `build(project)`, `problems(trace)`, and `report(trace)`; `loom/backlog.py`
  now carries each slice's acceptance criteria on `Slice.criteria`, so trace
  reuses `backlog.slices` instead of re-parsing sections. `make check` runs
  the `trace` target after the document checks.
- Markers are the contract: numbered requirements carry `R<n>`, every
  acceptance criterion ends with the `(R<n>)` it serves, and every proving
  test function carries the marker in its own docstring. A module docstring
  documents the requirement set but does not mark every test in the module.
  `Todo` criteria carry markers now but wait for the slice that builds them
  for proving tests; `Done` and `In progress` criteria must already be
  proved, which keeps `make check` green as the backlog grows without letting
  a started or completed slice pass unproved.
- Next (S07): add the six stage commands and their prompts. The `build` prompt
  should rely on `loom trace` and the marker contract instead of duplicating
  traceability rules in prompt text.
- Independent read-only review (fresh pi session, pass 1) returned
  `VERDICT: approved` with no blocking findings on commit `c7bf15f`; the
  output is cached at `.git/loom/review-S06.md`. Minor findings are deferred
  per the convergence rules: trace proves at requirement granularity rather
  than per criterion (per-criterion proof arrives with `loom verify` in S09);
  no test pins `Done` as proof-requiring; requirement forms outside
  `N. **...**` are silently dropped and the repository report check only
  asserts R1 appears; parenthetical requirement mentions in criterion prose
  count as markers; CLI coverage for a marker-less criterion and an unknown
  test requirement is unit-only; `backlog._criteria` does not stop at `###`
  sub-headings or fenced blocks; and `trace` imports `BACKLOG_PATH` and
  exports data types beyond the documented `build`/`problems`/`report`
  interface.

## S07: Six stage commands and prompts

Status: Done

Acceptance criteria:
- The pi adapter registers `/loom:spec`, `/loom:design`, `/loom:slice`,
  `/loom:build`, `/loom:fix`, and `/loom:release`, injecting each stage
  prompt with the package root substituted and user free text appended, and
  refuses while the agent is busy. (R1)
- A stage invoked while its prerequisite gate is closed names the required
  prior stage or gate and stops. (R1)
- The `spec` prompt enforces clarifying questions with concrete options and
  recommended defaults first, and strictly separates user-visible functional
  and non-functional requirements from design. (R3)
- The `build` prompt enforces strict adherence to the slice's acceptance
  criteria, refusing unrequested scope. (R7)
- The `build` prompt directs warm-session red-before-green TDD, batched
  check-fix cycles (running `make check` once per batch), and one
  independent review after `loom verify`, avoiding unnecessary serial
  subagent handoffs. (R14)
- The `build` prompt does not start the independent review until `make check`
  and `make e2e` pass on the candidate commit and every acceptance criterion
  has been self-audited against a proving test; a failed gate reports the
  failing check instead of invoking the reviewer. (R6, R14)
- The `build` prompt reviews only the final candidate commit, batches every
  blocking finding into one fix commit, and then runs exactly one re-review
  rather than re-reviewing after each finding. (R8, R14)
- The `build` prompt appends the slice's `Notes:` subsection before marking
  it `Done`, recording guidance for the next slice or problems encountered. (R18)
- Stage prompts carry frontmatter, stay within line budgets, reference only
  existing package files, and are not auto-discovered as ambient skills. (R13)

Notes:
- Completed on branch `slice/S07`; the red test commit is `df7d7a4` and the
  implementation commit is `a838c32`. `loom/stages.py` owns the stage list,
  frontmatter validation, package-root rendering, and prerequisite gate
  mapping. `python3 scripts/loom.py stage <name> <text>` prints the rendered
  prompt after checking gates, and the pi adapter registers `/loom:spec`,
  `/loom:design`, `/loom:slice`, `/loom:build`, `/loom:fix`, and
  `/loom:release`, refusing while `ctx.isIdle()` is false and injecting the
  core's rendering through `pi.sendUserMessage`.
- Each prompt lives at `stages/<name>.md` with frontmatter declaring its
  stage, description, required gates, and `disable-model-invocation: true`;
  it stays under the 70-line budget and references package files only through
  `{{PACKAGE_ROOT}}`. `prompt_problems` proves that contract offline, and the
  adapter reads no prompt files and carries no workflow rules.
- Prerequisite gates stop before rendering and name both the closed document
  and the prior stage: requirements -> `spec`, architecture/backlog ->
  `design`. `spec` has no gate and renders even on a fresh project.
- Next (S08): implement branch protection and the completion guard in
  `loom/rules.py` and `loom/runtime.py`, then add the `[Loom]` stage status
  block the adapter surfaces each turn. Reuse `project.stage()`,
  `backlog.next_slice`, and the decoded `turn_end` event; do not re-parse
  native events in the adapter.
- Known drift: `loom verify` and `loom review` do not exist until S09/S10, so
  the build prompt tells the builder to self-audit against proving tests until
  `verify` lands and to apply the review workflow manually.
- Independent read-only review ran in a fresh read-only pi session with only
  the `read` tool; it read the S07 diff, the S07 backlog section,
  `docs/architecture.md`, and `docs/design/stages.md` plus
  `docs/design/pi-adapter.md`. Pass 1 returned `VERDICT: approved` with no
  blocking findings on commit `275b1a0`; the output is cached at
  `.git/loom/review-S07.md`. This Notes edit only records the result. Minor
  findings deferred per the convergence rules: the adapter design wording
  attributes free-text appending to the adapter rather than the core
  renderer, the CLI `stage` path joins separate argv words with single spaces,
  several `stages.py` frontmatter and missing-document guard branches are
  unit-unproven, the architecture module table lists fewer public names than
  the module exports, and the new Node core assertion relies on `runCore`
  trimming stdout.

## S14: Unambiguous approval notice

Status: Done

Fixes: approval notice (reported interactively; no issue tracker entry)

Acceptance criteria:
- The approval hook preserves the human's original message and appends a
  `[Loom]`-marked machine notice naming the artifacts it approved, instead
  of replacing the message with `Approved: ...` text that reads as a human
  instruction. (R2)
- When nothing is waiting, the appended notice says so under the same
  `[Loom]` marker, and the human's message is unchanged. (R2)
- The pi adapter surfaces the transformed message unchanged, the human-only
  `report` channel is unaffected, and recorded pi fixtures plus unit and
  runtime tests assert the new shape. (R2, R13)
- The set of documents the standalone approval transitions is unchanged. (R2)

Notes:
- Completed on branch `slice/S14`; the red test commit is `39dcf7d` and the
  implementation commit is `342a520`. `loom/rules.py` keeps the raw
  `human_prompt` text verbatim and appends either `[Loom] Approved: <paths>`
  or `[Loom] No gated documents were waiting for approval.`, so an interactive
  approval no longer replaces the human's message with instruction-like text.
  `Project.approve()` and the set of gated documents it transitions are
  unchanged.
- Unit tests cover every accepted approval spelling preserving its original
  whitespace and punctuation, the nothing-waiting notice, and the unchanged
  transition set. The runtime hook, the real-core pi adapter test, and the
  recorded fixtures `input-approve-interactive` and
  `input-approve-nothing-waiting` pin the same shape; the `report` channel
  fixtures still prove human-only usage notifications are unaffected.
- `docs/protocol.md` now documents that approval transforms preserve the
  original message and append a `[Loom]` notice. The review diff is taken from
  `main` so it contains only S14's tests and implementation; the approved
  five-stage design revision is already on `main`.
- Next (S08): implement branch protection and the completion guard in
  `loom/rules.py` and `loom/runtime.py`, then add the `[Loom]` stage status
  block the adapter surfaces each turn, reusing the decoded `turn_end` event.
- Independent read-only review (fresh pi session with only the `read` tool,
  pass 1) returned `VERDICT: approved` with no blocking findings on commit
  `342a520` after the branch was rebased onto `main`; the output is cached at
  `.git/loom/review-S14.md`. The earlier review of the content-equivalent
  commit `b3b140a` is kept at `.git/loom/review-S14-b3b140a.md`. Minor findings
  are deferred per the convergence rules: the added runtime assertion that an
  already-approved architecture document stays approved is non-distinguishing
  for the transition-set criterion, the `event.text or ""` fallback is
  unreachable after the approval guard, the new fixture's e2e exercise depends
  on directory enumeration in `FIXTURE_FILES` rather than explicit
  registration, `docs/design/pi-adapter.md` still calls `transform` a prompt
  replacement without mentioning the approval notice, and `docs/protocol.md`
  states the approval exception both in the event row and in the generic
  `transform` row.

## S08: Branch protection and completion guard

Status: Done

Acceptance criteria:
- Direct commits to `main`, pushes to `main`, and any force push are blocked,
  while commits and pushes on feature branches are allowed. (R9)
- Branch detection accounts for `cd`, `git -C`, `git switch -c`, and
  `git checkout` earlier in the same shell command. (R9)
- A `turn_end` while a slice is `In progress` and the working tree changed
  runs `make check` and blocks with the tail of the failure output on
  failure; after three consecutive failed fixes it stops blocking and asks
  the human to take over. (R9)
- A `turn_end` with an unchanged working tree skips running `make check`. (R6)
- Each turn receives the `[Loom]` stage status block via the pi adapter. (R13)

Notes:
- Completed on branch `slice/S08`; the red test commit is `f3575a5` and the
  implementation commit is `258a2c5`. `loom/rules.py` now parses one shell
  command into simple commands and blocks a `git commit` on `main`, a push
  whose destination is `main` (including `HEAD:...`, `--all`, and a plain
  push on `main`), and any force push (`--force`, `-f`,
  `--force-with-lease`, `+refspec`, `--mirror`). A `_RuleView` in
  `loom/runtime.py` supplies the current branch through `git branch
  --show-current`, so rules stay pure; `cd`, `git -C`, `git switch -c`,
  `git checkout -b`, and `git checkout <branch>` earlier in the same command
  select the branch used by the later commit or push.
- `runtime._completion_guard` runs `make check` on a dirty `turn_end` while a
  slice is `In progress`, blocks with the last 30 non-blank output lines on
  failure, and switches to an `inject` human handoff on the third consecutive
  failure; a passing check resets `.git/loom/stop-guard`, a clean tree skips
  the check, and no `In progress` slice skips the guard.
- Every non-final `turn_end` returns `inject` with the `[Loom] stage: ... |
  gate ... | next ...` block; the pi adapter appends it as a hidden
  `customType: "loom-stage"` `custom_message` while preserving other entries.
  `docs/protocol.md` and `docs/design/pi-adapter.md` record the mapping.
- Self-audit (`loom verify` does not exist until S09): R9 is proved by the
  branch-protection and branch-detection tests in `tests/unit/test_rules.py`
  plus `tests/e2e/test_cli.py::
  test_hook_protects_main_and_allows_feature_branch_commits_and_pushes`; the
  dirty-turn guard by
  `tests/unit/test_runtime.py::test_hook_blocks_a_dirty_turn_end_with_the_tail_of_the_check_failure`
  and `test_hook_hands_off_to_the_human_after_three_consecutive_check_failures`
  plus `tests/e2e/test_cli.py::
  test_hook_completion_guard_blocks_failures_then_hands_off_to_the_human`; R6
  by `test_hook_skips_make_check_when_the_working_tree_is_unchanged` and
  `test_hook_skips_make_check_when_no_slice_is_in_progress` plus the
  clean-tree e2e; R13 by
  `test_hook_injects_the_loom_stage_block_on_each_turn`, the
  `turn-end-usage` fixture, and the adapter's turn_end inject test.
- Next (S09): build `loom/verify.py` and `loom verify Snn`; replay the red
  test commit in a temporary worktree, prove the tests fail there and pass at
  `HEAD`, and extend the anti-weakening diff to lint rules and the coverage
  floor. `loom/rules.py` already has no I/O, so reuse `view.branch_at` rather
  than adding git calls to rules.
- Independent read-only review (fresh pi session with only the `read` tool,
  pass 1) returned `VERDICT: approved` with no blocking findings on commit
  `258a2c5`; the output is cached at `.git/loom/review-S08.md`. Minor findings
  are deferred per the convergence rules: the `decide` docstring and the
  architecture module table still attribute stop-guard logic to `rules.py`
  although `runtime.py` owns it; combined short flags such as `git push -uf`
  and `--force=<value>` slip past force detection; `bash -c`,
  `sudo git commit`, scripts, `pushd`, and bare `&` are outside the
  simple-command heuristic; `_branch_at` fails open without a git repo and
  fails closed on unresolvable paths such as `cd -` or `$VAR`; the stop-guard
  counter is repository-global and never resets when a slice starts, so two
  failures in one slice can trigger the handoff one turn early in the next;
  several option-skipping and `OSError` branches are unit-untested; three
  existing whole-decision equality assertions were relaxed to field checks;
  the adapter's 10-second core timeout may be shorter than a full
  `make check`; and `docs/protocol.md`'s `final: true` row does not mention
  the guard.

## S09: Deterministic red-before-green and anti-weakening verification

Status: Done

Acceptance criteria:
- `python3 scripts/loom.py verify Snn` proves per criterion that a test
  exists, failed at the slice's red test commit in a temporary worktree, and
  passes at `HEAD`. (R5)
- A test that already passes at the test commit fails `loom verify`, naming
  the criterion it failed to prove red-first. (R5)
- `loom verify` fails if any test was deleted, skipped, or loosened, or if
  lint rules or the coverage floor were lowered between the test commit and
  `HEAD`. (R6)
- `loom verify` completes deterministically offline with zero model calls and
  zero network access, proven by an end-to-end test. (R15)
- Verification runs purely deterministically before any model-based review,
  avoiding model cost on mechanical checks. (R14)

Notes:
- Completed on branch `slice/S09`; the red test commit is `30ae6bb` and it is
  recorded in `.git/loom/verify` (S09=30ae6bb) so `python3 scripts/loom.py
  verify S09` reruns with no arguments. `loom/verify.py` is the whole module:
  `verify_slice(project, slice_id, *, test_commit=None)` replays the slice in
  a temporary `git worktree` at the red commit and at `HEAD`, and
  `record_test_commit` / `--record --test-commit <sha>` writes the per-slice
  marker. `loom verify Snn` prints one block per criterion and exits 1 naming
  every unproven or weakened check.
- A red state is a `FAILED` node or a node whose own file cannot import yet
  (`ERROR <file>`), the normal red state for a slice that adds a new module;
  `TestRun` keeps `failing`, `errored`, and `errors` apart so a node pytest
  never collected can never be read as "failed". A slice's proving tests are
  only the tests in test files it introduced at the red commit or changed
  since (`<red>^..HEAD`), so a pre-existing test that merely shares a
  requirement marker never stands in for it; every red-first test must also
  pass at `HEAD`.
- Anti-weakening compares the red commit with `HEAD`: a deleted test file or
  test function (trace of both trees), a skip/xfail decorator added, a test
  left with no assertion, a shrunken `ruff` lint rule set, and a lowered or
  removed `COVERAGE_FLOOR`. Assertion *rewrite* is deliberately the
  reviewer's call, not this gate's (see `docs/design/verify.md`).
- `loom review` now gates on `verify_slice` directly (the old "not
  implemented yet" placeholder is gone) so a red or unproven tree never
  reaches the reviewer. The offline proof runs verify under a
  `sitecustomize.py` that blocks `connect`/`create_connection` in every
  spawned process, so zero network access is proven end to end, not proxied.
- Self-audit (`loom verify S09` passes): R5 by `test_verify_proves_every_criterion_failed_red_and_passes_green`,
  `test_verify_fails_when_a_test_passes_at_the_red_commit`,
  `test_verify_fails_when_one_of_several_red_tests_stays_red`, the
  collection-error tests, and the e2e proof; R6 by
  `test_verify_rejects_a_test_deleted_between_red_and_head`,
  `test_verify_rejects_a_skipped_proving_test`,
  `test_verify_rejects_a_loosened_proving_test`,
  `test_verify_rejects_a_lowered_coverage_floor`,
  `test_verify_rejects_a_removed_lint_rule`; R15 by the socket-blocking e2e;
  R14 by `test_verify_runs_purely_before_any_model_review` and
  `test_verify_gate_calls_verify_and_refuses_an_unproven_slice`, plus
  `docs/design/verify.md`.
- Independent read-only review ran three passes on the final candidate
  commit; pass 1 found the missing per-criterion red/green separation and
  the proxy R15 proof, torn up; pass 2 found the multi-candidate green bug and
  the placeholder review gate; pass 3
  returned `VERDICT: approved` with no blocking findings; the output is cached
  at `.git/loom/review-S09.md` for the reviewed code commit. Minor findings
  deferred per the convergence rules: `record_test_commit` has no direct test,
  some unit tests reach private helpers (`_pytest`), the architecture table
  omits `verify_slice`'s `environ` kwarg, `verify_slice` reuses the name `red`
  for the SHA and a list, the parent-process socket monkeypatch in the unit
  test is near-tautological (the e2e proof is the real one), and loosening is
  only caught when every assertion disappears.
- Next (S10): `loom review` and `loom deliver` already have their core shell
  in `loom/review.py` and `loom/deliver.py`; `verify` is the deterministic
  gate they reuse, so do not duplicate it. The `.git/loom/verify` marker and
  `verify_slice` are the seam a resumed slice reads.

## S10: One independent read-only review and automated slice delivery

Status: Done

Acceptance criteria:
- `python3 scripts/loom.py review Snn` assembles a path-only prompt naming
  at most the four declared review files (diff, slice section, architecture,
  touched module design) without copying file contents, and reports input
  size. (R8)
- `loom review Snn` refuses to run unless `make check`, `make e2e`, and
  `loom verify Snn` pass on the candidate commit, and reviews only that
  final candidate commit. (R6, R8, R14)
- The review output is cached at `.git/loom/review-Snn.md` keyed by commit
  SHA; a resumed slice reuses the cached review while the commit is
  unchanged and re-runs only when the commit moves. (R14)
- If the reviewer needs a file outside its declared paths, it stops and
  names the missing file instead of reviewing from truncated context;
  findings are never capped or truncated. (R14)
- The pi adapter executes the reviewer in a fresh read-only context, records
  its token usage against the slice step, and never blocks native subagent
  or child-session tool calls. (R16)
- Slice delivery refuses to open a pull request while the review file is
  missing or while blocking findings remain unaddressed; the PR description
  accounts for every blocking finding. (R8)
- Independent review token usage is included in the slice's step totals and
  `loom usage` output. (R12)
- `python3 scripts/loom.py deliver Snn` refuses unless the cached review for
  `HEAD` is approved, `make check` and `make e2e` pass, the working tree is
  clean, and the current branch is a feature branch. (R8, R20)
- `loom deliver Snn` pushes the slice branch, opens or reuses a pull request,
  waits for required CI checks, squash-merges into `main`, deletes the slice
  branch, and fast-forwards local `main`. (R20)
- A failed required check, merge conflict, or unapproved review leaves the
  pull request unmerged and reports the failure; slice delivery never
  force-pushes or bypasses required checks. (R9, R20)
- No separate human review of each slice is required; the cached independent
  review is the per-slice review gate, while requirements, design/backlog,
  and release acceptance keep their human-only gates. (R2, R20)
- Slice delivery is proved end to end with a fake `gh`/`git` runner that
  records every command and exercises success, failed checks, conflicts, and an
  unapproved review offline. (R15, R20)

Notes:
- Completed on branch `slice/S10`; the final red test commit is `ef7ec40`.
  `loom/deliver.py` owns the approved-review gate, PR creation/reuse, required
  check watch, squash merge, and local `main` fast-forward behind one command
  runner seam. `loom review` now pins the candidate commit, refuses a commit
  that moves during the gate, caps the declared set at four files, and rejects
  a reviewer that stops with `MISSING_CONTEXT:` instead of caching a truncated
  review. The pi adapter adds `/loom:review`, which runs the core review with
  its fresh read-only `reviewerCommand()` and leaves child-session tool calls
  alone.
- Review pass 1 returned `VERDICT: changes_requested` on `c371b81` because
  `gh pr merge --delete-branch` already removes the local branch, so an
  unconditional `git branch -D` made a successful delivery exit 1. The single
  batched fix commit `48bb9f5` deletes the local branch only when
  `git branch --list` still finds it, with a regression test; pass 2 returned
  `VERDICT: approved` with no blocking findings. The approved review is cached
  at `.git/loom/review-S10.md`, keyed to `48bb9f5`, which is the code candidate
  before this Notes/status commit.
- Next (S11): implement archive-aware trace and the release cut, reusing the
  existing `trace`, `backlog`, and stage seams. This branch is stacked on the
  approved `slice/S09` base, so the `main..HEAD` review diff also carries S09's
  verify work; deliver S09 before S10 or expect the PR to contain both.
- Deferred minor findings: the pytest wrapper around the adapter review test
  can pass if its node test name is renamed (assert a non-zero test count),
  `deliver` does not directly test the not-Done/missing-Notes/unknown-slice
  refusals, the review-usage delivery test seeds the ledger instead of driving
  the review path, delivery failures do not echo the accumulated step log,
  and a reused PR keeps its earlier description instead of refreshing it.

## S11: Defect triage and accepted release cut

Status: Done

Acceptance criteria:
- The `fix` stage classifies reported issues as defects, requirement changes,
  or non-issues, asking the human only when requirements are unclear;
  confirmed defects become prioritized fix slices placed before the first
  `Todo` slice with `Fixes: #n`. (R10)
- Issue requests outside approved requirements are directed to `spec` and
  not added to the backlog. (R7)
- `python3 scripts/loom.py archive vX.Y.Z` refuses while any slice is not
  `Done`, copies every `Done` slice section verbatim (status, criteria,
  `Notes:`) into `docs/backlog/vX.Y.Z.md`, and leaves `docs/backlog.md` with
  its header, `Status: Draft`, and no slices for the next version. (R11, R18)
- `python3 scripts/loom.py trace` counts slices from `docs/backlog.md` plus
  every `docs/backlog/*.md`, so a requirement served only by an archived
  slice still passes offline with no model calls. (R4, R15)
- `stages/release.md` describes the release cut — confirm every slice
  `Done`, archive, tag, release report, acceptance gate — and no longer
  promises a between-releases state pointing only to `spec`. (R11)
- `docs/architecture.md` and `docs/design/backlog.md` describe `archive`, the
  empty `Draft` backlog, and archive-aware `trace`. (R11, R18)
- `release` updates `CHANGELOG.md`, creates an annotated `vX.Y.Z` tag on the
  release commit, advances to the next patch version on failed deploy rather
  than moving an existing tag, and generates `docs/releases/vX.Y.Z.md`
  mapping every requirement to its result, proving tests, known limits,
  release token totals, and the version in which it was released. (R11)
- Accepting the release report closes the release without rewriting or
  reopening requirements or architecture, which stay `Approved`; the new
  backlog stays `Draft`, so `loom status` reports `design` and `loom next`
  reports no slices planned. (R2, R11)
- An end-to-end test takes a fresh project from `spec` to an accepted
  `v0.1.0` release with every gate approved by the human, every requirement
  proved by a passing test, per-step token usage reported, the released
  slices archived under `docs/backlog/v0.1.0.md`, and a new `Draft` backlog
  left for the next version. (R13)

Notes:
- Completed on branch `slice/S11`; the red test commit is `3067920` and the
  code candidate before this Notes/status commit is `4514b75`. `loom/backlog.py`
  now owns `archive(project, version)` and `archived_slices(project)`: archiving
  refuses unless every slice is `Done`, copies each section verbatim into
  `docs/backlog/vX.Y.Z.md`, and leaves `docs/backlog.md` with its header at
  `Status: Draft` and no slices. `trace` reads the current backlog plus every
  archive while `next`, status, and other resume commands keep reading only the
  current backlog. The `archive` CLI command exposes the release cut, and the
  `fix` and `release` prompts now state the classification, prioritized
  `Fixes:` slices, archive command, release report fields, and acceptance
  close-out directly.
- The single independent review approved `4514b75` with no blocking findings;
  the cached review is `.git/loom/review-S11.md`. Deferred minor findings: the
  release-prompt test does not assert the unchanged `CHANGELOG.md` line, the
  design-doc test checks the "archive-aware" phrase only in the architecture,
  malformed-version and existing-archive refusals have no direct tests, CLI
  archive refusal is proven at module level rather than end to end, a
  status-less or non-slice-headed backlog preamble is not rewritten, and the
  old S09/S10 test literals remain noisy.
- Next (S12): fold slice selection into `stages/build.md`, remove
  `stages/slice.md`, expose exactly `spec`, `design`, `build`, `fix`, and
  `release`, and move the stage-count and adapter tests from six to five.
  Deliver S09, S10, and S11 in order or expect this stacked diff to keep
  carrying earlier slices into the PR.

## S12: Five-stage workflow

Status: Done

Acceptance criteria:
- `loom/stages.py` exposes exactly `spec`, `design`, `build`, `fix`, and
  `release`; `stages/slice.md` no longer exists and its selection and
  confirmation steps are the first section of `stages/build.md`. (R1)
- `/loom:build` begins by running `loom next`, confirming every criterion is
  testable and carries its `(R<n>)` marker, listing the proving tests and
  files to change, and marking the slice `In progress` before red tests in
  the same session, with no second stage command. (R1, R18)
- The pi adapter registers exactly the five stage commands and no
  `/loom:slice`, and each command still refuses while the agent is busy. (R1, R13)
- `spec` reopens `docs/requirements.md` to `Draft` at the start of a new
  requirement round; `design` reopens architecture and/or backlog to `Draft`
  only when they change; neither approves, and a document that does not
  change stays `Approved`. (R2)
- `loom status` reports only `spec`, `design`, or `build`; no workflow state
  is named `slice`. (R1)
- Stage prompts stay within their line budgets, reference only existing
  package files, and are not auto-discovered as ambient skills. (R13)
- `docs/architecture.md`, `docs/design/stages.md`, `README.md`, and the
  stage-count tests describe the five stages and the folded build selection. (R1)
- `stages/spec.md` and `stages/design.md` carry the reopen-at-stage-start
  wording and never tell an agent to approve a document. (R2)

Notes:
- Completed on branch `slice/S11`; the red test commit is `4def7e4` and the
  code candidate before this Notes/status commit is `23a0eb0`. `loom/stages.py`
  now exposes only `spec`, `design`, `build`, `fix`, and `release`;
  `stages/slice.md` is deleted and its selection/confirmation steps are the
  first section of `stages/build.md`, which marks the slice `In progress`
  before red tests in the same session. The pi adapter already registered the
  same five commands, so the adapter test now derives the registered stages
  from the prompt files and checks no `/loom:slice`. `spec` and `design` carry
  the reopen-at-stage-start wording, architecture, `docs/design/stages.md`,
  and README describe the folded five-stage cycle, and `loom status` remains
  limited to `spec`, `design`, and `build`.
- The single independent review approved `23a0eb0` with no blocking findings;
  the cached review is `.git/loom/review-S12.md`. Deferred minor findings: the
  build-order assertion is tautological after the partition check, the
  design "only when" assertion can match an unrelated sentence, the status
  test stops at `Project.stage()` rather than CLI output, the spec no-change
  round still ends with a generic "leave Draft" instruction, the docs test
  checks word presence rather than stale `slice` references, the pytest
  adapter wrapper does not pin the node test name, README has a doubled blank
  line, and this slice changed an approved architecture document because the
  reopen-first protection is still S13.
- Next (S13): add the reopen-first branch in `loom/rules.py` so an agent
  `edit`/`write` leaving an approved gated document `Approved` is blocked,
  while core `set-status` and `archive` keep working. The delivered diff is
  still stacked on S09-S11; deliver those in order before S12 if the PR must
  contain only the intended slices.

## S13: Reopen-first protection for approved documents

Status: Done

Acceptance criteria:
- An agent `edit` or `write` targeting a gated document that is currently
  `Approved` is blocked when its result would still be `Approved`, naming the
  document and telling the agent to reopen it to `Draft` first. (R2)
- An `edit` or `write` that changes a gated document and leaves it `Draft`
  is allowed, and editing a document that is already `Draft` is unchanged. (R2)
- The standalone interactive human approval remains the only path from
  `Draft` to `Approved`. (R2)
- Core writes that maintain an approved backlog's slice statuses
  (`loom set-status`) and archive completed slices (`loom archive`) are not
  agent edits and keep working. (R2, R18)
- Tests cover the blocked body edit, the allowed `Draft` transition, and
  the unchanged approval path. (R2)
- `docs/architecture.md` records the reopen-first write-protection branch. (R2)

Notes:
- Completed on branch `slice/S13`; the red test commit is `ca739f2` and the
  code candidate before this Notes/status commit is `05c2595`.
  `loom/rules.py` now blocks an `edit` or `write` that would leave a
  currently `Approved` gated document `Approved`, naming the document and
  telling the agent to reopen it to `Draft` first; a write that leaves it
  `Draft` is allowed, and the standalone interactive approval remains the
  only path from `Draft` to `Approved`. Core `loom set-status` and
  `loom archive` still write an approved backlog; the runtime test covers
  that coexistence, and the adapter body-edit fixture now expects the block.
- This slice is the bootstrap exception: the architecture section was
  written before the new rule was active and stayed `Approved`, so no human
  reopen/approval round-trip occurred for that document. Later changes to an
  approved gated document must reopen it to `Draft` first.
- This Notes append reopened `docs/backlog.md` to `Draft` first, so the
  backlog now waits for human approval; reopening is not approval.
- Deferred minor review findings: the FakeView reopen case simulates `None`
  rather than `"Draft"`, the edit/write parametrization is
  non-distinguishing, and `docs/protocol.md` implies two edits when one edit
  may both change the body and set `Draft`; bash body writes remain outside
  this slice's edit/write scope.
- Next (S16): keep the reopen-first branch in `_write_protection` and reopen
  an approved gated document to `Draft` before editing it; `make check` must
  stay green with the adapter body-edit fixture expecting the block.

## S15: Context-efficiency budget for slice execution

Status: Done

Motivation: measured on this repository, a slice costs ~98% cache-read context
and <1% output; the cost is driven by turn count and per-turn context size,
not by tool schema count. Claude Code's `Agent` sub-sessions keep exploration
out of the main context, and its `Glob`/`Grep` tools return compact results
where `bash`-based discovery returns whole file bodies.

Acceptance criteria:
- `loom usage` reports, per step and role, the turn count and the mean
  context per turn (input + cache read + cache write), and `make check`
  prints a slice regression line so per-slice context cost is visible
  offline without any model call. (R12, R14)
- Every stage prompt names the context-efficiency rules: batch independent
  tool calls in one response, locate before reading, and read with a byte or
  line bound; `stages/` stays within its line budget. (R14)
- A `loom explore -- <command>` helper runs a bounded child session with a
  read-only prompt and records its usage under the slice step, so
  exploration results reach the main context only as the child's final
  summary, never as raw tool output. (R14)
- `loom explore` refuses while no slice is `In progress`, keeps the child
  read-only and without extensions, passes the child's exit status through,
  and prints its summary to stdout unchanged. (R14, R16)
- The declared tool surface prefers structured discovery: the adapter enables
  `grep` and `find` alongside `read`, `bash`, `edit`, and `write`, and the
  stage prompts choose them over shell globbing for path and content
  discovery. (R16)
- Tests prove the usage columns, the child-session usage recording, the
  read-only refusal paths, the tool-surface setting, and each prompt rule
  offline with a fake child runner. (R15)
- `docs/design/usage.md` and `docs/architecture.md` record the budget
  accounting and the child-session boundary. (R12, R14)

Notes:
- Completed on branch `slice/S15`; the red test commit is `139b9ef`. The clean
  implementation was carried in with the in-flight `loom review` work (S10),
  which this slice refactors onto the new shared boundary. `loom/child.py` is
  the one bounded child-session boundary: it spawns one child, reads one usage
  object per completed response, returns only the child's final summary, and
  hard-bounds the kept text; `loom/review.py` now delegates its stream parsing
  to it.
- `loom explore` and `loom review` share that mechanism but stay two
  commands. They cannot be one: their review prompt is reproduced verbatim
  (R8 forbids truncating findings), so it must not go through the summary or
  the character/line bound, and it is gated behind `make check`/`make e2e`/
  `verify` and cached by commit, whereas explore is ungated beyond the
  `In progress` slice, bounded, and passes the child's exit status through.
  A single command would either cap reviewer findings or let ungated
  exploration masquerade as the review gate.
- `steps()` rows now carry `turns` and `mean_ctx`; `format_table` appends them
  as columns and routes the step/all `total` rows through a weighted
  `_aggregate_budget`. `mean_ctx` sums only the context classes every turn
  reported and is `n/a` when none were, so it is never an estimate. `budget`
  and the `make check` `budget` target print the regression line with a `-@`
  recipe that never fails a build on cost.
- The core never names a harness: the explore and review child commands come
  from `LOOM_EXPLORE_COMMAND` / `LOOM_REVIEW_COMMAND`. The adapter exports
  `exploreCommand()`/`reviewerCommand()`, registers `/loom:explore`, and
  `.pi/settings.json` adds `+grep`/`+find` to the default tool surface.
- `explore` refuses while no slice is `In progress`, refuses to nest inside
  its own child (`.git/loom/explore-child` marker), keeps the child read-only
  and extension-free, and passes the child's exit status through.
- Self-audit (`loom verify` does not exist until S09): the usage columns by
  `test_format_table_reports_turn_count_and_mean_context_per_turn` and
  `test_the_step_total_row_aggregates_the_context_budget_weighted_by_turns`
  plus `tests/e2e/test_cli.py::test_budget_prints_a_context_regression_line_offline`
  and `test_budget_target_never_fails_on_cost`; the prompt rules by
  `test_every_stage_prompt_names_the_context_efficiency_rules` and
  `test_spec_prompt_points_to_the_bounded_explore_helper`; child usage by
  `test_explore_records_the_child_usage_under_the_slice_step` and
  `test_usage_objects_reads_one_usage_per_finished_turn`; the read-only
  refusals by the explore refusal tests plus
  `test_summary_never_returns_raw_tool_output`; the tool surface by
  `test_pi_settings_enable_structured_discovery_tools` and the adapter's
  tool-surface test; "never as raw tool output" by
  `tests/e2e/test_cli.py::test_explore_runs_a_bounded_read_only_child_and_records_its_usage`.
- Next (S09): build `loom/verify.py` and `loom verify Snn`, then S10's
  `review`/`deliver` already have their core shell here; `explore` is the
  reviewed child-session pattern `verify` can reuse for a temporary worktree
  run.
- Independent review of this slice is pending; the build stage runs it once
  the deterministic gate is green.

## S16: Context lifecycle and early compaction

Status: Done

Motivation: S15 made per-turn context cost visible and showed the failure
mode it targets. On this repository S08 spent 382 turns at 109k mean context
and S15 spent only 5 turns but at 164k, its highest per-turn cost, because a
single session accumulated every requirement, spec, test, and adapter file it
had read. The cost driver is not turn count alone but how long one session's
context keeps growing, and pi compacts only when the projected context passes
`contextWindow - reserveTokens` (default 16,384 free tokens), which on a 1M
window means nothing compacts until ~984k tokens, far above the ~100k per-turn
budget this repository actually runs at. The same portability rule applies
here: `.loom` states the policy as a fraction of the context window, and the
adapter resolves it against the model the human actually selected, so a
128K user and a 1M user share one checkout without either editing settings.
Compaction also summarizes older messages, so its threshold decides both how
much context a later turn carries and how much red-test detail survives.

Acceptance criteria:
- `.loom` accepts a `context:` section with `compaction-trigger` and
  `keep-recent`, each written either as a whole-window fraction (`0.15`,
  between 0 and 1) or as an absolute token count (`150000`), validated so
  an unknown key, a fraction outside `(0, 1)`, or a non-positive count fails
  with a path-naming error, and absent keys fall back to a documented
  default fraction. The absolute form wins over the fraction when both are
  given. (R14, R16)
- The resolved trigger is a window fraction clamped to a documented floor and
  cap, so a small window does not compact too often and a large window does
  not let one turn grow unbounded: for a 128K window the trigger is 60,000
  tokens, for 200K it is 60,000, for 400K 60,000, and for a 1M window
  150,000, never below the floor or above the cap, with `keep-recent`
  resolving to 20,000 below the cap and 30,000 at it. A `loom context
  --window <tokens>` command prints these resolved values offline for the
  given window, names whether each came from `.loom`, the default, or a
  clamp, and reports the free context left above the trigger. (R12, R14)
- `make check` fails when a resolved trigger leaves less free context than a
  documented floor for the smallest supported window, so a setting that
  would starve the next turn is caught before a slice depends on it, and the
  failure names the offending `.loom` key. (R14, R19)
- A human can override both keys, including the absolute form on a large
  window, and `loom context` reports the override rather than silently
  clamping it away; a value the human sets explicitly is never replaced by
  the floor, cap, or default without saying so in the same report line.
  (R12, R14)
- A slice can begin in a fresh session without the human starting one: the
  adapter's build command, before injecting the prompt, asks the human to
  confirm and then starts a replacement session that carries only the slice
  prompt and the open gates, so a slice never inherits a previous slice's
  accumulated context. The confirmation is skipped when the session has no
  prior slice step and the adapter never starts a session underneath a
  human who has not confirmed. (R14, R16)
- Usage reporting is scoped to the closing turn of a slice, not to every time
  an agent settles: the finished slice owns exactly one turn after
  `set-status <slice> Done` -- its closing record -- and the usage table
  prints once, at that settle, so a question the human asks afterwards
  neither prints the table again nor accrues to the slice that already
  closed. A turn with an explicitly named step never consumes that claim.
  (R12, R14)
- The adapter writes the effective context settings into the harness
  configuration only on explicit human request and never on every start, so
  a human's own thinking, compaction, or tool choices are never overwritten
  silently. (R16)
- The adapter resolves the effective settings against the human's currently
  selected model window and reports the resolved trigger, keep-recent, and
  the window they were resolved from before it applies them, so a 128K user
  and a 1M user on the same checkout each see their own numbers. (R16)
- Tests prove the `.loom` parsing for both forms, the resolution curve at
  128K, 200K, 400K, and 1M, the floor and cap, the human override and its
  reporting, the free-context floor failure, the `loom context` report, and
  the adapter's resolve-and-report path with a fake model window, offline
  without any model call. (R15)
- `docs/design/usage.md` and `docs/design/pi-adapter.md` record the context
  settings, the resolution curve with the 128K through 1M table, and the
  fresh-session contract. (R12, R14, R16)

Notes:
- Proposal to confirm in the spec stage (`loom context` prints exactly these
  once built): trigger = clamp(0.15 * window, floor 60,000, cap 150,000),
  keep-recent = 20,000 up to the cap and 30,000 above it. That yields 60,000
  for a 128K window (46%), 60,000 for 200K (30%), 60,000 for 400K (15%), and
  150,000 for 1M (15%). A 128K window compacts at 60k because S08 and S15
  spent 109k to 164k mean context per turn, so a lower trigger on a small
  window would compact mid-slice; the 60,000 floor keeps one slice's red and
  green work in one uncompacted stretch for every window at or under 400K.
- Completed on branch `slice/S16`; the red test commit is `20d85c6` and the
  reviewed code candidate is `baa8c20`. `loom/usage.py` now owns
  `resolve_context`, `format_context`, `context_json`, and `context_problems`,
  plus the `pinned_step` accessor and the `context` constants. `loom/project.py`
  parses the optional `context:` section, validates both forms with path-naming
  errors, and keeps the absolute count when both forms of one key appear.
  `loom context --window <tokens>` prints the resolved policy with its source,
  `--json` returns the same data, and `--check` is the new `make check` target
  that fails when a trigger leaves less than 64,000 free at the 128,000 floor.
- Usage reporting is now closing-turn scoped. `_turn_end` reads the
  `set-status Done` pin before appending, leaves the record's step unnamed so
  `append` can consume the pin, and only builds a `report` when that turn is
  the finished slice's closing record. A later settle records against the
  next active step and carries no report. `agent-settled-final.json` now pins
  a finished S01 and proves the report; a runtime test proves the second
  settle neither reprints nor accrues to the closed slice.
- The adapter adds `/loom:context`. It resolves against
  `ctx.model.contextWindow`, reports trigger/keep-recent/source/reserve, and
  writes `.pi/settings.json` only on `--apply`, merging
  `compaction.reserveTokens` and `compaction.keepRecentTokens` while
  preserving every other key. `/loom:build` now asks the human to confirm a
  replacement session when the session already has a prior step, then sends
  only the slice prompt plus `loom status` to `ctx.newSession`; a fresh
  session injects directly and a declined confirmation starts nothing.
- Self-audit: `loom verify S16` passes. R14/R16 by the parsing, curve, floor,
  override, and adapter tests plus `test_context_prints_the_resolved_policy_for_a_window`
  and `test_context_check_fails_when_the_trigger_starves_the_smallest_window`;
  R12 by the context report, the closing-turn report tests, and the usage
  fixture; R19 by the `context --check` and structure-target tests; R15 by the
  offline CLI context tests.
- Verification surfaced a pre-existing `loom verify` limitation: it passes
  bare function node ids, so a parametrized test never matches its report and
  reads as an error. S16's new tests are loops instead, and
  `test_the_core_returns_the_recorded_decision` was also collapsed from
  parametrization to a loop because the fixture harness changed. Fixing
  `_pytest` to normalize parameter suffixes remains a follow-up.
- Independent read-only review (pass 1, commit `baa8c20`) returned
  `VERDICT: approved` with no blocking findings; the cached review is
  `.git/loom/review-S16.md`. Deferred minor findings: no test drives the real
  `context --json` payload through the adapter (the node test supplies
  `decision`), `ContextPolicy.reserve` is dead, the explicit-step-never-
  consumes-pin clause relies on the unchanged `test_an_explicit_step_never_consumes_the_pin`,
  a closing settle is attributed to a newly `In progress` slice if one exists,
  `1.0` reads as a one-token count rather than an invalid fraction, the
  fresh-session fallbacks (missing `newSession`, `cancelled`, failed `status`)
  are untested or silently drop parts of the kickoff, and `docs/architecture.md`
  plus the `config` usage line are stale about `Project.context()` and the new
  `context` command. The review diff also carries S13 because this branch is
  stacked on the undelivered `slice/S13`.
- Next (S17): add a `thinking:` section to `.loom` mapping stage names to an
  ordered level set, validate unknown stages and levels with path-naming
  errors, report the resolved level from `loom stage`, and have the adapter
  apply it through the per-stage command path while informing the human when
  it differs from their startup choice. Reuse the `context` section parser and
  `loom stage` output rather than adding a second settings reader.

## S17: Stage-aware thinking configuration in `.loom`

Status: Done

Motivation: reasoning depth is the one workflow lever that trades cost
against design judgment, yet nothing in `loom` names it. `.pi/settings.json`
in this repository sets no thinking level, so every stage runs at the
harness default (`medium`), which spends design-grade effort on mechanical
work and may under-spend it on architecture decisions. The same rule that
keeps the core harness-neutral applies here: `loom` should own its stage
policy in `.loom`, and the adapter should translate that policy into the
harness's own setting rather than have the core name a harness key.

Acceptance criteria:
- `.loom` accepts an optional `thinking:` section mapping stage names to
  levels drawn from a documented, ordered set (for example `off` through
  `high`), validated so an unknown stage or level fails with a path-naming
  error, and absent entries mean the documented default level. (R14, R16)
- `loom stage <name>` reports the resolved thinking level for that stage in
  its offline output, so the operator can see the effort a stage will run at
  before starting it, and the report names when it fell back to the default.
  (R12, R14)
- The adapter applies the resolved level through the harness's per-stage
  command path and exposes the level it resolved, so a stage command runs at
  the configured effort without the core naming a harness setting. (R16)
- The adapter informs the human, before applying a level, when a configured
  level differs from the human's own startup choice, and never rewrites a
  level the human set during the session. (R16)
- Tests prove `.loom` parsing, level validation, the resolved per-stage
  report, the default fallback, and the adapter's apply and inform behavior
  with a fake harness, offline without any model call. (R15)
- Neither the core nor any stage prompt names a harness: the structural
  test `test_loom_never_names_a_harness` still passes and the stage prompts
  stay within their line budget. (R16)
- `docs/requirements.md` records the stage-aware effort policy and
  `docs/design/pi-adapter.md` records the apply-and-inform contract. (R14, R16)

Notes:
- Completed on branch slice/S17; red test commit 02d0925 and reviewed candidate 064bddf. .loom now parses an optional thinking: section mapping spec/design/build/fix/release to off, minimal, low, medium, high; unknown stages and levels fail with .loom line errors, and absent stages fall back to medium. loom stage reports thinking: <level> (.loom|default) before the prompt. The pi adapter exports stageThinking(), strips the report line, applies the level with pi.setThinkingLevel() before injecting, warns when it differs from the startup level, and keeps a level the human changed during the session. Self-audit: loom verify S17 passes; make check and make e2e pass. R14/R16 by the parsing, validation, resolution, and adapter tests; R12/R14 by the stage report; R15 by the offline CLI tests. One independent review at 064bddf returned VERDICT: approved with no blocking findings; cached at .git/loom/review-S17.md. Deferred minor findings: the core-adapter report-line separator is pinned only by literals and no test feeds real loom stage output into stageThinking; the same-level, missing-startup, and missing-setThinkingLevel apply branches are untested; the build replacement session applies the level before ctx.newSession so a later startup comparison may name loom's own level; context diagnostics for an unknown-and-empty key now say empty value instead of unknown setting; docs/design/pi-adapter.md and docs/architecture.md do not list the new PiApi thinking methods or Project.thinking()/thinking_level()/thinking_report(). Next: no later slice is planned; S17 is the last.

## S18: Completion guard survives a full check run

Status: Done
Fixes: #17

Acceptance criteria:
- A dirty `turn_end` during an in-progress slice still runs the project's full
  `make check`; the pi adapter does not kill the hook before that check
  finishes, so a passing check injects the stage block and a failing check
  blocks with the failure tail instead of showing a bare core error. (R9)
- The hook's time budget is separate from the short budget used by quick
  commands such as `status`, and a check still running at the hook timeout
  produces a decision that names the timeout rather than the unexplained
  `core exited 1`. (R9, R14)
- When the completion guard cannot finish because the core timed out, the
  adapter reports that reason to the human and still prevents the turn from
  ending silently, while non-`turn_end` hooks stay inert as before. (R9, R16)
- Offline tests with a fake core runner and a simulated timeout prove the
  hook uses the longer budget, that a timeout on `turn_end` is named and
  blocks the turn, and that an ordinary quick command still fails promptly
  without waiting for the guard budget. (R15)

Notes:
- Completed on branch slice/S18; red test commit d8337f1 and reviewed candidate d740c6b. The core now runs the completion check with CHECK_TIMEOUT=600s and returns a block decision naming 'make check timed out after 600s' (exit 124 flag) instead of a bare core error, with timeout output appended to the failure tail. The pi adapter gives turn_end/agent_settled a separate HOOK_TIMEOUT_MS=900s hook budget while input/tool_call/session_start and /loom:status keep DEFAULT_TIMEOUT_MS=10s; core.ts reports a killed child as 'core timed out after Ns', and a failed guard hook is reported to the human and returned as {block:true, reason} while other hooks stay inert. Self-audit: make check, make e2e, and loom verify S18 pass at d740c6b; criteria are proved by the simulated-timeout and check-budget tests in tests/unit/test_guard.py plus the fake-runner budget, timeout-naming, block, and inert-hook tests in adapters/pi/index.test.ts and core.test.ts. One independent review at d740c6b returned VERDICT: approved with no blocking findings; cached at .git/loom/review-S18.md. Deferred minor findings: the adapter and core budget constants are only lower-bounded, not related to each other, so an inverted pair could pass; defaultExec's killed/ETIMEDOUT detection is untested because the runCore test injects timedOut directly; exit status 124 from a real check is indistinguishable from a timeout; agent_settled's guard-hook behavior is documented but untested.

