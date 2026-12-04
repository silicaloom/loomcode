# Independent Review Workflow and Prompts

Design for `loom/review.py` and the slice review loop used by the `build`
stage (S07) and `loom review Snn` (S10). Keeps independent pre-merge review
high-signal while preventing multi-round nitpick loops (R8, R14).

## Goals

- **Converge in at most two review passes** (one full initial review, plus at
  most one scoped re-review after a single batched fix commit).
- **Separate blocking defects from non-blocking notes** with an objective
  rubric so fast/lower-cost models do not escalate style preferences or
  hypothetical edge cases into endless fix cycles.
- **Preserve quality guarantees**: never cap or truncate genuine findings,
  never review from truncated context, and never drop or weaken checks (R6,
  R8, R14).

## Workflow

```text
[Gate 0: Deterministic Pre-Review Gate — 0 model calls]
  1. `make check` and `make e2e` pass on the candidate commit.
  2. `loom verify Snn` passes.
  3. Builder self-audits every `(R<n>)` criterion against a proving test.
  (If any check fails, fix it first; never invoke the reviewer on a red tree.)
        |
        v
[Pass 1: Independent Full Review — fresh read-only context]
  Inputs (path-only, never inlined):
    1. Slice diff (`main..HEAD`, saved at `.git/loom/<slice>.diff`)
    2. Slice section in `docs/backlog.md`
    3. `docs/architecture.md`
    4. Touched module design doc in `docs/design/` (when present)
  Cached at `.git/loom/review-Snn.md` keyed by commit SHA.
        |
        +--> VERDICT: approved (0 blocking findings)
        |      HARD STOP. Record any useful minor notes in the slice's
        |      `Notes:` subsection and proceed to slice delivery. Do NOT modify
        |      code for minor findings and do NOT re-run review.
        |
        +--> VERDICT: changes_requested (>= 1 blocking findings)
               Builder fixes ALL blocking findings in ONE batched fix commit
               (ignoring minor findings), re-runs Gate 0, and proceeds to
               Pass 2.
        |
        v
[Pass 2: Scoped Re-Review — delta-only, final automated pass]
  Inputs (path-only):
    1. Pass 1's `BLOCKING FINDINGS` list
    2. Fix delta diff (`<pass1_sha>..HEAD`, saved at `.git/loom/<slice>-fix.diff`)
  Scope:
    - Verify whether each prior blocking finding is resolved.
    - Check only whether the fix delta introduced a concrete regression.
    - Forbidden from re-auditing unchanged code or raising new style,
      test-hygiene, or hypothetical edge-case findings.
        |
        +--> VERDICT: approved
        |      HARD STOP. Update `.git/loom/review-Snn.md` for `HEAD` and
        |      proceed to slice delivery.
        |
        +--> VERDICT: escalate_to_human
               HARD STOP. Stop the automated loop and ask the human to
               decide. Never run Pass 3 automatically.
```

## Convergence Rules (Builder Contract)

1. **No mid-flight reviews**: review only the final candidate commit after
   Gate 0 is green.
2. **Approved means stop**: when `VERDICT: approved` is returned, do not
   touch code to address `MINOR FINDINGS`. At most copy forward-looking notes
   into the slice's `Notes:` subsection.
3. **One batch, one re-review**: never fix findings one by one with a
   re-review after each commit. Batch every blocking finding from Pass 1 into
   a single fix commit, re-verify Gate 0, then run Pass 2 once.
4. **Hard ceiling of 2 passes**: if Pass 2 still reports an unresolved
   blocker or a new regression in the fix delta, stop and escalate to the
   human instead of looping.
5. **Commit-keyed cache**: `.git/loom/review-Snn.md` stores the reviewed
   commit SHA. Resuming a slice reuses the cached review while `HEAD` is
   unchanged (R14).

## Severity Rubric

### Blocking (MUST be fixed before merge)

A finding is `BLOCKING` **only** if it satisfies at least one of these four
objective criteria:

