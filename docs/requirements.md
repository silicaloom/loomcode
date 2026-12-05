# Requirements

Status: Approved

## Goal

`loom` is a workflow plugin for coding agents that keeps the human in charge
of *what* gets built and makes automated tests the proof that it was built.
One human approves the requirements, the design, and the release report;
agents draft the documents, write failing tests before code, and implement
each slice, while no agent can approve any gate, commit directly to `main`, or
force-push.

The problem it solves is not getting an agent to produce code — coding agents
already do that — but giving the human mechanical, trustworthy proof that the
delivered software meets every approved requirement without spending
excessive wall-clock time on redundant agent handoffs. "Done" means proven by
passing tests and independent review, not merely claimed.

## Functional Requirements

Each requirement is user-visible, uniquely numbered (`R<n>`), and testable.
Internal design, module layout, wire protocols, and agent orchestration
mechanics belong in the design documents, not here.

1. **Human-triggered workflow stages (R1).** The user drives the workflow
   through five explicit stages — `spec`, `design`, `build`, `fix`, and
   `release` — plus a status command, all invoked through the active
   harness's command surface (e.g., `/loom:<stage>` and `/loom:status` in
   pi). No stage runs on the agent's own initiative. `build` begins by
   selecting and confirming exactly one backlog slice, so no separate
   slice-selection stage exists. The status command reports the current
   state — `spec` while requirements are not approved, `design` while
   requirements are approved but architecture or backlog is not, and `build`
   once all three are approved — plus every gate status and the next planned
   slice. `fix` and `release` are human-invoked entry points available once
   all three documents are approved; they are not states. If a user invokes
   a stage whose prerequisite gate is not approved, the workflow names the
   missing gate or prerequisite stage and stops.
2. **Human-only approval gates (R2).** Gated project artifacts (requirements,
   design/backlog, and release report) carry a status of `Draft` or
   `Approved`. Only the human can approve a gated artifact by entering a
   standalone approval response (such as `approve` or `approved`,
   case-insensitive, with optional surrounding whitespace or trailing
   punctuation) directly in the harness's interactive input; doing so
   transitions every pending `Draft` artifact at the current gate to
   `Approved` and informs the session which artifacts were approved. No
   agent action — file edits, file writes, shell commands, or prompts
   originating from tools, scripts, or child sessions — can mark a gated
   artifact as `Approved`. Non-approval messages (such as questions,
   negations, or general instructions) pass through unchanged. Reopening an
   approved document to `Draft` is never an approval: an agent may reopen
   only the document its current stage owns, at the start of that stage, and
   only the human can approve it again. While a gated document is `Approved`,
   an agent edit or write that would leave it `Approved` is blocked; changing
   it requires reopening it to `Draft` first.
3. **Clarified requirements before design or code (R3).** The `spec` stage
   resolves ambiguities before any design or code is written by asking
   focused clarifying questions with concrete options and a recommended
   default first, proposing relevant functional and non-functional quality
   bars for the human to accept or decline, and recording the human's
   decisions. Requirements capture only user-visible functional and
   non-functional needs and contain no internal design or code.
4. **End-to-end requirement traceability (R4).** Every requirement carries a
   number (`R<n>`), every planned slice's acceptance criterion names the
   requirement it serves, and every acceptance criterion is proved by at
   least one automated test carrying the same requirement marker.
   Requirements are cumulative across releases: their identifiers never move
   and they are never archived or marked done. Automated checks count slices
   from the current backlog and its release archives, and fail when a
   requirement is not served by any slice, when a criterion lacks a
   requirement marker or proving test, or when a test references a
   requirement that does not exist.
5. **Verified red-before-green testing (R5).** For each slice, automated
   tests covering its acceptance criteria are written and shown to fail
   before the implementation makes them pass. An automated verification step
   confirms for every criterion that its test failed before the
   implementation existed, passes afterward, and was not removed, skipped, or
   loosened in between.
6. **Complete and unweakened verification checks (R6).** A slice is complete
   only when all configured checks — formatting, linting, unit tests,
   end-to-end tests, coverage floor, document checks, and requirement
   traceability — pass. No test may be skipped, loosened, or deleted, and no
   coverage floor or lint rule may be lowered to make a slice pass.
