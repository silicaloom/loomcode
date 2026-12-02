# 0007: Five-stage cycle ending in a release cut

Status: Accepted

## Context

The six "stages" are not six states. `Project.stage()` returns only `spec`,
`design`, or `build`, so `loom status` can never report `slice`, `fix`, or
`release`. `stages/release.md` promises a between-releases state that no
command implements.

The `slice` stage produces no artifact and owns no gate: it reads `loom next`,
confirms the acceptance criteria, lists the proving tests and files, and marks
the slice `In progress` (R1, R18). It then stops and tells the human to start
`build` in the same warm session, so one unit of work costs two human triggers
and two prompts for one uninterrupted session. It also reuses a word that
already names the backlog unit ("slice", S01-S11), so `loom next`'s "slice"
and the stage list's "slice" mean different things.

Release preparation is described but not unified: the backlog archive is
listed as an unimplemented `archive(project, version)` in the architecture,
tagging appears only as prose in the release prompt, and nothing defines what
the backlog looks like after a release. Because `docs/backlog.md` stays
`Approved` with every slice `Done`, the next version has no clean backlog to
build new features against. Treating requirements as version-scoped instead
would break the stable `R<n>` contract and permanently archived proof.

## Decision

### 1. Five stages, with slice selection folded into `build`

The stages are `spec`, `design`, `build`, `fix`, and `release`. The `slice`
prompt body becomes `## 1. Select the slice` at the top of `stages/build.md`:
read `loom next` and the completed notes, confirm every criterion is testable
and carries its `(R<n>)` marker, list the proving test names and files to
change, then mark the slice `In progress` and continue into red tests in the
same warm session. No new gate is introduced, and "slice" returns to meaning
only the backlog unit.

`Project.stage()` then reports a real state machine:

- `spec` while `docs/requirements.md` is not `Approved`;
- `design` while requirements are `Approved` but architecture or backlog is not;
- `build` once all three gated documents are `Approved`.

`fix` and `release` stay human-invoked entry points available once all three
gates are `Approved`; they do not add a state of their own. No stage runs on
the agent's initiative (R1).

### 2. Requirements and architecture are version-independent

Requirements are the cumulative contract of what the software must do. Their
`R<n>` ids never move, every requirement stays served and proved after
delivery (R4), and they are never archived or marked `Done`: "Done" would
imply a requirement can stop being tested, which is exactly the regression the
traceability gate exists to prevent. The version-scoped artifact is the
delivery report, which records for every requirement at which version it was
delivered and which tests prove it.

Architecture describes the system as it is, not as it was at a version, so it
too survives a release. It stays `Approved` and is reopened only when the
approved design actually has to change.

### 3. Release cut: tag, archive the backlog, reopen only what changes

1. `loom archive vX.Y.Z` refuses while any slice is not `Done`, copies every
   `Done` slice section verbatim (status, criteria, `Notes:`) into
   `docs/backlog/vX.Y.Z.md`, and leaves `docs/backlog.md` as the next
   version's backlog: its header, `Status: Draft`, and no slices.
2. The release is tagged with an annotated `vX.Y.Z` tag on the commit that
   carries the changelog, the archived backlog, and the delivery report. An
   existing tag is never moved; a failed deployment advances to the next patch
   version (R11).
3. Accepting the delivery report closes the release. It does not rewrite
   requirements or architecture and does not reopen them: they stay `Approved`.
   Only the backlog is left `Draft`, so `loom status` reports `design` and
   `next` reports `No slices planned.` until the human plans the next version.
4. Reopening is owned by the human-triggered stage that changes the document,
   and is never an approval:
   - `spec` may set `docs/requirements.md` back to `Draft` at the start of a
     new requirement round and rewrite it for the next version;
   - `design` may set `docs/architecture.md` and/or `docs/backlog.md` back to
     `Draft` when, and only when, the approved design or plan must change;
   - an agent may make those `Draft` transitions itself, but it can never set
     a gated document to `Approved` (R2).
   A document that needs no change keeps its `Approved` status, so a
   requirements-only round does not force architecture re-approval, and a
   slice-planned round does not force requirements re-approval.
5. `loom trace` counts slices from `docs/backlog.md` plus every archived
   `docs/backlog/*.md`. Archived slices keep old requirements served and
   proved, so `make check` stays green against the new empty backlog.
6. The write-protection rule makes reopening real instead of optional: while
   a gated document is `Approved`, an agent `edit` or `write` may only leave
   it `Draft`. A body edit that leaves a document `Approved` is blocked, so
   changing requirements, architecture, or backlog always requires an
   explicit `Draft` transition followed by human re-approval. The core
   commands that legitimately maintain an approved backlog's slice statuses
   (`loom set-status`, `loom archive`) keep doing so; only agent body edits
   must reopen first.

Because the reopened document is always `Draft`, a failed or abandoned round
leaves the workflow stopped at its gate rather than silently passing.

## Consequences

- One human trigger per slice instead of two, and one prompt instead of two
  for one warm session (R14).