1. **Unmet Acceptance Criterion**: a stated criterion of `<Snn>` is missing,
   broken, or only backed by a tautological/mocked-out test that does not
   prove the real behavior.
2. **Concrete Correctness or Safety Defect**: a reproducible failure on
   realistic input (wrong exit code, unhandled crash, data loss, gate bypass,
   or protocol/contract mismatch).
3. **Architecture or Boundary Violation**: violates declared dependency
   direction in `docs/architecture.md`, `protocol: 1` rules, zero-dependency
   stdlib core, or harness neutrality (R16, R17, R19).
4. **Verification Weakening or Scope Creep**: deleted, skipped, or loosened
   tests; lowered lint rules or coverage floor; or unrequested behavior
   outside `<Snn>`'s acceptance criteria (R6, R7).

Every blocking finding **must** cite:
- Exact `file:line`
- The violated criterion or architectural invariant
- A concrete failure scenario (never vague phrasing like "could potentially"
  or "consider also")

### Non-Blocking (Minor or omit — NEVER blocks merge)

Do **not** classify any of the following as `BLOCKING`:
- Hypothetical edge cases not required by `<Snn>`'s acceptance criteria.
- Style, naming, comment, or refactoring preferences when format/lint checks
  already pass.
- Redundant test-layer requests (e.g., demanding CLI e2e coverage for an
  error path already unit-tested, unless the criterion explicitly requires
  CLI proof).
- Work explicitly assigned to a later slice in `docs/backlog.md`.
- Local environment or repository-settings facts that cannot be observed from
  the declared files.

## Running the review

`python3 scripts/loom.py review Snn` is the deterministic shell around the
reviewer. It never calls a model by itself:

1. **Cache first.** `.git/loom/review-Snn.md` wins while its `commit:` header
ties it to `HEAD` (R14). `--fresh` ignores it.
2. **Gate second.** `make check`, `make e2e`, and `loom verify Snn`
must pass; a red tree stops before any reviewer runs (R6).
3. **Prompt third.** The four declared inputs are assembled as absolute
paths into `.git/loom/review-Snn-prompt.md`, the slice diff is saved to
`.git/loom/<slice>.diff`, and their size is reported. Nothing is inlined.
4. **Reviewer fourth.** `LOOM_REVIEW_COMMAND` or `--command` names the
session to spawn. The prompt goes to its stdin, its stdout is kept at
`.git/loom/review-Snn.jsonl`, the final review text is cached, and the usage
it reported is recorded with role `reviewer` against the slice step.

Without a configured command, `review` prints the prompt on stdout and its
size report on stderr, so the caller can pipe it into a fresh read-only
session and hand back the stream. `--prompt` forces that behaviour even when
a command is configured.

Touched module designs are derived from the changed paths: a changed
`docs/design/*.md` file, a changed `docs/protocol.md`, or a changed
`loom/<module>.py` whose `docs/design/<module>.md` exists. The fourth declared
input says `none (no touched module design)` when nothing matches.

The event stream is read once: one usage object per `turn_end`, never from
partial `message_update` fragments, a native `cost` object flattened to its
numeric total, malformed lines skipped, and `agent_end` messages used as a
fallback for an aborted run. A reviewer that answers `MISSING_CONTEXT: <path>`
stops the review with that path named; the truncated review is not cached. A
metric the reviewer did not report stays absent and renders as `n/a` in the
ledger rather than an estimate.

## Prompts

### Pass 1: Initial Independent Review Prompt

Assembled by `loom review Snn` (or used manually until S10 lands). Paths are
substituted at invocation time; file contents are never inlined into the
prompt.