7. **Strict scope adherence (R7).** Each slice implements only its agreed
   acceptance criteria. Unrequested capabilities or work belonging to later
   slices are not silently added; ambiguities discovered during
   implementation are surfaced to the user instead of being guessed.
8. **Independent pre-merge review (R8).** Before a slice is merged, it
   receives one independent read-only review against its acceptance
   criteria and approved design. The review checks whether every criterion is
   genuinely met and proved by strong tests, whether any test or quality bar
   was weakened, whether unrequested scope was added, and whether the
   implementation follows the approved design. It produces a verdict with
   blocking and minor findings; all blocking findings must be resolved and
   accounted for before merge.
9. **Branch protection and completion guard (R9).** The workflow blocks
   direct commits to `main`, pushes to `main`, and any force push. While a
   slice is in progress and the working tree has changed, the workflow
   prevents the agent from finishing its turn until local checks pass,
   returning the failure output; after repeated consecutive failures, it
   stops blocking and hands control back to the human. When the working tree
   has not changed, no redundant check is run.
10. **Defect triage and prioritized fix slices (R10).** The `fix` stage
    classifies reported issues as defects against approved requirements,
    requests for new or changed requirements, or non-issues — asking the
    human only when approved requirements leave the answer unclear.
    Confirmed defects are added as prioritized fix slices linked to their
    issue numbers so merging closes them; requests outside approved
    requirements are directed to `spec` rather than added to the backlog.
11. **Accepted release cut (R11).** The `release` stage prepares a
    versioned release by updating the changelog, tagging it, archiving
    completed slices, and generating a release report that maps every
    requirement to its result, proving tests, known limits, release token
    usage, and the version in which it was released. Archiving moves every
    completed slice into `docs/backlog/vX.Y.Z.md` and leaves
    `docs/backlog.md` as a new, empty `Draft` backlog for the next version;
    archived slices continue to count as serving their requirements.
    Requirements and architecture are not archived: they stay `Approved`
    across releases and are set back to `Draft` only when the next version
    actually changes them, at the start of the `spec` or `design` stage that
    owns them. The release is tagged according to project configuration, and
    a failed deployment advances to the next patch version instead of moving
    an existing tag. Accepting the release report is the human's act that
    closes the release. The release stops at the acceptance gate until the
    human explicitly approves it.
12. **Per-step token usage visibility (R12).** At the end of every workflow
    step (stage run, slice build, fix, release, and independent review), the
    workflow displays the step's token usage to the human, separated into
    input, output, cache read, and cache write — plus reasoning tokens and
    cost when reported by the harness — and provides a summary command for
    project-wide totals by step and role. Any metric not reported by the
    harness is shown as `n/a`, never as zero or an estimate. Usage reporting
    is shown to the human without entering the agent's conversation context.
13. **Complete v1 pi experience and self-hosting (R13).** The first release
    ships as an installable project-local pi package capable of taking a
    fresh project from `spec` through an accepted `v0.1.0` release, remains
    inert in repositories that have not adopted `loom`, and is developed
    using its own workflow, commands, and gates.

## Non-Functional Requirements

User-visible quality attributes and operational constraints.

14. **Turnaround efficiency and quality-first cost control (R14).** Slice
    execution minimizes serial agent handoffs and redundant context
    cold-starts so that slices complete promptly even on fast or lower-cost
    models. Mechanical verification (traceability, red-before-green,
    anti-weakening, gate checks) runs deterministically without model calls.
    Independent review runs at most once per unchanged commit and reuses its
    saved result when a slice is resumed. Quality always outranks cost:
    efficiency measures never drop tests, suppress findings, weaken checks,
    or silently truncate required context. Stage effort follows the same
    policy: `.loom` may map each workflow stage to a thinking level from
    `off`, `minimal`, `low`, `medium`, `high`, and an unmapped stage runs at
    `medium`. The adapter applies the level and preserves a level the human
    chose during the session.
15. **Deterministic and offline verification (R15).** All automated checks,
    tests, and CI jobs run deterministically offline with zero model API
    calls and zero network access.