- `loom status` reports a state that actually exists; the between-releases
  state is `design` (or `spec` after a requirements round), so
  `stages/release.md`'s "points to `spec`" becomes "points to `spec` or
  `design` depending on what the next version changes".
- Requirements history and `R<n>` ids stay stable across versions; delivery
  reports carry the per-version mapping instead of a second requirements
  document.
- Architecture is re-approved only when it changes, so routine releases do not
  demand busywork.
- "slice" is unambiguous again: a backlog unit, never a stage.
- Releasing leaves history in `docs/backlog/vX.Y.Z.md` instead of an
  ever-growing backlog, and the next version starts from a clean draft.
- Traceability must read archived backlogs, so `loom/trace.py` and the
  vendored checker gain that input; a missing archive scan fails `make check`
  after the first release.
- The write-protection rule gains one branch: for an `Approved` gated
  document it blocks any agent edit or write whose result stays `Approved`,
  and allows only a transition to `Draft`. `loom set-status` and `loom
  archive` are unaffected because they run through the core, not an agent
  edit tool. This closes the current hole where an agent can silently edit an
  approved document's body and leave it approved.
- Cost: `loom/stages.py` loses one stage name, `stages/slice.md` is deleted,
  `stages/build.md` grows a selection section, the pi adapter registers five
  stage commands, `stages/spec.md` and `stages/design.md` gain the reopening
  step, `loom/rules.py` gains the reopen-first branch, and the stage-count
  and write-protection tests move from six to five and grow one case.
- Rejected: keeping `slice` as a thin confirmation stop. It has no artifact,
  no gate, and the same session boundary as `build`, so it only adds a
  trigger. Rejected: keeping six commands and only renaming `slice` to
  `start`; it fixes the name collision but keeps a stateless stage and still
  leaves the status model at three states.
- Rejected: archiving or marking requirements `Done` per release. It would
  make `R<n>` ids version-local, break cumulative traceability, and stop
  regression proof.
- Rejected: auto-reopening requirements and architecture when a release is
  accepted. Reopening a document that does not change forces an unnecessary
  human re-approval and weakens the meaning of `Approved`.

## Requirement revisions for the next spec round

`docs/requirements.md` is `Approved`, so an agent cannot rewrite it; the
human applies these during `/loom:spec` and re-approves. Under the
reopen-first rule above, the agent must set it back to `Draft` before editing
its body.

Replace R1 with:

> 1. **Human-triggered workflow stages (R1).** The user drives the workflow
>    through five explicit stages — `spec`, `design`, `build`, `fix`, and
>    `release` — plus a status command, all invoked through the active
>    harness's command surface (e.g., `/loom:<stage>` and `/loom:status` in
>    pi). No stage runs on the agent's own initiative. `build` begins by
>    selecting and confirming exactly one backlog slice, so no separate
>    slice-selection stage exists. The status command reports the current
>    state — `spec` while requirements are not approved, `design` while
>    requirements are approved but architecture or backlog is not, and
>    `build` once all three are approved — plus every gate status and the
>    next planned slice. `fix` and `release` are human-invoked entry points
>    available once all three documents are approved; they are not states.
>    If a user invokes a stage whose prerequisite gate is not approved, the
>    workflow names the missing gate or prerequisite stage and stops.

Add these sentences to R2:

> Reopening an approved document to `Draft` is never an approval: an agent
> may reopen only the document its current stage owns, at the start of that
> stage, and only the human can approve it again. While a gated document is
> `Approved`, an agent edit or write that would leave it `Approved` is
> blocked; changing it requires reopening it to `Draft` first.

Replace R4 with:

> 4. **End-to-end requirement traceability (R4).** Every requirement carries
>    a number (`R<n>`), every planned slice's acceptance criterion names the
>    requirement it serves, and every acceptance criterion is proved by at
>    least one automated test carrying the same requirement marker.
>    Requirements are cumulative across releases: their identifiers never
>    move and they are never archived or marked done. Automated checks count
>    slices from the current backlog and its release archives, and fail when
>    a requirement is not served by any slice, when a criterion lacks a
>    requirement marker or proving test, or when a test references a
>    requirement that does not exist.

Replace R11 with:

> 11. **Accepted release delivery (R11).** The `release` stage prepares a
>     versioned release by updating the changelog, tagging it, archiving
>     completed slices, and generating a delivery report that maps every
>     requirement to its result, proving tests, known limits, release token
>     usage, and the version in which it was delivered. Archiving moves every
>     completed slice into `docs/backlog/vX.Y.Z.md` and leaves
>     `docs/backlog.md` as a new, empty `Draft` backlog for the next version;
>     archived slices continue to count as serving their requirements.
>     Requirements and architecture are not archived: they stay `Approved`
>     across releases and are set back to `Draft` only when the next version
>     actually changes them, at the start of the `spec` or `design` stage
>     that owns them. The release is tagged according to project
>     configuration, and a failed deployment advances to the next patch
>     version instead of moving an existing tag. Accepting the delivery
>     report is the human's act that closes the release. The release stops at
>     the acceptance gate until the human explicitly approves it.