```markdown
You are a fresh, read-only independent code reviewer for slice <Snn> at
commit <COMMIT_SHA>.

Read ONLY these declared files:
1. <DIFF_PATH>
2. docs/backlog.md (section <Snn> only)
3. docs/architecture.md
4. <DESIGN_DOC_PATH_OR_NONE>

If you need a file outside these paths to verify a claim, STOP immediately
and output `MISSING_CONTEXT: <path>` instead of guessing or reviewing from
incomplete context.

Audit the slice against `<Snn>`'s acceptance criteria and the approved design:
- Is every criterion genuinely met and proved by strong tests (no proxy or
  tautological assertions)?
- Was any test deleted, skipped, or loosened, or any quality bar lowered?
- Did the change stay strictly within `<Snn>`'s scope?
- Does the implementation honor module boundaries and dependency direction?

## Severity Rubric (Strict)

Report every genuine finding without capping or truncating the list, but
apply this strict boundary:

A finding is BLOCKING ONLY if it is one of:
1. Unmet acceptance criterion (missing, broken, or unproven by real tests).
2. Concrete correctness or safety defect with a reproducible failure scenario.
3. Architecture, protocol, stdlib-only, or harness-neutrality violation.
4. Weakened tests/checks or unrequested scope outside `<Snn>`.

Every BLOCKING finding MUST cite `file:line`, the exact criterion or
invariant, and a concrete failure scenario.

Do NOT mark as BLOCKING:
- Hypothetical edge cases outside `<Snn>`'s criteria.
- Style, naming, or refactoring preferences when linters pass.
- Asking for duplicate coverage at another test layer unless required by a
  criterion.
- Work explicitly deferred to a later slice in `docs/backlog.md`.

## Verdict Rule
- If BLOCKING FINDINGS is empty, you MUST output `VERDICT: approved`.
- Only output `VERDICT: changes_requested` when at least one finding meets
  the strict BLOCKING rubric.

## Required Output Format
commit: <COMMIT_SHA>
slice: <Snn>
pass: 1
reviewed_files: <COMMA_SEPARATED_PATHS>

VERDICT: approved | changes_requested
BLOCKING FINDINGS:
- None.
(or one bullet per blocking finding: `- [file:line] (Criterion/Invariant) <concrete issue and failure scenario>`)
MINOR FINDINGS:
- None.
(or one bullet per genuinely useful note; omit trivial nitpicks)
```

### Pass 2: Scoped Re-Review Prompt (Delta-Only, Final Pass)

Used only when Pass 1 returned `changes_requested` and the Builder produced
one batched fix commit `<PASS1_SHA>..HEAD` with Gate 0 green.

```markdown
You are performing the FINAL scoped re-review (Pass 2 of 2) for slice <Snn>
at commit <HEAD_SHA>.

Read ONLY these declared files:
1. <PREVIOUS_REVIEW_PATH> (Pass 1 BLOCKING FINDINGS only)
2. <DELTA_DIFF_PATH> (`<PASS1_SHA>..<HEAD_SHA>`)

If you need a file outside these paths to verify a fix, STOP immediately and
output `MISSING_CONTEXT: <path>`.

## Scoped Rules (Strict)
1. Check ONLY whether each blocking finding from Pass 1 is resolved.
2. Check ONLY whether the fix delta itself introduced a concrete correctness,
   safety, or contract regression.
3. Do NOT re-audit unchanged code. Do NOT raise new style, naming,
   test-hygiene, or hypothetical edge-case findings.
4. Report every unresolved blocker or concrete fix regression without
   truncation.

## Verdict Rule
- If every Pass 1 blocker is resolved and there are no concrete regressions
  in the fix delta, output `VERDICT: approved`.
- Otherwise output `VERDICT: escalate_to_human`.

## Required Output Format
commit: <HEAD_SHA>
slice: <Snn>
pass: 2
previous_commit: <PASS1_SHA>
reviewed_files: <PREVIOUS_REVIEW_PATH>, <DELTA_DIFF_PATH>

VERDICT: approved | escalate_to_human
BLOCKER STATUS:
- <Pass 1 blocker>: resolved | unresolved (<concrete reason>)
NEW REGRESSIONS IN FIX DELTA:
- None.
(or `- [file:line] <concrete regression introduced by the fix delta>`)
```