16. **Harness portability and non-interference (R16).** Workflow rules and
    behaviors are consistent across coding-agent harnesses, and adding
    support for additional harnesses (such as Claude Code, opencode, or
    codex) does not require rewriting workflow rules. The workflow never
    disables native harness capabilities (such as subagents or tools) beyond
    enforcing its explicit safety gates.
17. **Zero-install core portability (R17).** On macOS and Linux developer
    machines and CI environments with `python3` available, core project
    checks and workflow enforcement run without requiring external package
    installation.
18. **Plain-text, repository-local state (R18).** All user-visible workflow
    state — configuration, requirements, design, backlog, changelogs, and
    release reports — is stored in plain-text versioned files inside the
    repository, requiring no hosted service or external database.
19. **Code quality and architectural integrity (R19).** Code produced under
    the workflow conforms to the project's approved design and module
    boundaries: responsibilities are cleanly separated, core logic remains
    free of harness-specific or UI-specific concerns, and declared dependency
    directions are enforced by automated checks rather than convention alone.
    Automated static quality checks (formatting, linting, and type checking
    where the toolchain provides them) run as part of standard verification
    with justified rules, and tests verify behavior through public interfaces
    across both main paths and key failure cases.

## Slice Delivery Requirements

20. **Automated pre-merge slice delivery (R20).** After a slice's independent
    review (R8) is approved and every required CI check passes, the agent opens
    a pull request, waits for the required checks to pass, squash-merges the
    pull request into `main`, deletes the slice branch, and updates the local `main`
    checkout. No separate human review of each slice is required; the
    independent review in R8 is the per-slice review gate. Slice delivery never
    force-pushes, bypasses required checks, or merges with unresolved blocking
    findings. If a required check fails, conflicts arise, or the review is not
    approved, slice delivery stops and reports the failure to the human instead
    of merging. This automation does not remove the human-only approval gates
    for requirements, design/backlog, and release acceptance (R2, R11).

## Out of Scope

- A hosted service, web UI, or dashboard.
- Shipping integrations for harnesses other than pi in v1 (portability is
  required by R16; additional harness integrations arrive in later releases).
- Hosting models, building a custom coding-agent runtime, or auto-discovering
  stage commands as ambient skills.
- Generating language-specific CI or deployment pipelines beyond invoking the
  project's configured verification commands.

## Decisions

Recorded human decisions from the `spec` stage:

- **Verification and independence model (design direction)**: Main agent
  writes failing tests first and implements code in one warm session
  (red-before-green TDD), backed by deterministic verification checks and one
  fresh read-only independent reviewer per slice — replacing the earlier
  multi-subagent split (separate test-author + implementer + verifier +
  reviewer) that caused 84-minute slice turnaround in the prior prototype.
- **First supported harness**: `pi` only in v1, preserving harness-agnostic
  portability for future harnesses.
- **Document language**: English.
- **v1 capability scope**: Full workflow (all five stages, human approval
  gates, requirement-to-test traceability, per-step token usage reporting,
  branch protection, completion guard, self-hosting, and release
  acceptance).
- **Requirements discipline**: `docs/requirements.md` strictly contains
  user-visible functional and non-functional requirements; architecture,
  protocols, module layout, and role contracts are deferred to `design`.
- **Approval input matching**: Standalone approval responses (`approve`,
  `approved`, case-insensitive, with optional surrounding whitespace or
  trailing punctuation) approve pending gated artifacts; non-standalone
  messages pass through unchanged.
- **Five-stage cycle and release cut (ADR 0007)**: `slice` selection folds
  into `build`; requirements and architecture are version-independent and are
  never archived or marked done; release archives the backlog and leaves a
  new `Draft` backlog, and the agent may reopen a gated document to `Draft`
  only at the start of the stage that owns it, never approving it.
- **Code quality bar**: Architectural conformance, automated dependency
  direction enforcement, static quality checks (format/lint/type), and
  public-interface testing are explicit non-functional requirements (R19).
- **Per-slice delivery automation**: after the independent review is approved
  and required CI checks pass, the agent opens a PR, watches the required
  checks, squash-merges, deletes the slice branch, and updates local `main`.
  A failing check, conflict, or unapproved review stops slice delivery and
  reports the failure. No separate human review of each slice is required;
  the human-only gates for requirements, design/backlog, and release
  acceptance remain.
