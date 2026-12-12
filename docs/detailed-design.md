# LoomCode Detailed Design — v0.1.0

| Field | Value |
|---|---|
| Status | Independently reviewed and merged into `release/0.1.0` by PR #6 (REQ-2.2, QG-2). No developer approval gate applies to this document |
| Date | 2026-12-12 |
| Requirements | [requirements.md](requirements.md) v0.1.0 (approved 2026-12-11; merged into `release/0.1.0` by PR #2 at `f700219`) |
| Architecture | [architecture.md](architecture.md) — approved by the developer 2026-12-12; approval binds to the exact revision merged into `release/0.1.0` by PR #3 (content commit `5746e50`, merge commit `296184a`) |
| Release plan / backlog | [release-plan.md](release-plan.md) |

> This document closes the items deferred in [architecture.md](architecture.md) §10,
> or converts them to scheduled implementation spikes with pre-designed fallbacks
> (§1, §13).
> Where it makes a within-architecture tradeoff, the rationale is recorded here for
> the reviewer (REQ-2.6). Anything that would change an architecture boundary is
> out of scope and must return to Stage 6 / REQ-6.2 re-approval.

## 1. Approach adopted

Three scopes for this pass were considered: full detailed design + release
plan/backlog (chosen by the developer 2026-12-12), skeleton-first, and
spike-first. The spikes (architecture §5.3 R-1, §7) are scheduled as the first
implementation stories (US-02, US-03 in [release-plan.md](release-plan.md))
rather than prerequisites, because their fallbacks are pre-designed in §6/§9/§13
of this document — the design does not depend on their outcome, only on which
fallback is selected.

One addition to the architecture's module table: a `ports/exec` interface
(run a declared command in a directory, capture output, enforce a timeout)
with an `adapters/exec-cli` implementation. The architecture's `core/verify`
must *run* the project's verification set (REQ-3.5); without an exec port the
core would either execute processes itself (forbidden by architecture §3.1
rule 1) or depend on agent claims (forbidden by architecture §6). This is a
detailed-design completion of §3/§9, not a boundary change: `core/verify`
depends only on the port interface. The `git-cli`/`gh-cli` adapters likewise
depend only on the `ports/exec` *interface*, injected by the composition root
— adapters never import each other (architecture §3.1 rule 2).

## 2. Plugin surface (architecture §10 item 1)

Server-part plugin (`Plugin.define`, id `loomcode`, Promise API; architecture
DEC-06). Registration uses the host transforms confirmed against the V2 plugin
documentation and installed OpenCode v2.5.1:

- tools: `ctx.tool.transform`, namespace `loomcode` (effective names `loomcode_<tool>`);
- agents: `ctx.agent.transform`;
- commands: `ctx.command.transform` (handlers invoke the same internal tool
  executors directly — a command handler cannot literally call a registered
  tool; the shared executor is the single implementation);
- skill: `ctx.skill.transform` (§9 below);
- permission deny layer: `ctx.permission.hook("evaluate")` (§6.3).

The composition root (`src/index.ts`, architecture §3.1) builds the adapters
and core services and injects them into `host/opencode.register(ctx, deps)`.
Transforms capture `deps`; tool executors call `core/workflow.decide` before
any side effect. State is read through the ports at execution time, never
captured in a transform closure.

### 2.1 Tool contract

- Input is a JSON object; `additionalProperties: false` on every schema.
  Shared patterns: `taskId` `^[a-z0-9][a-z0-9-]*$`, story ids `^US-[0-9]+$`
  (the backlog form used throughout the release plan, e.g. `US-04`);
  `commitSha` `^[0-9a-f]{40}$`; `version` `^\d+\.\d+\.\d+$` (the release
  branch `release/<version>` and tag `v<version>` are derived, never separate
  inputs — DEC-02).
- Output on success is `{ content }` text summarizing the decision and the
  recorded evidence reference. Refusals are returned as tool errors (never as
  success text) so the calling model sees the refusal and cannot mistake it
  for completion.
- Every mutating tool first loads and reconciles state (§4.2), then calls
  `decide`, then performs port operations, then appends evidence and saves
  state atomically. A crash between the port operation and the save is safe:
  the next call re-derives the outcome from Git/GitHub (NFR-2).
- Error shape: `loomcode: <CODE>: <human-readable reason>`; codes are fixed in
  `core/workflow` and asserted by tests (§11.3). Codes:
  `GATE_REFUSED` (a precondition predicate is false; reason names it),
  `STALE_EVIDENCE` (evidence bound to a superseded commit),
  `CONFIG_INVALID`, `GH_UNAVAILABLE`, `GIT_ERROR`,
  `BRANCH_PROTECTION_MISSING`, `STATE_CONTRADICTION`, `ESCALATED`,
  `TASK_ACTIVE`, `NOT_FOUND`.

Subjects: review, verification, and merge act on a *subject* —
`{ "subjectKind": "task", "taskId": "…" }` for a task PR, or
`{ "subjectKind": "release", "version": "0.1.0" }` for the release PR
`release/*` → `main` (DEC-07). The subject selects the stored PR/review/
verification record the tool operates on; gate predicates are otherwise
identical. Execution procedure for every mutating tool:

1. load state via `ports/state` (absent state ⇒ `NOT_FOUND`, except `loomcode_init`);
2. fetch Git/GitHub facts via the ports; run `core/state.reconcile` (§4.2);
3. `core/workflow.decide(state, action, input)` — refuse naming the failed
   predicate: `GATE_REFUSED` generally, except the specific codes take
   precedence where they apply (`TASK_ACTIVE` for an active-task predicate,
   `ESCALATED` for an escalated subject, `STALE_EVIDENCE` when the predicate
   fails because evidence binds to a superseded commit);
4. perform port operations (§7);
5. append evidence (§4.3), save state atomically.

### 2.2 Tools

| Tool | Stage | Inputs (required *) | Gate (`decide` predicates) | Side effects |
|---|---|---|---|---|
| `loomcode_init` | — | `releaseBranch*` (`release/<version>`), `stories*` (array of backlog ids, §2.4), `verification*` (object validated per §3) | No state exists, or state exists for the same release branch **and** the same `stories` and
    `verification` snapshot (idempotent re-init; differing values refuse —
    reset is a manual `.loomcode/state` deletion); `release/<version>` branch exists on the remote (§7.2 precondition) | Fails closed unless branch protection verifies on `main` and `releaseBranch` (§7.2). Creates `.loomcode/state/`, writes initial `state.json` incl. the story registry, ensures `.gitignore` contains `.loomcode/` (covers the state store and the
    §4.3 evidence inbox), writes `loomcode.json` (§3) and records the
    `verification` snapshot plus the config file's SHA-256 in state
    (`project.configSha256`, §4.1) for the §3 bootstrap rule. **Mutates no Git history**: file changes stay in the working tree for the normal PR path (architecture §2.1) |
| `loomcode_record_approval` | 1, 2, 6 | `kind*` (`requirements` \| `architecture`), `sourcePr*` (number) | `gh pr view <sourcePr>` (via `ports/github`) reports `state: merged` and a `mergeCommit` oid; that oid is reachable from `release/<version>`; no approval of the same `kind` already bound to a different oid in the
    current stage pass (a pass runs from entering the kind's gate until its
    approval binds; §2.5 — `loomcode_begin_change` starts a Stage-6 pass and
    clears the binding) | Binds the approval to the PR's **merge commit oid** (the exact merged revision, DEC-01; the PR head SHA is not sufficient — squash/merge commits differ). Drives the stage transitions in §2.5 |
| `loomcode_begin_change` | 6 | `kind*` (`requirements` \| `architecture`), `reason*` | Both approvals currently bound (Stage 6 entered); no change already open for `kind` (binding not already cleared) | Starts a new stage pass for `kind`: clears the standing approval binding (increments its `pass`, §4.1), drops the stage to that kind's gate (§2.5). A later `record_approval` for the newly merged revision re-binds and returns the stage per §2.5. Records a `developer-direction`-style evidence note of the reason |
| `loomcode_status` | 7 | — | — (read-only) | Returns `{initialized:false}` (success, not an error) before init; otherwise reconciles and returns stage, active task, story registry progress, open PRs, gate states, escalation state |
| `loomcode_start_task` | 3 | `taskId*`, `story*`, `title*`, `implementer*` (`main` \| `subagent`), `delegationRationale*` | Both approvals bound; no active task (`TASK_ACTIVE`); `story` ∈ story registry and not already bound to a merged task; base branch is `state.project.releaseBranch` (derived, not an input) | Creates `task/<taskId>` branch + worktree (§7.1) at the release branch tip; records the task (§8) |
| `loomcode_record_evidence` | 3, 4, 6 | `kind*` (`tdd-red` \| `tdd-green` \| `developer-direction` \| `note` \| `spike`), `sourcePath*` (path inside the task worktree, §4.3 protocol), `taskId` (required except `note`/`spike`) | Referenced file exists in the worktree; for a task, that task is active | Moves the file (copy, hash, remove source — §4.3) into the canonical evidence store; records `{name, kind, sha256, capturedAt, commitSha, treeSha}` (sha/tree computed by the plugin via `ports/git`); returns the evidence name for use by other tools |
| `loomcode_record_tdd` | 3 | `taskId*` | Active task; a `tdd-red` and a `tdd-green` evidence record exist for this task, red recorded **before** green, green's `commitSha` == current task HEAD, working tree clean | Binds TDD evidence to the task (§4.1). Red binds to the commit/tree at red-run time (tests predate the implementation commit); only green must equal HEAD — see §4.1 note |
| `loomcode_run_verification` | 3, 5 | subject (§2.1) | Task active (or release initiated, for a release subject); TDD recorded with green at HEAD (task subjects); working tree **clean** (verification of uncommitted code binds to nothing) | Executes the §3 set **from the base-branch config** (§3) itself through `ports/exec` in the task worktree (release subject: canonical checkout); stores full logs + summary as evidence (§4.3/§5); returns per-command pass/fail. The agent never supplies results |
| `loomcode_open_pr` | 4 | `taskId*` | Latest commit has TDD (green at that SHA) + verification evidence for that exact SHA; worktree clean | Pushes `task/*`; opens PR `task/*` → `release/*` via `ports/github` with the §4.3 PR-body format; idempotent. Every round transition then posts to the PR: `gh pr comment` after each review round (per-finding resolutions appended) and `gh pr edit --body-file` to refresh the durable-minimum summary (§4.3) |
| `loomcode_request_review` | 4, 5 | subject, `resolutions[]` (`{findingId, resolution}` — for a **blocking** finding the
    resolution is an evidence name or a commit SHA (a fix; deferral is not
    permitted, REQ-4.2a/QG-2); deferral rationale text is accepted only for
    `non_blocking` findings. Required for every previously raised blocking finding), `developerDirection` (evidence name; required iff the subject is escalated, §6.4) | Subject PR open; its head == latest subject commit; every prior blocking finding has a resolution entry; escalated subjects carry `developerDirection` | Spawns the reviewer session (§6.1), awaits it, validates its single submitted verdict, records the round bound to the reviewed SHA, posts the round summary to the PR (above) |
| `loomcode_submit_review` | 4, 5 | `roundId*`, `verdict*` (`pass` \| `changes_requested` \| `failed` — `failed` = no valid verdict from the session — recorded by the plugin
    itself via an internal path when the session submits nothing, twice,
    or for a stale round (§6.1); no caller check applies to that path), `findings[]` (`{id, severity:
    blocking\|non_blocking, summary, refs[]}`). `skillVersion` is **not** an
    input: the plugin stamps it from its constant (architecture §7, REQ-2.7)
    into the review record | Caller is the plugin-created reviewer session for `roundId` (tool context exposes `sessionID`/`agent` — verified by spike US-03, §6.1) | Records findings verbatim; advances the review loop (§6.4). The reviewer agent's only write-capable tool |
| `loomcode_record_resolution` | 4, 5 | subject, `findingId*`, `resolution*` (evidence name \| commit SHA for blocking findings; deferral
    rationale additionally allowed for `non_blocking` findings only) | Subject has a review round containing `findingId` with no resolution yet | Records the resolution durably in state + evidence, so `request_review`'s `resolutions[]` is a transport of already-recorded data, not the only copy |
| `loomcode_merge` | 4, 5 | subject | Subject commit: review passed with zero unresolved blocking findings **on that SHA**, verification passed on that SHA (task subjects also: TDD green at that SHA); GitHub reports mergeable; branch protection still verified (§7.2) | Calls `gh pr merge` once; records the merge and clears the active task (task subjects). GitHub's response is the final arbiter (REQ-4.3). Never merges with findings open at any round count (REQ-4.2b) |
| `loomcode_open_release_pr` | 5 | `version*` | Release initiated (§2.3); all registered stories merged | Opens `release/*` → `main` PR with release notes (§10); idempotent. Reviewed/merged via the subject tools above (DEC-07) |
| `loomcode_create_tag` | 5 | `version*` | GitHub confirms the release PR merged into `main` (`mergeCommit` known); existing tag `v<version>`, if any, points at that merge commit (else `GATE_REFUSED`) | Creates and pushes tag `v<version>` at the merge commit (DEC-02); looked up via `ports/git`/`ports/github` (§7.1) so retries are no-ops |

### 2.3 Commands

Commands are thin, developer-invoked entry points whose handlers invoke the
same internal executors as the tools (§2 opening) — they contain no gate logic:

- `/loomcode-status` → `loomcode_status` executor.
- `/loomcode-init` → collects `releaseBranch`, `stories`, and verification
  commands through `ctx.session.form` in the invoking session, then calls the
  `loomcode_init` executor.
- `/loomcode-release <version>` → `loomcode_start_release` executor, which is
  a thin recorded action (sets `release.initiatedBy: "developer-command"`,
  requires all stories merged). Release initiation must be a *developer*
  action (REQ-5.1); a command invocation in the developer's own session is
  the strongest signal the host API offers in v1. Residual risk (an agent
  inducing the invocation, or invoking the command path programmatically) is
  accepted for the solo-developer v1 scope and tested in US-12/US-13; the
  acceptance and review gates (DEC-07) still apply to the release PR.

### 2.4 Story registry

`loomcode_init`'s `stories` input is stored in state as
`project.expectedStories`. Predicates that referenced "the backlog" resolve
against this registry: `loomcode_start_task` requires `story` ∈ registry and
unused by a merged task; release initiation requires every registered story
bound to a merged task. The registry is the plugin's copy of
[release-plan.md](release-plan.md) §3 at init time; divergence between plan
and registry is visible in `loomcode_status` and is a Stage-6 change, not a
silent edit.

### 2.5 Stage transitions

`state.stage` is the highest gate stage entered; stages 3–4 loop per task.

| Event | Stage change |
|---|---|
| `loomcode_init` | → 1 |
| `loomcode_record_approval(requirements)` (merged, §2.2) | 1 → 2 |
| `loomcode_record_approval(architecture)` (merged) | 2 → 3 |
| `loomcode_start_task` | stays 3 (active task runs 3→4) |
| `loomcode_open_pr` | 3 → 4 for that task |
| `loomcode_merge` (task) | 4 → 3 (ready for next task) |
| `loomcode_start_release` (all stories merged) | → 5 |
| Gate 5 complete (tag created) | → 6-ready (idle; stage stays 5 until a Stage-6 change re-enters) |
| `loomcode_begin_change(kind)` (Stage 6) | clears that kind's approval binding, bumps its stage-pass counter, stage drops to that kind's gate (1 or 2) |
| `record_approval` for the re-merged revision | returns per the rows above (1→2→3 as applicable) |

Invalidated bindings on reconcile (§4.2) return the stage to the invalidated
approval's gate (requirements → 1, architecture → 2) and likewise clear the
binding, starting a fresh stage pass for that kind (the pass counter
increments) — so a normal Stage-6 change and an invalidated binding converge
on the same re-approval path. A cleared binding is represented
in §4.1 as `{commitSha: null, sourcePr: null, recordedAt: null, pass: n}`
(the counter is retained; only the binding fields null out). Cascade:
a requirements-only Stage-6 change leaves the architecture binding
untouched, so re-binding requirements returns the stage straight to 3
(no re-recording of the standing architecture approval is needed or
accepted — `record_approval` with the same oid in a later pass is a
no-op success only if that pass was opened for that kind).

## 3. Project configuration — `loomcode.json` (architecture §10 item 3)

Exact schema (JSON, committed at the managed project's root). Command and
coverage values below are placeholders — actual values are per-project
(DEC-04, architecture §6) and, for LoomCode itself, stated only in §11.1:

```jsonc
{
  "schemaVersion": 1,
  "verification": {
    "commands": {
      "format":    "<shell command>",          // required
      "lint":      "<shell command>",          // required
      "syntax":    "<shell command>",          // required
      "unit":      "<shell command>",          // required; must emit the
                                               // coverage line (§5)
      "e2e":       "<shell command>",          // required
      "boundaries": "<shell command>"          // optional; required when the
                                               // approved architecture declares
                                               // automatic boundary checks (REQ-2.5)
    },
    "timeoutSecondsPerCommand": 600            // optional, default 600, 1..3600
  },
  "coverage": { "target": { "lines": "<number>" } }  // required, 0 < lines <= 1
}
```

Validation (fail closed, `CONFIG_INVALID`, architecture §6): parseable;
`schemaVersion` exactly `1`; unknown keys rejected (typos must not silently
disable a gate); five required commands present and non-empty; coverage
target in range. Coverage *exclusions* are deliberately not part of this
schema: they belong to the project's own coverage tool configuration
(e.g. Vitest), which the reviewer inspects under QG-5 — LoomCode gates only
on the emitted coverage value (§5). An earlier draft carried an `exclusions`
field that nothing consumed; it is removed rather than left decorative.

**Config source for verification (security):** `loomcode_run_verification`
reads `loomcode.json` from the **base/release branch commit**
(`git show <releaseBranch>:loomcode.json` via `ports/git`), never from the
task worktree — a task branch must not weaken its own command set or coverage
target before merge (QG-4/QG-6). A legitimate config change takes effect only
after it merges into the release branch, via the normal PR path. The working-
tree file is used only by `loomcode_init` (to write it) and by
`loomcode_status` (display). Commands are opaque strings run by `ports/exec`
(DEC-10).

**Bootstrap rule (fresh project, pre-first-merge):** on a new managed
project the release branch has no `loomcode.json` yet — `loomcode_init`
just wrote it to the working tree. Until a config-bearing commit merges
into the release branch, verification may fall back to the canonical
checkout's working-tree `loomcode.json` **iff** its SHA-256 equals
`project.configSha256` recorded by init at write time (§4.1). Lapse is
recorded, not re-derived: the first successful
`git show <releaseBranch>:loomcode.json` sets `project.configSource` to
`"base-branch"` persistently (§4.1) and the fallback is never used again;
if the file later disappears from the release branch, verification fails
closed (`CONFIG_INVALID`) rather than resurrecting the fallback. A task
branch still never
supplies config in either mode.

LoomCode's own values for this schema are the single normative statement in
§11.1 — this section defines the generic schema only and does not restate them.

## 4. State and evidence (architecture §4, §10 item 3)

### 4.1 `state.json` (schemaVersion 1)

```jsonc
{
  "schemaVersion": 1,
  "project": { "releaseBranch": "release/0.1.0", "defaultBranch": "main",
               "expectedStories": ["US-01", "…"],
               "verification": { "…": "the object as passed to init (§3 shape)" },
               "configSha256": "…", "configSource": "bootstrap-fallback" },
  "stage": 2,                                  // 1..7, transitions §2.5
  "approvals": {
    "requirements": { "commitSha": "…", "sourcePr": 2, "recordedAt": "…", "pass": 1 },
    "architecture": { "commitSha": "…", "sourcePr": 3, "recordedAt": "…", "pass": 1 }
  },
  "activeTaskId": null,                        // or a task id (REQ-3.1)
  "tasks": {
    "<taskId>": {
      "story": "US-04", "title": "…",
      "branch": "task/…", "worktree": "…",
      "implementer": "subagent", "delegationRationale": "…",
      "baseCommit": "…",
      "tdd": { "red":   { "commitSha": "…", "treeSha": "…", "evidence": "…" },
               "green": { "commitSha": "…", "evidence": "…" } },
      "verification": { "commitSha": "…", "result": "evidence/…" },
      "pr": { "number": 0, "url": "…" },
      "reviews": [ { "round": 1, "commitSha": "…", "verdict": "…",
                     "findings": [ { "id": "…", "severity": "blocking",
                                     "summary": "…", "refs": ["…"], "resolution": null } ],
                     "skillVersion": "…", "record": "evidence/…" } ],
      "fixCycles": 0,                          // §6.4 derivation + reset rule
      "status": "in_progress|pr_open|merged|escalated|needs_attention"
    }
  },
  "release": null                              // or { "version": "0.1.0",
                                              //   "initiatedBy": "developer-command",
                                              //   "pr": { "number": 0, "url": "…" },
                                              //   "verification": { "commitSha": "…", "result": "…" },
                                              //   "reviews": [ …same shape as task reviews… ],
                                              //   "fixCycles": 0,
                                              //   "status": "initiated|pr_open|merged|escalated|needs_attention",
                                              //   "tag": "v0.1.0" }
}
```

Escalation is the `status: "escalated"` value, not a separate boolean.
Note the split: `tdd.red` and `tdd.green` bind separately. Red runs *before* the
implementation exists, so it binds to the commit/tree at red-run time
(the test commit, or the worktree tree if tests are not yet committed);
green and verification bind to the implementation HEAD and must equal it at
`loomcode_record_tdd` / `loomcode_run_verification` / `loomcode_open_pr` /
merge time. `ports/state` (`adapters/fs-state`) implements load/save/
`putEvidence` over `.loomcode/state/` at the canonical checkout root
(architecture §4), with write-temp-then-rename atomicity.
`core/state.reconcile` is pure: saved document + facts fetched through
`ports/git`/`ports/github` → reconciled document + invalidated bindings.

### 4.2 Reconcile rules (REQ-7.2)

| Contradiction found on load | Reconciled outcome |
|---|---|
| Task HEAD ≠ `tdd.green.commitSha` / verification / review bindings | Green, verification, and review bindings invalidated (`STALE_EVIDENCE` on next gate call). Red is **not** invalidated by HEAD change (it predates implementation by design) |
| PR reported merged on GitHub, and the merged SHA (merge commit's second parent / head at merge) matches a passing review + verification | Record merge; clear `activeTaskId`; task `merged`; worktree/branch cleanup scheduled (§7.1) |
| PR merged on GitHub **without** passing review/verification bound to the merged head (ungated merge) | Task `needs_attention` with the missing gate named; never silently legitimized — a human decides how to proceed |
| PR closed without merge | Task `needs_attention`; no gate re-opens it automatically |
| Approval `commitSha` not reachable from `release/*`, or its PR no longer reports merged | Approval invalidated; stage returns to that approval's gate (§2.5) |
| Tag `v<version>` exists at the release merge commit | Recorded; `loomcode_create_tag` becomes a no-op success |
| Worktree/branch missing for the active task | `STATE_CONTRADICTION` surfaced via `loomcode_status`; gates refuse until a human resolves it |

### 4.3 Evidence protocol and PR-body format (architecture §4 durable minimum)

**Writing evidence.** Agent-run output (TDD logs, notes, spike transcripts)
reaches the canonical store only through `loomcode_record_evidence`
(§2.2): the agent writes output to `<worktree>/.loomcode/evidence-inbox/`
(inside the worktree, never committed — covered twice over: init's
root `.gitignore` entry `.loomcode/` (§2.2) and a self-ignoring
`.gitignore` (a bare `*` — deliberately no `!.gitignore` negation,
which would leave that file itself untracked and dirtying the tree in
exactly the pre-merge window this covers) the plugin writes into the inbox
on first use, so the guarantee holds in any worktree regardless of whether
the root entry has merged yet), and the plugin **moves** it to
`.loomcode/state/evidence/<name>` (copy, hash, then remove the inbox
source; on a failed copy the source stays and the call refuses) so a
recorded inbox file can never dirty the clean-tree gates (§2.2), computing
SHA-256 and capturing the
current `commitSha`/`treeSha`. Evidence names: `<taskId>-<commitSha7>-<kind>`
(kinds: `tdd-red`, `tdd-green`, `verification`, `review-<round>`,
`developer-direction`, `spike-<id>`, `note-<n>`); `.log` for raw output,
`.json` for the structured summary beside it. Plugin-run output
(verification §5, review records §6.1) is written by the plugin directly.
An agent can fabricate a log file's *contents*; it cannot fabricate the
recorded commit/tree binding, the ordering (red before green), or the
plugin-run verification — and fabricated TDD logs remain visible to the
independent reviewer, which is the QG-2 backstop. This residual is accepted
for v1 and recorded here.

**PR bodies and comments** carry only the durable minimum (architecture §4),
in this exact format; `loomcode_open_pr` creates the body, `gh pr comment`
appends each review round, `gh pr edit --body-file` refreshes the summary
after resolutions, so the PR record is complete even if local state is lost:

- Header: story id + title; links to requirements, architecture, and
  detailed-design sections touched (REQ-4.1).
- **Approvals:** approving revision SHA(s).
- **TDD:** red — failing test names (max 20, then `…and N more`) and failing
  count; green — passing count for the new/changed behavior.
- **Verification:** per-command `name: pass/fail (exit N, Xs)`, coverage
  `lines: X% (target Y%)`, and the last **200 lines or 8 KiB, whichever is
  smaller**, of each failing command's output, plus the SHA-256 of the full
  log. Truncation markers state the full digest so a reviewer can reopen the
  check from the evidence store.
- **Review:** per-finding `id`, severity, summary, resolution (blocking:
  evidence ref or commit SHA only — a deferral cannot appear here;
  non_blocking may additionally carry deferral rationale), reviewed
  commit SHA.
- **Skill:** applied skill version, referenced from architecture §7 (single
  normative home of id/version — this document does not restate the version).

## 5. Verification execution (`core/verify` + `ports/exec`)

`plan(config)` returns the ordered command list
(`format, lint, syntax, boundaries?, unit, e2e`) from the validated §3 config
read from the base branch (§3, incl. the bootstrap fallback); `boundaries` runs before `unit` so layering
violations fail fast. `loomcode_run_verification` executes them sequentially
in the task worktree through `ports/exec` (shell string, cwd = worktree,
per-command timeout from config; on timeout the process group is terminated
(SIGTERM, then SIGKILL after 5 s) and the result records `signal` instead of
an exit code). stdout and stderr are captured **separately**; the
merged (stdout+stderr, in order) stream is what lands in the evidence log
for display, while parsing below uses the retained stdout capture.

**Coverage contract.** The `unit` command is the owner: it must emit, as the
**last line of its stdout**, `loomcode-coverage: <value>` with
`0 <= value <= 1`. `evaluate` parses the last matching line of the unit
command's stdout; a missing, malformed, or out-of-range line is a **failed**
verification result (`coverage-line-missing`), never a pass. Stack-specific
coverage-to-line conversion is the project's own script (DEC-10; LoomCode's
is specified in §11.1). `evaluate(results, coverage)` passes only if every
command exits 0 (no timeout/signal) **and** the parsed coverage meets the
target. Pass/fail is data recorded by the plugin; agent claims are never
accepted (architecture §6).

## 6. Enforcement details (architecture §5.3)

### 6.1 Reviewer session construction (mechanics inferred by spike US-03)

`loomcode_request_review` creates a fresh session via
`ctx.session.create({agent: "loomcode-reviewer", permissions: <SS6.2 session
layer>})` (create-with-agent sets the agent at creation and
create+`switchAgent` also works on host v2.5.1 — turn-level ctx
confirmation exists for the switch path, step B; the create return omits
`agent` when created bare) and prompts it with a fixed
plugin-constructed template:

1. role + read-only constraint (no edits, no merge-capable tools);
2. the PR diff reference and reviewed commit SHA;
3. task notes, TDD and verification evidence summaries (§4.3 format);
4. prior rounds' findings and their resolutions (re-review, REQ-4.2a);
5. the approved requirements/architecture/story references;
6. the design-principles skill id + version to apply as rubric (REQ-2.7;
   version referenced from architecture §7);
7. output contract: exactly one **direct** `loomcode_submit_review` tool
   call (§2.2) — the prompt must say to call it directly and not via the
   execute/Code Mode search tool (US-03 F10: with a plain prompt the model
   submitted directly in one env and search-looped without submitting in
   the other — a codemode:false tool is absent from the Code Mode catalog;
   with the direct-call instruction it submitted exactly once in both).

Independence comes from prompt construction + read-only permissions (freshness
alone guarantees nothing — architecture §5.3 layer 2). Await mechanics
(US-03 F3): `ctx.session.prompt` returns an inbox ack in milliseconds and
does **not** await the turn; `ctx.session.wait({sessionID})` resolves when
the session goes idle (≤1 ms on an already-idle session, after the turn
otherwise — including a turn that never submits) but takes **no timeout
parameter**, so the plugin races `wait` against its own bounded timeout and
then reads `ctx.session.context` (messages array) to confirm exactly one
verdict was submitted for the current round; a session that submits
nothing, submits twice, or submits for a stale round is recorded as a
`failed` round (§2.2 verdict enum), never a pass: a `failed` round
satisfies no gate, does not increment `fixCycles` (§6.4), and must be
superseded by a completed round on the same SHA before merge.

Caller verification for `loomcode_submit_review`: the tool executor checks
the calling `sessionID`/`agent` from the tool context. US-03 verified this
identity in practice (execute ctx equals the created session and its agent,
both envs) — the executor check is the primary mechanism, with the §6.2
session permissions (deny every other write-capable `loomcode_*` action)
as the structural layer and `roundId` validation against the one
outstanding round beneath both. Either way the architecture (§5.3 layers
1–3 + GitHub layer 4) is unchanged.

### 6.2 Agents registered

Agent definitions use the host agent transform; `Agent.Info` carries a
permissions ruleset (V2 does not document a separate per-agent tool
allowlist — the ruleset below *is* the mechanism). US-03 inferred the
evaluation mechanics (report F4–F9; consistent with all 52 battery
outcomes and the tool-originated checks, not host-source-verified): the
resolved agent array is ordered
`[transform entries][host/global config entries][project-config agent
entries]` and the **last matching rule wins** (pattern specificity does not
rescue an earlier entry); a final `deny` short-circuits before the §6.3
evaluate hook (assert-observed, report F5); **session-create permissions
evaluate above the agent ruleset and above project-config** (battery:
session deny over config allow, session allow over agent deny, on
shell/edit/plugin-tool/subagent actions; a session deny held even against
an assert naming a different agent). Registration
paths therefore rank: transform denies (final only where no later layer
matches — environment-dependent) < host/global config < project-config
agent permissions (final, but not plugin-owned) < session permissions
(final **and** plugin-controlled). Actions with no matching rule resolve
`ask` on transform-created agents — which stalls a headless session — so
every action the reviewer legitimately needs is allowed explicitly below.

- `loomcode-reviewer` — `mode: "subagent"`; two layers, both required:
  1. *Agent registration (transform)*: `edit` denied, `shell` denied,
     read-class actions allowed over the worktree, `loomcode_submit_review`
     allowed — registration evidence in the OC-12 sense: final only where
     no later config layer matches (US-03 m2/m3: on a host whose global
     config allows/`ask`s shell, a transform-only shell deny does not
     confine the reviewer). Exact action names for read-class tools are
     pinned by US-10 against the installed host (`read` is pinned by
     US-03; glob/grep-class names are not).
  2. *Session permissions (primary enforcement)*: `loomcode_request_review`
     creates the reviewer session with permissions denying `edit`, `shell`,
     and `subagent` (US-03 F9: delegation to a differently-ruled subagent
     otherwise escapes agent-local denies) and denying every write-capable
     `loomcode_*` tool action, while explicitly allowing
     `loomcode_submit_review` and the read-class actions (both sides
     battery-pinned on analogous actions, report F6). Every loomcode tool
     carries `options.permission` naming its action (US-03 F7 at its
     stated strength: the action asserts deterministically under the
     ruleset, and a permission-named tool was called under an allow-final
     agent but not under a deny-final one — catalog-filtering vs call-time
     gating not separable from the transcripts; an optionless plugin tool
     is callable under the agents tested regardless of ruleset entries).
     `submit_review` additionally carries the executor caller check of
     §6.1, which remains primary for tool-level enforcement. US-10 must
     demonstrate a successful submit inside a permissions-carrying
     reviewer session end-to-end (US-03 step E elicited none — report
     F6/F10). The §6.3 patterns match *shell* commands and remain the
     layer for non-reviewer agents; they are not the mechanism for
     loomcode-tool restriction here.
- `loomcode-implementer` — `mode: "subagent"`, full edit/test permissions
  for delegated tasks (REQ-3.4); the §6.3 deny patterns apply to it like
  every agent. Invocation path: the main agent delegates by creating/
  switching a session to this agent (documented session APIs), or works
  directly — `loomcode_start_task` records which happened (§8).

### 6.3 Permission deny patterns (layer 3, documented `effect: "deny"`)

`ctx.permission.hook("evaluate")` runs after the host ruleset produces its
initial effect, for `allow` and `ask` decisions alike (US-02 c4/c6), and sets
`effect: "deny"` — with a reason naming the LoomCode tool to use instead —
when the event matches. US-03 inferred the boundary US-02 c9/OC-12 raised
(report F4/F5): the hook fires **only when the resolved effect is not
already deny** — a final deny from any layer (config, session, or an
uncontested transform entry) short-circuits before the hook (assert-
observed across all battery cases; tool-originated calls observed from
the allow/ask side only, report F5), while an `allow`/`ask` final (e.g.
US-02 c9's global `echo * allow` winning over the transform deny by array
order) reaches it with that effect in `effectIn`.
This design relies on exactly that: ruleset-final denies need no hook, and
the matcher governs everything the rulesets let through. Shell
spelling is pinned by US-02 (F4): `action` is `"shell"` and `resources` is
the single-element array `[full command string]` (tool-originated events
also carry `agent` and `source:{type:"tool",…}`; assert-originated events
carry only caller-supplied fields — the matcher depends only on
`action`/`resources`). The matcher inspects the command string in
`resources[0]`:

- shell commands matching `git push` with a refspec targeting `main` or
  `release/*`, any `--force` push, and any tag push (`git push … tag`,
  `git push origin v*`);
- shell commands matching `gh pr merge`, `gh api …/merges`, or `gh release`
  create/tag operations.

Residual bypass (e.g. writing a script file that pushes) is accepted in v1
exactly as architecture §5.3 R-1 describes: layer 4 (GitHub branch
protection, §7.2) is the backstop that does not depend on agent behavior.
US-02 resolved R-1 ([spike report](spikes/us-02/report.md), transcripts in
`docs/spikes/us-02/transcripts/`): throws from `tool.execute.before` (for
plugin and built-in tools, earliest in the pipeline) and from
`shell.create.before` (before permission evaluation) both blocked in the
single probe run per shape on host v2.5.1, with the throw message surfaced
to the model. Nothing in this design
*requires* them — §6.3 rests on the documented permission-hook deny above —
but they are proven-available reinforcement US-11 may add without redesign.
Cross-plugin hook ordering was not tested (US-02 limits).

### 6.4 Review loop (`core/review-loop`)

State per subject: rounds list (§4.1), `fixCycles` = number of
`changes_requested` rounds followed by a fix commit. Rules implement
REQ-4.2a/4.2b directly: a pass binds to its exact SHA; any newer commit
invalidates verdict, green TDD, and verification for merge purposes;
resolutions are recorded via `loomcode_record_resolution` and must be
present for every prior blocking finding before the next round is requested
(a re-review with an unaddressed blocking finding is refused by `decide`,
not left to reviewer diligence). After 3 unsuccessful fix-and-re-review
cycles the subject is `escalated`, gates refuse `loomcode_merge` with
`ESCALATED`, and `loomcode_status` surfaces the finding history. Resuming
requires a `developer-direction` evidence record (recorded in the main
session where the developer gave the direction) passed to the next
`loomcode_request_review`; escalation never converts into a merge.
Acceptance of that request resets the subject: `status` leaves `escalated`
and `fixCycles` resets to `0` (a fresh escalation window — the finding
history is retained in the rounds list, only the counter restarts).
`fixCycles` is stored state (§4.1), incremented when a `changes_requested`
round is followed by a fix commit, derived — never hand-set — by
`core/review-loop`. Remember §2.2's resolution rule: a blocking finding
closes only with fix evidence/SHA plus a passing re-review; deferral
rationale closes `non_blocking` findings only. The reset is at
acceptance by design: a `failed` round right after a developer-directed
resume leaves the subject de-escalated with its fresh window (no second
`developerDirection` needed) — merge stays blocked regardless, since a
pass on that SHA is still required.

## 7. Git and GitHub adapters (architecture §5.1/§5.2)

### 7.1 Exact operations

`adapters/git-cli` argv (executed through the injected `ports/exec`
interface; `ports/git` surface):

- locate: `git rev-parse --git-common-dir`, `git rev-parse --show-toplevel`,
  `git branch --show-current`, `git rev-parse HEAD`, `git status --porcelain`;
- config read: `git show <releaseBranch>:loomcode.json` (§3);
- worktree/branch: path derived deterministically as
  `<canonical-root>/../.loomcode-worktrees/<taskId>` (refuse if it exists);
  `git worktree add -b task/<id> <path> <baseCommit>`;
- cleanup (after merge recorded): `git worktree remove <path>`,
  `git branch -d task/<id>` (remote branch deletion is left to GitHub's
  auto-delete setting; recorded as a note, not an operation);
- push/tag: `git push -u origin <branch>`, `git tag <tag> <sha>` +
  `git push origin <tag>`; tag lookup `git ls-remote --tags origin v<version>`
  (also cross-checked via `gh api repos/{owner}/{repo}/tags`).
- Every operation returns structured data or a `GIT_ERROR` with stderr tail;
  no partial success is reported.

`adapters/gh-cli` argv (`ports/github` surface), all with `--json` parsing and
fail-closed errors when `gh` is missing/unauthenticated (`GH_UNAVAILABLE`):

- `gh pr create --base <release> --head <branch> --title … --body-file …`
- `gh pr list --head <branch> --json number,url,state,headRefOid,mergeCommit`
- `gh pr view <n> --json number,state,mergeable,headRefOid,mergeCommit,url`
- `gh pr comment <n> --body-file …` and `gh pr edit <n> --body-file …` (§4.3)
- `gh pr merge <n> --merge` (only from `loomcode_merge`, §2.2)
- `gh repo view --json nameWithOwner` — resolves `{owner}/{repo}` once;
  the slug is then substituted into every `gh api repos/{owner}/{repo}/…`
  path in §7.2.
- protection/rulesets: §7.2 algorithms.

Stub-`gh`/`git` executables on `PATH` are the e2e test seam (architecture §8).

### 7.2 Required branch protection (layer 4, architecture §5.3)

**Precondition:** the `release/<version>` branch exists on the remote
(`loomcode_init` refuses with a message saying so — a pattern ruleset alone
protects the branch once created, but init must be able to *verify* the
named branch). For `main` and the release branch, initialization verifies,
through `ports/github`, in this order:

1. **Rulesets:** `gh api repos/{owner}/{repo}/rulesets`, evaluated for
   rulesets whose conditions target the branch (branch name or pattern).
   Pass requires an applicable ruleset enforcing **all** of: pull-request
   requirement (with at least 0 required approvals — review *existence* is
   QG-2's job, GitHub's is the PR gate), force-push block, deletion block,
   and no bypass actors other than repository administrators.
2. **Classic protection** (only if no applicable ruleset exists):
   `gh api repos/{owner}/{repo}/branches/<branch>/protection` must report
   `required_pull_request_reviews` present, `allow_force_pushes.enabled:
   false`, `allow_deletions.enabled: false`. (The 404 this endpoint returns
   for a branch covered only by a ruleset is exactly why rulesets are
   checked first; an unevaluable check is a failure, not a pass.)

Status-check requirements are the project's choice (CI is optional) and are
not mandated by LoomCode. If verification fails or cannot be evaluated,
`loomcode_init` and all Stage-4/5 tools fail closed with
`BRANCH_PROTECTION_MISSING`; nothing silently proceeds. "Direct pushes not
allowed for the checking identity" is checked as far as the API honestly
allows: the ruleset/protection fields above plus bypass-actor inspection —
the doc does not claim a per-identity push test the API cannot perform.

## 8. Task delegation heuristic (REQ-3.4, architecture §10 item 4)

`loomcode_start_task` requires `implementer` + `delegationRationale`. Decision
rule of thumb recorded in the task notes:

| Delegate to fresh subagent when | Keep in main agent when |
|---|---|
| Task context is fully in docs/backlog; main-session context adds noise | Task builds directly on a long debugging/design conversation in this session |
| Task is large and self-contained; fresh context protects the main session | Task is small or tightly coupled to the preceding discussion |
| Independence matters (review-adjacent work) | The rationale itself is the recent conversation |

The recorded rationale is free text plus the `implementer` enum; the reviewer
checks only that it exists and is plausible (REQ-3.4 AC), never which choice
was made.

## 9. Design-principles skill (architecture §7, DEC-11)

Architecture §7 is the single normative home of the skill id and its
versioning; this section specifies only the detailed-design mechanics and
does not restate the version (examples elsewhere that show a version are
illustrative). Content: `SKILL.md` in `skills/design-principles/`: REQ-2.4
(a)–(e) checklist — boundary/interface/dependency checks; coupling/cohesion
judgment; overengineering test ("cite the requirement/story justifying each
abstraction"); deep-module decomposition checklist; exception recording
format (boundary adapters only, REQ-2.4e). Registered at plugin setup via
`ctx.skill.transform` `editor.add` with all `Skill.Info` fields the host
requires — `id`, `name`, `description`, `path` (resolved package
`SKILL.md` path), and `content` read **as data** by the composition root
(architecture §3.1 rule 5). US-03 confirmed a project-local skill with the
same id **does** override the plugin's entry, silently (discovered at
`.opencode/skills/<id>/SKILL.md`, `.opencode/skill/<id>/SKILL.md`, and
`.opencode/skills/<id>.md`; a project-root `skills/` directory is not
discovered) — so the guard is required, not precautionary:
`loomcode_status` warns when `ctx.skill.list()` shows the skill id bound to
a `path` other than the plugin's own SKILL.md (US-07 owns the status
surface; detection data verified in US-03 F1). Duplicate `editor.add` of
one id within a transform is last-wins with no error. Applied version is
recorded in PR evidence (§4.3).

## 10. Release mechanics (architecture §10 item 5, DEC-02)

Release-notes format (PR body of `release/*` → `main`, generated from state):

```markdown
## Release v<version>
### Stories merged
- <US-id> <title> (PR #n, commit <sha7>)
### Verification
- <per-command summary for the release head> (evidence refs)
### Reviews
- <skill version applied; escalations, if any>
### Approvals
- requirements <sha7>, architecture <sha7>
```

The release PR is a review/merge *subject* (§2.1): `loomcode_run_verification`
(release subject) → `loomcode_request_review` → `loomcode_merge` (release
subject; who merges: the plugin, through the same gate as task PRs, DEC-07).
`loomcode_create_tag` then runs only after GitHub confirms the merge
(`mergeCommit` from `gh pr view`), exactly one tag `v<version>` at that
commit; idempotent on retry (NFR-2).

## 11. LoomCode's own quality set (architecture §6, §8)

This section is the **single normative home** of LoomCode's own values
(architecture §6 proposed them; §3 above is the generic schema and does not
restate them).

### 11.1 Package and scripts

Single npm package, ESM, `exports: { ".": "./src/index.ts" }` for development
loading; packaged-artifact load verification is US-13. Scripts wired to the
§3 commands: `format:check` (Prettier `--check`), `lint` (ESLint),
`typecheck` (`tsc --noEmit`), `boundaries` (dependency-cruiser),
`test:unit`, `test:e2e` (Vitest `unit`/`e2e` projects). Coverage wiring:
`test:unit` runs Vitest with the V8 coverage provider writing
`coverage/coverage-summary.json`, then `scripts/coverage-line.mjs` reads it
and prints the §5 `loomcode-coverage:` line as the final stdout line — i.e.
`test:unit` is the §5 owner command for this repo, not a separate step.
Coverage target: **≥ 0.80 lines** over `src/**`; exclusions live in the
Vitest configuration in this repo (only `src/**/*.d.ts`, type-only) and are
reviewed there (QG-5). `loomcode.json` for this repo is created by US-01
with exactly these commands and target.

### 11.2 Dependency rules (architecture §3.1, AC-2.5)

Checked into `.dependency-cruiser.cjs`, enforced by the `boundaries` command:
rules 1–6 of architecture §3.1 verbatim (rule 4 is already `no-circular`).
The AC-2.5 proof
(a deliberate core→adapter import in a scratch copy fails the set) is an e2e
test in **US-01** (single owner).

### 11.3 Testing strategy mapping

Unit (Vitest): `core/workflow` gate matrix covering every AC in requirements
§5 as decision tests; `core/review-loop` escalation boundaries (REQ-4.2b);
`core/state` reconcile table (§4.2); `core/verify` evaluation including the
coverage-line contract (missing/malformed line fails). Adapter tests: stub
`git`/`gh` executables asserting exact argv and parsed `--json`, including
failure modes. E2E: ephemeral repo + stub `gh` + fake `loomcode.json` driving
two consecutive serial tasks, a deliberate design-principle violation blocking
merge, and kill/restart resume (acceptance checklist §10 items 3–7); one
integration test loads the built plugin in a real OpenCode process and lists
its tools/agents/skill (US-01); packaged-artifact load is US-13. TDD
red/green evidence applies from the first implementation story (QG-3);
the spike stories US-02/US-03 change no product behavior, so QG-3 is N/A
for them — their scripted transcripts are the test evidence (release
plan US-02/US-03).

## 12. Bootstrap and manual phase (REQ-7A.1/7A.2)

Until each automated step ships, LoomCode's own development performs it
manually with the same evidence (§4.3 formats) in PR bodies — as done for
PRs #2, #3, #5. Adoption log (manual → automated, per step) is maintained in
[release-plan.md](release-plan.md) §4 and updated by the story that ships the
automation. This detailed-design PR itself is manual-phase work — drafted by
the main agent, independently reviewed from a fresh context, merged after
review; it requires no developer approval (REQ-2.2), but the developer's
scope decision (full design, 2026-12-12) is recorded in §1.

## 13. Open spike questions carried into implementation

| Spike | Story | Question | Design impact if the answer is "no" |
|---|---|---|---|
| US-02 (R-1) | Hook-blocking + permission hook action spelling | Do `tool.execute.before` / `shell.create.before` throws reliably block execution? What `action`/`resources` does the evaluate hook see for shell commands? | **Resolved by US-02** ([report](spikes/us-02/report.md)): both throws blocked in the single probe run per shape (tool hook earliest, shell-create before permission); spelling pinned (`action:"shell"`, `resources:[command]`). No change to §6.3's basis (documented permission deny + §7.2 backstop). One new finding handed to US-03: transform-registered configured denies lost to host defaults and the evaluate hook still ran (OC-12 — mechanism inferred by US-03: last-match over `[transform][global][project-config]` layers; the hook fires only on non-deny finals) |
| US-03 | Skill precedence, reviewer mechanics, caller identity, per-agent permissions | Does a project-local skill with our id override the plugin registration? Can tool executors identify the calling agent/session? Does `ctx.session.wait` reliably await reviewer completion? Are per-agent permission rulesets enforced as §6.2 requires? (incl. OC-12 precedence: how to register denies that actually win over host defaults?) | **Resolved by US-03** ([report](spikes/us-03/report.md), transcripts in `docs/spikes/us-03/transcripts/`): local skill shadowing is real → `loomcode_status` foreign-path warning (§9, owner US-07). Caller identity verified → executor check primary (§6.1). `wait` works but has no timeout parameter → plugin-side bounded race + context confirm (§6.1). Permissions: last-match over `[transform][global][project-config]` layers, session permissions above all (battery-observed both sides; US-10 demonstrates tool-originated submit under session perms) → §6.2 enforcement = transform registration + session-create permissions + permission-named tools; §6.3 deny-pattern fallback not needed as the reviewer mechanism (it remains the shell layer for all agents) |
