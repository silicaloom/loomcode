# LoomCode Release Plan — v0.1.0

| Field | Value |
|---|---|
| Status | Independently reviewed and merged into `release/0.1.0` by PR #6 (REQ-2.2, QG-2); entry gates satisfied — implementation stories in SS3 proceed serially |
| Date | 2026-12-12 |
| Requirements | [requirements.md](requirements.md) v0.1.0 (approved; PR #2) |
| Architecture | [architecture.md](architecture.md) (approved 2026-12-12; PR #3 merged into `release/0.1.0`) |
| Detailed design | [detailed-design.md](detailed-design.md) |
| Release branch / tag | `release/0.1.0` / `v0.1.0` (DEC-02) |

## 1. Release goal

LoomCode v0.1.0 is a working OpenCode V2 server-part plugin that enforces the
seven-stage workflow ([idea.md](idea.md)) deterministically for a solo
developer: approval-bound gates, serial tasks in worktrees, TDD + local
verification evidence, fresh-context independent review with a re-review loop,
gated auto-merge, release PR + tag after merge, and resume-after-restart
against Git/GitHub truth (requirements §10 acceptance checklist).

Non-goals for this release are exactly requirements §2.2: no team workflows,
no parallel tasks, no non-GitHub forges, no Claude Code/Codex hosts, no
mandatory CI, no TUI/GUI plugin parts (architecture §2).

## 2. Entry and exit gates

**Entry (satisfied):** requirements approved and merged (REQ-1.6);
architecture approved and merged (REQ-2.1, 2026-12-12); this plan and the
detailed design independently reviewed (REQ-2.2).

**Exit:** every story in §3 merged `task/*` → `release/0.1.0` with TDD and
local-verification evidence and a passing independent review (QG-2/3/4);
the acceptance checklist evidenced per item below; developer acceptance
testing and release initiation (REQ-5.1); release PR `release/0.1.0` →
`main` independently reviewed (DEC-07) and merged through the plugin gate;
exactly one tag `v0.1.0` created after GitHub confirms that merge (REQ-5.3).

Acceptance-checklist evidence map (requirements §10) — no single story
"demonstrates" the whole list:

| Item | Evidence |
|---|---|
| 1. Requirements elicitation + approval-before-architecture | This project's manual history: PR #2 (approved requirements merged), PR #3 (architecture after that merge) |
| 2. Architecture → reviewed release plan/backlog with declared design checks | PR #3; this plan + detailed-design PR (architecture §3.1/§3.2 declarations) |
| 3. Two serial tasks, worktrees, TDD + verification evidence | US-13 acceptance run |
| 4. Independent review/re-review, gated auto-merge, design-violation blocks | US-10/US-11 behavior, exercised end-to-end in US-13 |
| 5. Acceptance → release PR → tag after merge | US-12 flow, exercised in US-13; the real v0.1.0 release itself |
| 6. Requirements change re-enters approval; in-scope fix flows normally | US-07 decision tests (gate behavior) + the ephemeral Stage-6 scenario in US-13 (live change only if one occurs before release) |
| 7. Kill/restart resume without repetition or stale trust | US-06 reconcile tests + US-13 kill/restart run |
| 8. LoomCode built under the same gates, manual→automated logged | This project's PR history + §4 adoption log |

## 3. Backlog — user stories

Each story is one task (REQ-2.3): one worktree, one `task/*` branch, one PR,
TDD red/green evidence before implementation (QG-3), full local verification
before the PR (QG-4), and one end-to-end-testable scenario. Stories run
**serially** in the order listed (REQ-3.1); dependencies are also the schedule.
Each story carries a `Status:` line — `Todo`, `In progress`,
`In review (PR #n)`, or `Done (PR #n)` — updated when the story
starts, opens its PR, and just before merge (after review passes; the
`Done` flip lands in the same PR — adopted after US-02, whose separate
status PR #10 showed the merged-sha notation cannot be written before
the merge exists; earlier `Done (PR #n merged <sha7>)` lines keep their
notation as historical record, and the merge commit remains reachable
from the PR).

### US-01 — Plugin skeleton, own quality set, and design-principles skill content

*As a developer installing LoomCode, I load the plugin from `opencode.jsonc`,
see its tools/agents/skill registered, can run the repo's verification set
locally — including proof that a boundary violation fails it — and the
author/reviewer rubric (the design-principles skill) already exists to apply.*

- Scenario: fresh clone → `opencode` starts with the plugin →
  `loomcode_status` answers `{initialized:false}` → registered skill content
  at the architecture §7 version is listed with the expected id → verification
  commands run green on the skeleton, and the AC-2.5 scratch-copy violation
  (core importing an adapter) fails the `boundaries` command.
- Refs: DEC-03/04/06/10/11, REQ-2.5, REQ-2.7, QG-4, QG-8; detailed design
  §2, §9, §11.
- Depends on: — (first story; manual-phase PRs until US-08 lands).
- Status: Done (PR #7 merged `e59143a`).
- Note: deliverable includes the full skill *content* (architecture §7
  checklist), so US-10 can cite its version from day one; registration
  mechanics are the skeleton's, precedence is US-03's question.

### US-02 — Spike R-1: do V2 hooks block execution? (decision record)

*As the implementer of the enforcement layers, I know from evidence whether
`tool.execute.before` / `shell.create.before` throws block, and what the
permission evaluate hook sees for shell commands, so the design rests only
on documented behavior.*

- Scenario: throwaway plugin in a scratch project; scripted session attempts
  a denied tool call, a denied shell command, and a permission-evaluated
  shell action; outcomes recorded in a spike decision-record PR (merged
  report doc + session transcripts as evidence) that updates detailed
  design §6.3/§13. QG-3 is N/A here: the harness is a throwaway probe,
  not product behavior, so there is no behavior to TDD — its evidence is
  the scripted transcripts, reviewed like any spike result.
- Refs: architecture §5.3 R-1, §10; NFR-1.
- Depends on: US-01.
- Status: Done (PR #9 merged `9456eb4`).

### US-03 — Spike: skill precedence, reviewer mechanics, caller identity, per-agent permissions

*As the implementer, I know whether a project-local skill can shadow ours,
whether tool executors can identify the calling agent/session, whether
`ctx.session.wait` awaits a reviewer session reliably, and whether per-agent
permission rulesets are enforced — the four mechanics §6.1/§6.2 rest on.*

- Scenario: scratch project with a conflicting local skill of the same id +
  a plugin-created reviewer-style session submitting a verdict; results
  recorded as a spike decision-record PR updating detailed design
  §6.1/§6.2/§9/§13 (fallbacks chosen accordingly). Same QG-3 N/A framing
  as US-02 (no product behavior changes).
- Refs: architecture §7, §10; REQ-2.7.
- Depends on: US-01.
- Status: In review (PR #12).

### US-04 — Command-execution port + Git adapter (`ports/exec`, `adapters/exec-cli`, `ports/git`, `adapters/git-cli`)

*As the workflow core, I run declared commands and Git operations through
interfaces, testable without real subprocess effects escaping the tests.*

- Scenario: unit tests against stub executables assert exact argv/exit
  mapping for every operation in detailed design §7.1 (including timeout
  kill recording and `GIT_ERROR` shapes), and the exec port's timeout/signal
  behavior.
- Refs: REQ-3.2, AC-3.2; detailed design §1, §5, §7.1.
- Depends on: US-01.
- Status: Todo.

### US-05 — GitHub adapter + branch-protection verification (`ports/github`, `adapters/gh-cli`)

*As a managed project, initialization fails closed until `main` and
`release/*` are protected against direct pushes — enforcement that does not
depend on any agent.*

- Scenario: stub `gh` fixtures for classic protection and rulesets
  (present / absent / unevaluable / unauthenticated, per detailed design
  §7.2); `loomcode_init` refuses with `BRANCH_PROTECTION_MISSING` /
  `GH_UNAVAILABLE` until protection verifies; PR view fields
  (`mergeCommit`, `mergeable`, `headRefOid`) parse correctly.
- Refs: QG-6, NFR-6; architecture §5.3 layer 4; detailed design §7.2.
- Depends on: US-01, US-04.
- Status: Todo.

### US-06 — Filesystem state store + pure reconcile (`core/state`, `adapters/fs-state`)

*As the plugin after a crash or restart, I resume from saved state only
where Git/GitHub still agree with it — never repeating a completed merge or
trusting a review of a superseded commit.*

- Scenario: table-driven unit tests for every row of detailed design §4.2
  (including the ungated-merge → `needs_attention` row), plus atomic-write
  behavior (torn write leaves previous state intact).
- Refs: REQ-7.1/7.2, AC-7.1/7.2, NFR-2, NFR-3; DEC-05.
- Depends on: US-01, US-04, US-05 (fact sources).
- Status: Todo.

### US-07 — Workflow gate matrix, Stages 1–2 + 6 (`core/workflow.decide`)

*As a developer, architecture cannot start before the approved requirements
revision merges, approvals bind to exact merged revisions, and a changed
requirement/architecture re-enters its approval gate — enforced by plugin
code, not prompts.*

- Scenario: decision tests for every Stage 1/2/6 AC (REQ-1.6, REQ-2.1,
  REQ-6.2) and the §2.5 transition table, against `decide` +
  `loomcode_record_approval` over stub ports: unmerged, superseded, or
  head-SHA-only approvals refuse with `GATE_REFUSED`; a Stage-6
  `loomcode_begin_change` clears the binding and drops to the kind's gate
  so re-approval can bind the new revision (§2.5).
- Refs: REQ-1.6, REQ-2.1, REQ-6.2, QG-1, NFR-1; detailed design §2.2/§2.5.
- Depends on: US-05, US-06.
- Status: Todo.

### US-08 — Serial task lifecycle (`loomcode_start_task`, worktrees, delegation record)

*As a solo developer, tasks run one at a time in dedicated worktrees without
my involvement, each recording who implemented it and why.*

- Scenario: starting a second task while one is active refuses
  (`TASK_ACTIVE`); a story outside the registry or already merged refuses;
  the first task's worktree/branch match REQ-3.2 naming at the derived path;
  delegation rationale is recorded and reviewable (REQ-3.4).
- Refs: REQ-3.1, REQ-3.2, REQ-3.4; detailed design §2.2/§2.4/§8.
- Depends on: US-04, US-06, US-07.
- Status: Todo.

### US-09 — Evidence, TDD binding, verification engine, PR opening

*As a reviewer, I can reopen every task's test and verification evidence —
bound to the right commits — and no PR opens on a failing or unrun local set.*

- Scenario: fake project config (read from the base branch) + fast stub
  commands; red evidence recorded pre-implementation does not invalidate on
  later HEAD change, while green/verification/review do; a dirty tree refuses
  verification; `loomcode_run_verification` runs the declared set itself,
  applies the coverage-line contract (missing line fails), and
  `loomcode_open_pr` refuses until TDD + verification bind to the latest
  commit and then posts the §4.3-format PR body.
- Refs: REQ-3.3, REQ-3.5, REQ-4.1, QG-3/4/5; DEC-03/04; detailed design
  §2.2, §4.1/§4.3, §5.
- Depends on: US-06, US-07, US-08.
- Status: Todo.

### US-10 — Review loop: plugin-spawned reviewer, re-review, escalation

*As a developer, no PR merges on the author's word: a fresh-context reviewer
reports findings, fixes are re-reviewed on the new commit, resolutions are
recorded per finding, and three failed cycles escalate to me instead of
merging.*

- Scenario: stubbed reviewer sessions drive `loomcode_request_review` /
  `loomcode_submit_review` / `loomcode_record_resolution` through pass,
  changes-requested → fix → re-review (a re-review request missing a
  resolution refuses), and the 3-cycle escalation resumed only with a
  recorded developer direction; each round posts its summary to the PR; a
  deliberate design-principle violation blocks, citing the skill version
  per architecture §7 (content shipped by US-01).
- Refs: REQ-4.2, 4.2a, 4.2b; REQ-2.7; DEC-09, DEC-11; detailed design §6.
- Depends on: US-03 (mechanics), US-08, US-09.
- Status: Todo.

### US-11 — Gated merge + bypass deny patterns

*As a developer, merging happens only through the gate on the latest commit,
and agents cannot route around it with raw `git push` / `gh pr merge`.*

- Scenario: `loomcode_merge` refuses on stale review/verification, on open
  blocking findings at any round, and when GitHub reports unmergeable; the
  permission-hook deny (detailed design §6.3) blocks scripted bypass
  attempts, resting on US-02's recorded findings about what the hook sees.
- Refs: REQ-4.3, QG-2, QG-6, NFR-1, NFR-6.
- Depends on: US-02, US-05, US-10.
- Status: Todo.

### US-12 — Release flow (initiation, release PR, tag)

*As a developer, after the last task merges I initiate the release from my
own command, the release PR goes through the same review/merge gate, and the
tag appears only after GitHub confirms the merge.*

- Scenario: over stub `gh` — release initiation refuses while any registered
  story is unmerged; the release PR is verified, reviewed, and merged as a
  release subject (DEC-07); `loomcode_create_tag` creates exactly one tag at
  the merge commit and is a no-op on retry; a tag pointing elsewhere refuses;
  release initiation is reachable only via the developer command
  executor path, with the accepted residual risk recorded in §2.3 of the
  detailed design (an agent inducing the invocation remains possible).
- Refs: REQ-5.1–5.3, QG-2, QG-6; DEC-02/07; detailed design §2.2/§2.3/§10.
- Depends on: US-11.
- Status: Todo.

### US-13 — Acceptance e2e + packaged-artifact verification

*As a developer evaluating v0.1.0, I see the full checklist (requirements §10
items 3–7) run end to end against the packaged plugin, not a dev checkout.*

- Scenario: ephemeral repo + stub `gh` + fake `loomcode.json` drives two
  consecutive serial tasks end to end through the **packed** plugin loaded in
  a real OpenCode process (packaging/load check), including the deliberate
  boundary-violation block and a kill/restart resume mid-task that repeats
  no completed action and trusts no stale evidence; plus an ephemeral
  Stage-6 scenario: a requirements amendment enters via
  `loomcode_begin_change`, drops the stage to gate 1, and only re-approval
  of the merged revision (REQ-6.2) lets task work resume.
- Refs: requirements §10 items 3–7, REQ-6.2; NFR-2, NFR-3, NFR-5; detailed
  design §11.3, §2.5.
- Depends on: US-12.
- Status: Todo.

## 4. Bootstrap adoption log (REQ-7A.2)

Manual until automated; each row flips when its story merges and LoomCode's
own process adopts the step (evidence format: the manual PRs up to that point).

| Workflow step | Manual until | Automated by |
|---|---|---|
| Independent review (QG-2) | PRs #2, #3, #5, this plan/design PR | US-10 |
| Approval binding (QG-1) | PR merge + status wording (PR #5 pattern) | US-07 |
| Serial worktree tasks (REQ-3.x) | `task/*` branches by hand (this PR) | US-08 |
| TDD + verification evidence (QG-3/4) | PR bodies (this repo has no code yet) | US-09 (adopted for LoomCode by US-09's own PR) |
| Gated auto-merge (REQ-4.3) | Manual merge after review | US-11 |
| Release PR + tag (REQ-5.x) | Manual | US-12 |
| Resume/reconcile (REQ-7.x) | Manual re-checks | US-06 |

## 5. Risks carried into implementation

- **R-1 (architecture §5.3):** hook-blocking uncertainty — resolved by US-02;
  design already rests on documented layers only.
- **Skill collision / reviewer mechanics / per-agent permissions:** resolved
  by US-03 with fallbacks pre-designed in detailed design §6.1/§6.2/§9.
- **Branch protection availability:** if the developer's GitHub plan cannot
  enforce protection on `release/*`, US-05 fails closed by design — that is a
  Stage-6 architecture conversation (REQ-6.2), not a task-level workaround.
- **Coverage-line contract (detailed design §5):** managed projects must emit
  `loomcode-coverage:` from their `unit` command; projects that cannot are a
  documentation/onboarding gap for v0.1.0, not a gate weakening.
- **Fabricated agent-run logs (§4.3 residual):** TDD evidence files are
  agent-written; the plugin binds commit/tree/order and runs verification
  itself, and QG-2 review is the backstop. Accepted for v1.

## 6. OpenCode host findings (backlog input for the spikes)

Encountered while implementing US-01 against OpenCode v2.5.1 /
`@opencode/plugin` 2.5.1. Each entry: what the host actually does, the
evidence, the adopted resolution, and the story that owns any remainder.
US-02/US-03 spike briefs must start from this list rather than rediscovering
it; US-13's harness rules (OC-04/05/06/08) are already proven in
`test/e2e/plugin-load.test.ts`.

| ID | Finding | Resolution / status | Feeds |
|---|---|---|---|
| OC-01 | A `plugins` entry pointing at a **file** (`src/index.ts`) is rejected — server log WARN `configured plugin path must be a directory` — and the plugin silently never loads. Entries must name a **package directory**. | Resolved US-01: entry is the repo root; `package.json` `exports: { ".": "./src/index.ts" }` (§11.1) is exactly the mechanism the loader resolves. | US-13 packaging |
| OC-02 | `AgentEditor` has **no `add`** (only `list/get/default/update/remove`) in both Promise and Effect APIs, although `ToolEditor`/`SkillEditor` do. | Resolved US-01: `editor.update(id, mutate)` upserts (creates the default agent, then mutates); verified `loomcode-reviewer`/`loomcode-implementer` in a real `opencode --standalone debug agents` listing. Per-agent permission *spellings* partly pinned by US-03 (`edit`/`shell`/`read`/`subagent` actions + layer precedence, OC-12); glob/grep-class action names remain for US-10 (§6.2). | US-10 |
| OC-03 | `editor.namespace()` takes a `Tool.Namespace` object `{name, description}`, not a string (TS2345 on a string). Registered tool ids in `editor.list()` are **bare** names (`status`, `merge`); the `loomcode_` effective prefix is composed by the host elsewhere. Tools with `options.codemode: false` are also absent from the Code Mode catalog count, so catalog counts are not registration evidence. | Resolved US-01: pass the namespace object; assert bare names via probe snapshot (OC-05). | US-02, US-13 |
| OC-04 | Transforms apply **lazily**: a freshly started server returns empty `/api/skill` and `/api/command` data until the first session/agent resolution; after `POST /api/session` the loomcode entries appear. | Resolved US-01 (harness rule): create a session first, then poll the listing with a deadline instead of asserting the first response. | US-02, US-13 |
| OC-05 | The HTTP surface (Experimental HttpApi, "selected instance routes") has **no tool-list endpoint**: `/api/agent`, `/api/skill`, `/api/command`, `/api/plugin` exist, but no `/api/tool*`; `GET /api/session/{id}/context` returns messages (`Session.Message.Info[]`), not tool context. | Workaround adopted US-01: a probe plugin snapshots `ctx.tool`/`ctx.skill` transform editors in-process (`editor.list()`), which is also the documented `ctx.tool.list()` route. Revisit if the host adds an endpoint. | US-13 |
| OC-06 | `opencode serve` **rejects `--standalone`** (accepted before `debug` subcommands); HTTP APIs require Basic auth `opencode:<server password>` (password printed at startup, 401 otherwise); unknown paths return the SPA HTML with 200, which looks like success. | Resolved US-01 (harness rule): parse the `server password` line, send Basic auth, assert on parsed JSON/content, never on status alone. | US-02, US-13 |
| OC-07 | Host schema types are Effect **brands** (`Skill.ID/Name`, `Agent.Name/ID`, `AbsolutePath`): plain strings fail typecheck at every registration site. | Resolved US-01: brand casts confined to `src/host/opencode.ts` (the only `@opencode/plugin` importer, §3.1). | US-04+ host work |
| OC-08 | Plugin load failure is **WARN-only** in server logs (visible with `--print-logs`); a misconfigured entry (OC-01) otherwise looks like a clean start with missing registrations. | Harness rule adopted US-01: always run with `--print-logs` and assert positive listing evidence, never exit code or absence of errors. | US-02, US-13 |
| OC-09 | Effect v4 `Schema` API differs from v3 habits: `Schema.pattern` is not a function (pattern checks go through `.check(...)`), and `JsonSchema.make` does not exist (v4 exposes `toDocumentDraft07` etc.). | US-01 ships plain `Schema.Struct` fields; §2.1 regex patterns (taskId, story, version) are deferred — US-07 must pin the v4 spelling in its brief. Open. | US-07 |
| OC-10 | Command result surfacing via `ctx.session.synthetic({sessionID, text})` is typed and compiles, but was **not exercised in a real invocation** (needs a model-driven call); thrown tool errors are converted by the Promise adapter (`toolError` wraps non-`Tool.Error` throws with the message preserved). | Open: US-13 must prove invocation + surfacing end-to-end in a real process; until then §2.1 refusal surfacing rests on adapter code reading + typecheck. | US-12, US-13 |
| OC-11 | (Adjacent tooling, not OpenCode) dependency-cruiser v17 rejects array/`anyOf` `to` criteria (single object only) and excludes type-only dependencies unless `tsPreCompilationDeps: true` — the latter silently voided SS3.1 rules for `import type` edges until the US-01 final review caught it. | Resolved US-01 fix pass: split rule 1, `tsPreCompilationDeps: true`, boundaries cruises `src skills`; e2e proofs for value, type-only, and skills→src violations. | US-04+ new modules |
| OC-12 | Agent permissions set via `ctx.agent.transform` land **before** host-default rules in the resolved ruleset (committed listing: `docs/spikes/us-02/transcripts/debug-agents-zzspike-denied.json`) and lost on this host config: a probe agent's `{shell,*,deny}` and `{shell,"echo *",deny}` (indices 0–1) were shadowed by host defaults (`shell * → ask`, `echo * → allow`), so the command ran with `effectIn:"allow"` and the permission `evaluate` hook still fired. Why they lose (last-match/specificity) is inferred, not established. US-01's reviewer deny entries are therefore registration evidence only so far. | Resolved US-03 (inferred from listings + 52 battery outcomes, not host source): last matching rule wins over `[transform][host/global][project-config]` layers (specificity does not rescue an earlier deny); final deny from any layer short-circuits before the `evaluate` hook (assert-observed); **session-create permissions sit above agent + project-config layers** (battery-pinned both sides) and are the reviewer enforcement path (detailed design §6.2; tool-originated submit under session perms is US-10's to demonstrate). US-03 evidence: [spike report](spikes/us-03/report.md) F4–F6, transcripts `debug-agents-{main,clean}.json`, `serve-{main,clean}.txt`. | US-10 (wiring + e2e demonstration) |
| OC-13 | A project-local skill with the same id as a plugin-registered skill (`.opencode/skills/<id>/SKILL.md`, `.opencode/skill/<id>/SKILL.md`, `.opencode/skills/<id>.md`) **silently shadows** the plugin entry in `/api/skill` and `ctx.skill.list()`; a project-root `skills/` directory is not discovered. For LoomCode that means a managed project could replace the design-principles rubric unnoticed. | Resolved US-03 (detection): the winning entry's `path` differs from the plugin's SKILL.md — `loomcode_status` warns on a foreign path (detailed design §9). Duplicate `editor.add` of one id is last-wins, no error. Evidence: [spike report](spikes/us-03/report.md) F1, `skill-listing-{main,clean}.json`. | US-07 (status warning) |
