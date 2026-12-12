# LoomCode Requirements

| Field | Value |
|---|---|
| Status | Approved — developer approval recorded 2026-12-11 (bound to the exact merged revision of this document per DEC-01); REQ-1.6 gate completed when PR #2 merged this revision into `release/0.1.0` at `f700219` |
| Version | 0.1.0 |
| Date | 2026-12-11 |
| Source | [idea.md](idea.md) |
| Scope | LoomCode itself and every project managed by LoomCode |

> **Approval gate:** Architecture design must not begin until the developer has
> approved a revision of this document and that revision's PR has merged into
> the target release branch (see [REQ-1.6](#51-stage-1--define-and-approve-the-requirements)).
> This revision was approved by the developer on 2026-12-11, adopting the
> recommendations for DEC-01…DEC-11 as recorded in §11; the gate completed
> when PR #2 merged this revision into `release/0.1.0` at `f700219`.

## 1. Purpose and Vision

LoomCode is an OpenCode plugin that helps a solo developer turn ideas into
verified software releases. It is a software factory with predictable,
verified results: released software must meet the approved requirements even
when the AI models used to build it differ in capability (see [idea.md](idea.md)).

Two principles make that possible and are requirements, not aspirations:

- **AI handles judgment** — brainstorming, questions, design proposals, and
  decisions that need reasoning.
- **The plugin handles determinism** — workflow steps, gate enforcement, and
  evidence checks are executed by the plugin, not left to model discretion.
  A weaker model must not be able to skip a gate.

The developer approves requirements and architecture before implementation,
then performs acceptance testing, accepts completed work, and initiates each
release. Everything between those approvals runs without requiring the
developer's involvement.

The **design principles** — clear layer and module boundaries, low coupling,
high cohesion, no overengineering, and deep modules
([idea.md](idea.md) Stage 2) — are likewise LoomCode product requirements,
not advice for LoomCode's own code only. The plugin MUST enforce them in
every managed project at the architecture gate, in detailed-design review,
and in implementation review (REQ-2.4–REQ-2.6, gate QG-8); where a principle
cannot be checked reliably as a mechanical gate, the plugin MUST instead
guide agents with a skill (REQ-2.7) rather than dropping the principle.
LoomCode itself MUST obey the same rules.

These requirements apply twice over:

1. **To LoomCode itself** — LoomCode is built under the same workflow and
   quality gates as any managed project ([§7](#7-applying-this-workflow-to-loomcode-itself)).
2. **To every target (managed) project** — the plugin enforces this workflow
   in each project it manages.

## 2. Scope

### 2.1 In scope for version 1

- OpenCode **V2** plugin; GitHub as the PR host.
- Serial implementation: one implementation task at a time **within each
  project**.
- The seven-stage workflow in [§5](#5-functional-requirements).
- The [quality gates](#quality-gates-for-managed-projects) for every managed
  project, including LoomCode itself.

### 2.2 Out of scope for version 1

- Team/multi-developer workflows and approval delegation.
- Parallel implementation tasks within one project.
- Non-GitHub forges (GitLab, self-hosted, etc.).
- Support for Claude Code or Codex as host agents (future, see §2.3).
- Mandatory CI: full verification must run locally; CI is the developer's choice.

### 2.3 Future directions

- Support Claude Code and Codex in addition to OpenCode.
- Parallel execution and team workflows, only after the serial workflow is proven.

## 3. Definitions and Conventions

- **Managed (target) project:** a project operated by LoomCode under this workflow.
- **Developer / approver:** the solo developer who approves requirements and
  architecture, performs acceptance testing, and initiates releases.
- **Implementing agent:** the AI agent (or fresh-context subagent) that carries
  out one implementation task.
- **Reviewer agent:** an independent agent with a fresh context — no access to
  the author's working conversation — that reviews a PR.
- **Task:** one user story implemented end to end, in a dedicated Git worktree
  on a dedicated `task/*` branch.
- **Release branch:** `release/*`, the target of all task PRs for a release.
- **Evidence:** recorded, inspectable proof that a step ran and passed —
  approval records, review findings and their resolution, TDD red/green
  results, and local verification output. Claims without evidence do not
  satisfy a gate.
- **Fresh context:** a new agent session/subagent that starts from project
  documentation and the PR, not from another agent's conversation history.

The key words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are to be read
as in RFC 2119.

## 4. Roles and Responsibilities

| Role | Owns | Must not |
|---|---|---|
| Developer | Approving requirements and architecture; acceptance testing; initiating releases | Be required during a task's implementation |
| AI (brainstorming/design) | Questions and recommendations; architecture proposals; detailed design, release plan, backlog | Self-approve requirements or architecture |
| Implementing agent | One task at a time; TDD; full local verification; PR notes | Merge its own PR; start the next task before merge |
| Reviewer agent | Independent, fresh-context findings on every non-approval PR | Be the author of the change under review |
| LoomCode plugin | Deterministic steps; gate enforcement; auto-merge and tagging only when gates pass; resume state | Bypass a gate or merge on stale evidence |

## 5. Functional Requirements

Each requirement is followed by observable acceptance criteria (AC). "Evidence
exists" always means a record linked from the task/PR that a reviewer can reopen.

### 5.1 Stage 1 — Define and approve the requirements

- **REQ-1.1** The developer MAY start from an idea and may draft requirements
  in any language. AI MUST accept that input as a starting point, not require
  a finished document before helping.
  - AC-1.1: Given a free-text idea in any language, the workflow proceeds to
    requirements elicitation without demanding a pre-written spec.
- **REQ-1.2** Before asking questions, AI MUST check the existing project
  context (documentation, code, prior decisions). It MUST clarify prerequisite
  decisions before questions that depend on them, and for every open decision
  it MUST offer a recommendation with rationale (following the `grill-me`
  approach referenced in the idea).
  - AC-1.2: Every open decision in the requirements draft has a stated
    recommendation; no question asks for information already present in the
    project context; dependent questions are ordered after their prerequisites.
- **REQ-1.3** AI MUST produce functional and nonfunctional requirements with
  observable acceptance criteria. Vague qualities ("good UX", "fast") without
  an observable check MUST NOT pass review.
  - AC-1.3: Each requirement carries at least one AC that a third party can
    verify as pass/fail; each workflow stage in [idea.md](idea.md) is traceable
    to at least one requirement (§9).
- **REQ-1.4** Documentation MUST have a single source of truth per fact. If
  code is the right home for a fact, documentation/comments MUST NOT duplicate it.
  - AC-1.4: Review finds no duplicated fact that has already diverged between
    code and docs.
- **REQ-1.5** Documentation MUST be organized by purpose and level of detail,
  kept to a small maintainable set — some documents keep the developer
  informed, others give AI agents the context they need — and sufficient for a
  fresh-context agent to find everything it needs in the project
  documentation (this includes an entry point such as the README that links
  to the key documents).
  - AC-1.5: A reviewer starting with no prior context can locate idea,
    requirements, architecture, and current release plan from the entry point
    and linked documents alone.
- **REQ-1.6 (approval gate)** Architecture work MUST NOT begin until the
  developer has approved a requirements revision **and** that revision's PR
  has merged into the target release branch. The approval MUST be bound to the
  exact approved revision (see DEC-01).
  - AC-1.6: With no approval or an unmerged requirements PR, the plugin
    refuses to start architecture design; with both, it records the approved
    revision and proceeds.

### 5.2 Stage 2 — Design the system and plan the releases

- **REQ-2.1** AI MUST propose the architecture — system boundaries and major
  technical tradeoffs — for developer approval. The design MUST use clear
  layer and module boundaries, favor low coupling and high cohesion, avoid
  overengineering, and decompose into deep rather than shallow modules
  (REQ-2.4–REQ-2.7, QG-8).
  - AC-2.1: The architecture document names boundaries, layers/modules, and
    each major tradeoff with the alternative rejected; approval is bound to
    that revision before detailed design starts.
- **REQ-2.2** Within approved requirements and architecture, AI owns detailed
  design, the release plan, and the backlog, without a separate developer
  approval step. These documents MUST go through independently reviewed PRs.
  - AC-2.2: Detailed-design/release-plan/backlog PRs carry an independent
    fresh-context review; no developer-approval record is required for them,
    and none blocks them.
- **REQ-2.3** AI MUST break each release backlog into user stories that deliver
  end-user scenarios testable end to end. Each story becomes exactly one task.
  - AC-2.3: Every backlog item is a user story with an end-to-end-testable
    scenario and observable acceptance criteria; no task exists without one.
- **REQ-2.4 (design principles — normative for managed projects)** In every
  managed project, and in LoomCode itself, designs and code MUST satisfy:
  (a) **clear boundaries** — each layer/module has one responsibility, a
  defined public interface, and explicit dependency directions; no module
  reaches into another's internals and dependencies MUST NOT be circular;
  (b) **low coupling** — modules interact through their interfaces/contracts,
  not through concrete internals, shared mutable state, or globals, so a
  change is localized to as few modules as possible; (c) **high cohesion** —
  related behavior and data live together, and a module's contents match its
  stated purpose (no "god" modules or miscellaneous dumping grounds);
  (d) **no overengineering** — no abstraction, layering, or generality beyond
  what the approved requirements/architecture justify, and no building for
  hypothetical future needs in place of the current story;
  (e) **deep modules** — when decomposing a system into modules, prefer deep
  modules: a simple interface (few operations and concepts a caller must
  learn) hiding substantial functionality, state, and error handling. A
  shallow module — whose interface is nearly as complex as its
  implementation, e.g., a pass-through wrapper that merely forwards calls
  1:1 — MUST NOT be created by decomposition. The only exceptions are
  justified, recorded cases such as adapting a third-party/external
  interface at a system boundary; convenience wrappers around one's own
  code are not an exception.
  - AC-2.4: For any managed project, a reviewer can list each module's
    responsibility/interface and dependency directions from the approved
    architecture, finds no boundary reach-in, circular dependency, or
    unjustified abstraction in the reviewed code, and finds no shallow
    pass-through module from decomposition without a recorded exception.
- **REQ-2.5 (declare how principles are checked)** The approved architecture
  of each managed project MUST declare its boundary/dependency rules and how
  they are checked: dependency rules that the project's stack can verify
  automatically (e.g., architecture/lint rules or architecture tests) MUST be
  recorded in the project's verification configuration (DEC-03) and run as
  part of the full local verification set (QG-4); the judgment remainder is
  checked by independent review (QG-2/QG-8) and guided by skill (REQ-2.7).
  For every principle in REQ-2.4 the architecture MUST state whether it is
  gate-checked, skill-guided, or both — no principle may be left
  unenforced by omission. LoomCode MUST NOT impose one
  language's metrics or thresholds on all projects — any numeric
  coupling/cohesion/complexity thresholds are per-project settings in the
  approved architecture (DEC-10), like coverage targets (DEC-04).
  - AC-2.5: A project with no declared boundary/dependency rules cannot pass
    the architecture gate; where automatic checks are declared, a deliberate
    layering violation fails the local verification set.
- **REQ-2.6 (conformance during implementation)** Detailed designs and task
  implementations MUST conform to the approved architecture and to
  REQ-2.4. A violation — breaching a declared boundary/dependency rule,
  coupling through internals, forming a god module, decomposing into a
  shallow pass-through module, or adding unjustified abstraction — is a
  **blocking** review finding. Deviating from the
  approved architecture's boundaries is an architecture change and MUST go
  through REQ-6.2 (Stage 6 re-approval), never a silent task-level decision;
  lesser within-architecture tradeoffs MUST record their rationale in the
  design/PR for the reviewer to accept or reject.
  - AC-2.6: A task PR that violates a declared dependency rule does not merge
    (blocking finding, REQ-4.2a loop); an accepted tradeoff is visible in the
    PR record, and a boundary change without re-approval is refused.
- **REQ-2.7 (skill-guided enforcement)** Design principles that cannot be
  checked reliably by a mechanical gate — typically deep-vs-shallow
  decomposition, cohesion, and overengineering judgments — MUST be enforced
  by guiding the agents with a skill instead of being dropped. LoomCode MUST
  provide (or require) a versioned design-principles skill that the
  proposing, implementing, and reviewing agents all use: it MUST teach how
  to decompose into deep modules, how to judge coupling/cohesion and
  overengineering, and how to record exceptions (REQ-2.4e). The architecture
  and each affected PR MUST record the skill version applied and, for any
  exception or tradeoff, the rationale; the reviewer uses the same skill as
  the review rubric, so author and reviewer judge by one standard. Until the
  skill is automated, it is applied manually with evidence, per REQ-7A.1,
  and adopted as soon as it is ready, per REQ-7A.2.
  - AC-2.7: A managed project whose architecture/PRs show no skill-guided
    treatment of a judgment-based principle fails QG-8; given the same code,
    author and reviewer cite the same skill version and checklist.

### 5.3 Stage 3 — Implement and verify each task

- **REQ-3.1** Each agent MUST work on one task at a time without requiring the
  developer's involvement. Tasks within a project MUST run serially in v1: the
  next task starts only after the current task's PR has merged into the release
  branch.
  - AC-3.1: Workflow state shows at most one in-progress implementation task
    per project; starting a second is refused until the first merges.
- **REQ-3.2** Each task MUST use a dedicated Git worktree and a dedicated
  `task/*` branch.
  - AC-3.2: `git worktree list` and branch listing show one worktree/branch
    per active task, named `task/*`.
- **REQ-3.3 (TDD)** For new or changed behavior, the implementing agent MUST
  write and run end-to-end and unit tests **before** implementing the
  behavior, and MUST record both the expected failures (red) and the passing
  results after implementation (green) as evidence.
  - AC-3.3: Task evidence contains pre-implementation failing test output and
    post-implementation passing output for the new/changed behavior.
- **REQ-3.4** The decision to delegate implementation to a subagent with fresh
  context MUST be made based on how useful the existing context is for the
  task, and the rationale MUST be recorded in the task notes.
  - AC-3.4: Task notes state who implemented (main agent or fresh subagent)
    and why that choice fits the task's context needs.
- **REQ-3.5** Before opening the task PR, the agent MUST run the project's full
  local verification set (see QG-4) and record the result as evidence.
  - AC-3.5: A task PR cannot be opened with a failing or unrun local
    verification set; the recorded output is linked from the PR.

### 5.4 Stage 4 — Review and merge each task

- **REQ-4.1** AI MUST record the relevant task notes and open a GitHub PR from
  the task branch into the release branch.
  - AC-4.1: Each task produces one PR `task/*` → `release/*` whose body links
    the story, requirements/architecture references, TDD evidence, and
    verification evidence.
- **REQ-4.2** Every code or documentation PR that does not require developer
  approval MUST be reviewed by an independent agent with a fresh context. The
  reviewer reports findings; the author fixes blocking issues.
  - AC-4.2: No such PR merges without a review record from a reviewer distinct
    from the author, with blocking findings shown as resolved.
- **REQ-4.2a (review–fix loop)** Fixing a finding produces a new commit, so
  the fix MUST be re-reviewed before merge (REQ-4.3): a passed review applies
  only to the exact commit it reviewed. Each re-review MUST (a) verify every
  blocking finding is actually resolved, (b) inspect the fix diff for
  regressions or new blocking issues, and (c) confirm verification evidence
  tied to the new commit — the author’s word alone never closes a finding.
  “Fresh context” means independent of the author, not amnesiac: the
  re-reviewer receives the prior findings and their resolutions. Findings
  MUST trace to approved requirements, architecture, or the story’s
  acceptance criteria; a re-review MUST NOT move the goalposts with new
  scope. Non-blocking findings do not loop: the author MAY fix them (then a
  targeted re-review of that diff applies) or defer them with recorded
  rationale, and unfixed non-blocking findings do not block merge.
  - AC-4.2a: After a fix commit, merge stays blocked until a re-review passes
    on that commit with zero blocking findings; a fix that introduces a new
    blocking issue is sent back again.
- **REQ-4.2b (termination and escalation)** The loop ends when a review of
  the current latest commit passes with zero blocking findings — there is
  **no maximum round count that permits merging with blocking findings
  open**. Round counts are only an anti-loop escalation trigger: after
  **3 fix-and-re-review cycles** following the initial review (4 reviews
  total) without a pass, the plugin MUST pause the loop, summarize the
  unresolved/recurring/new findings for the developer, and resume only on
  the developer’s recorded direction (rework differently, split the task,
  or change requirements/architecture via Stage 6). Escalation MUST NOT
  silently convert into a merge.
  - AC-4.2b: A PR with open blocking findings is never auto-merged at any
    round count; after the 3rd unsuccessful re-review the workflow is
    paused awaiting developer direction, with the finding history attached.
- **REQ-4.3 (auto-merge gate)** The plugin MUST automatically merge a PR only
  after **all** of the following hold for the **latest commit**: independent
  review passed, applicable verification passed, and GitHub permits the merge.
  Any new commit after review MUST invalidate the earlier review/verification
  for merge purposes until re-checked. The plugin MUST NOT bypass GitHub
  merge restrictions.
  - AC-4.3: Pushing one new commit after a passed review blocks auto-merge
    until review and verification pass again on that commit; merge never
    occurs while GitHub reports the PR unmergeable.

### 5.5 Stage 5 — Run acceptance testing and release

- **REQ-5.1** Once all task PRs in a release have merged, the developer MUST
  perform acceptance testing and initiate the release. The plugin MUST NOT
  start release steps before that initiation.
  - AC-5.1: With any task PR of the release unmerged, release initiation is
    unavailable; after all merge, it requires the developer's explicit action.
- **REQ-5.2** AI MUST record release notes and open a PR merging the release
  branch into `main` (`release/*` → `main`).
  - AC-5.2: The release PR into `main` links the release notes and the
    acceptance record.
- **REQ-5.3** The plugin MUST create the release tag only after GitHub
  confirms the release PR merged into `main`.
  - AC-5.3: No tag exists before GitHub reports the merge; exactly one tag is
    created pointing at the merge result (naming per DEC-02).

### 5.6 Stage 6 — Handle requirements changes and bug fixes

- **REQ-6.1** The developer MAY request a change or report a bug at any time.
  AI MUST analyze the request and update the relevant documentation through PRs.
  - AC-6.1: Each change/bug request produces an analysis and a documentation
    PR; no direct edits to `main` or the release branch.
- **REQ-6.2** Changes to approved requirements or architecture MUST return to
  the corresponding developer approval step (REQ-1.6 / REQ-2.1) before
  implementation resumes. Fixes within both MUST go through the normal task
  workflow (Stages 3–4).
  - AC-6.2: A change touching approved requirements/architecture is blocked
    from implementation until re-approval is merged; an in-scope fix proceeds
    as an ordinary task with TDD and review.

### 5.7 Stage 7 — Resume interrupted work

- **REQ-7.1** The plugin MUST preserve workflow progress (stage, approvals,
  reviews, verification evidence, task/PR links) across restarts.
  - AC-7.1: After a restart, the workflow resumes at the correct stage and
    task without the developer restating completed steps.
- **REQ-7.2** Before continuing, the plugin MUST revalidate saved approvals,
  reviews, and verification evidence against local Git and GitHub. It MUST NOT
  repeat completed actions and MUST NOT rely on stale results (e.g., a review
  of a superseded commit, a PR GitHub no longer shows as merged).
  - AC-7.2: If Git/GitHub state contradicts saved state (new commit, closed
    PR, missing branch), the affected gate is re-run or re-checked rather than
    trusted; completed merges/tags are not duplicated on resume.

<a id="quality-gates-for-managed-projects"></a>

## 6. Quality Gates for Managed Projects

These gates apply to LoomCode itself and to every managed project. A gate is
satisfied only by recorded evidence; the plugin enforces gates deterministically.

| Gate | Rule | Evidence | Blocks |
|---|---|---|---|
| QG-1 Approvals | Requirements and architecture each need developer approval of an exact revision, merged via PR into the release branch | Approval record bound to revision SHA; merged PR | Starting the next stage (REQ-1.6, REQ-2.1) |
| QG-2 Independent review | Every code/doc PR not requiring developer approval is reviewed by a fresh-context agent independent of the author; blocking findings are fixed by the author and **re-reviewed on the new commit** until a pass has zero blocking findings (REQ-4.2a); ≥3 unsuccessful fix cycles escalate to the developer instead of merging (REQ-4.2b) | Review record linked to latest commit, incl. per-finding resolution in re-reviews | Auto-merge (REQ-4.2, REQ-4.2a, REQ-4.2b, REQ-4.3) |
| QG-3 TDD | New/changed behavior: e2e + unit tests written and run before implementation | Recorded red (expected failures) and green (passing) results | Opening the task PR (REQ-3.3) |
| QG-4 Local verification | Formatting, linting, syntax checks, unit tests, and end-to-end tests are set up in the project and the full set runs **locally** without CI; the developer may also run it in CI | Recorded full-set local run output | Opening/merging the task PR (REQ-3.5, REQ-4.3) |
| QG-5 Coverage | Meaningful coverage targets follow software-engineering best practices; unit + e2e tests collectively cover all business logic. Coverage MAY increase during implementation; 100% is not a reason to add redundant or meaningless tests | Coverage report mapped to stories/business logic; any exclusion explicit and reviewed | Task PR merge |
| QG-6 Git/PR path | One path for code and docs alike: `task/*` → `release/*` → (after release acceptance) `main`; no direct pushes to `release/*` or `main` for managed changes | GitHub PR history | Any out-of-path merge/tag |
| QG-7 Documentation & code hygiene | Single source of truth; small, purpose-organized doc set discoverable by a fresh-context agent; code and comments in English; comments only when useful | Review findings | PR merge (via QG-2) |
| QG-8 Design principles | Clear layer/module boundaries (single responsibility, public interfaces, explicit dependency direction, no reach-ins or cycles), low coupling, high cohesion, no overengineering, and deep modules in decomposition (no shallow pass-through modules) — in every managed project and in LoomCode itself (REQ-2.4). Declared boundary/dependency rules are checked automatically where the stack allows (part of QG-4); principles that cannot be gated reliably (deep-vs-shallow, cohesion, overengineering) are enforced via the versioned design-principles skill shared by author and reviewer (REQ-2.7); violations are blocking, and boundary changes require architecture re-approval (REQ-2.5, REQ-2.6) | Architecture's declared rules + recorded automatic-check output and/or review findings; skill version applied and exception rationale where skill-guided | Architecture approval (QG-1), task PR merge |

**Coverage target values are per-project settings**, decided in the approved
architecture/quality configuration — not a universal number imposed here
(see DEC-04). Reaching 100% MUST NOT trigger filler tests. The same applies
to design metrics: any numeric coupling/cohesion/complexity thresholds are
per-project settings in the approved architecture (DEC-10); QG-8's principles
bind every project, but LoomCode MUST NOT impose one stack's metrics on all.

Code and comments MUST be written in English. Requirements input MAY be in any
language (REQ-1.1); canonical project documents are in English unless the
approved architecture states otherwise.

## 7. Applying This Workflow to LoomCode Itself

### 7.1 Self-application rule

LoomCode MUST be built under this same workflow and the same quality gates
(§6) as the projects it manages. Dogfooding is a requirement: each automated
step is adopted for LoomCode as soon as it is ready, and from that point the
step is no longer performed manually for LoomCode.

- **REQ-7A.1** Until a step is automated, it MUST be carried out manually with
  the available tools (e.g., human/agent-run independent reviews, manually
  recorded TDD and verification evidence, manually opened PRs).
  - AC-7A.1: Every manual step leaves the same evidence its automated form
    will later produce, linked from the relevant PR.
- **REQ-7A.2** As soon as an automated step is ready, LoomCode's own process
  MUST adopt it; remaining manual performance of that step is a defect against
  this requirement.
  - AC-7A.2: The bootstrap log (§7.3) records, per step, manual → automated
    adoption with the adopting PR.

### 7.2 Bootstrap sequence for this project

1. **Now (this document):** requirements drafted from `docs/idea.md`, marked
   Draft, with open decisions and recommendations (§11).
2. **Developer approval** of a requirements revision, including decisions
   DEC-01…DEC-11 or recorded deferrals. *(Done for v0.1.0 on 2026-12-11 —
   recommendations adopted; see §7.3 and §11.)*
3. The approved revision is merged into the target release branch via PR
   (creating `release/*` is a bootstrap action; until the plugin exists the
   PRs are opened and merged manually, with QG-2 review by a fresh-context
   agent and evidence recorded in the PR).
4. Only then: architecture proposal → developer approval → detailed design,
   release plan, and backlog via reviewed PRs.
5. Implementation proceeds task-by-task (Stages 3–5), adopting automation as
   each workflow step ships.

### 7.3 Current state at draft creation (2026-12-11)

- Repository `silicaloom/loomcode` exists with `main` and `docs/idea.md`.
- This requirements document is the first workflow artifact; `release/0.1.0`
  existed as the target branch of PR #2, and no plugin code or automated gates
  exist yet.
- Manual evidence for this draft: traceability check against every section of
  `idea.md` (§9; 38/38 clause checks) and link/anchor validation, recorded
  with PR #2, which proposed this document.
- Approval and merge (post-draft): the developer approved this requirements
  revision on 2026-12-11 ("approve requirements", recorded in the approving
  PR). Per DEC-01 the approval binds to the exact revision merged into
  `release/0.1.0`; PR #2 merged that revision at `f700219`, satisfying
  REQ-1.6, and architecture design began after that merge.

### 7.4 Optional tooling

The project MAY install [Superpowers](https://github.com/obra/superpowers)
and reuse or combine its skills where useful. This is optional tooling, not a
requirement: no gate in §6 depends on it.

## 8. Nonfunctional Requirements

| ID | Requirement | Verification |
|---|---|---|
| NFR-1 Model independence | Workflow outcomes (gates passed/failed, merge decisions) MUST NOT depend on which model produced the work; only evidence decides | Same evidence setup yields same gate result regardless of authoring model; REQ-4.3 scenarios |
| NFR-2 Determinism & idempotency | Plugin actions on Git/GitHub (PR create/merge, tag) MUST be safe to retry: no duplicate PRs, merges, or tags after interruption | REQ-7.2 resume scenarios; repeated runs converge to one PR/tag |
| NFR-3 Resumability | Progress survives restarts and crashes without repeating completed actions (REQ-7.1/7.2) | Kill/restart mid-stage test in e2e suite |
| NFR-4 Extensibility | Architecture SHOULD isolate host-specific parts (OpenCode V2 APIs, GitHub) behind clear boundaries so Claude Code/Codex and other hosts can be added without rewriting gates (future scope §2.3) | Architecture review against REQ-2.1/QG-8 boundaries |
| NFR-5 Low overhead for a solo developer | The workflow MUST NOT require developer involvement between approval gates (REQ-3.1); routine enforcement is automatic | Task completes Stages 3–4 with zero developer actions in e2e test |
| NFR-6 Security | Auto-merge MUST occur only through QG gates; the plugin MUST NOT commit secrets or credentials to documentation, evidence, or PR text, and MUST respect GitHub permissions/protections | Review checklist item (QG-2); REQ-4.3 ACs |
| NFR-7 Maintainability | Layer/module boundaries, low coupling/high cohesion, no overengineering, deep modules in LoomCode and every managed project (REQ-2.4–REQ-2.7, QG-8); small doc set with single sources of truth (QG-7) | Architecture declaration + automatic checks where declared (QG-4) + skill-guided PR reviews |
| NFR-8 Language | Code and comments in English; useful comments only (QG-7). Input ideas may be any language (REQ-1.1) | Review (QG-2) |

Performance targets (e.g., gate-check latency) are **not** set here; if a
target is needed it will be set in the approved architecture with rationale,
rather than invented in requirements.

## 9. Traceability to idea.md

| idea.md section | Requirements |
|---|---|
| Vision and Scope | §1, §2, NFR-1, NFR-4 |
| Stage 1 — requirements (+ grill-me) | REQ-1.1–1.6 |
| Stage 2 — architecture, release plan, backlog (incl. design principles: boundaries, coupling/cohesion, no overengineering, deep modules, skill-guided enforcement) | REQ-2.1–2.7, QG-8, NFR-4, NFR-7 |
| Stage 3 — implement/verify, TDD, worktrees, subagents | REQ-3.1–3.5, QG-3, QG-4 |
| Stage 4 — PRs, independent review, gated auto-merge | REQ-4.1, REQ-4.2, REQ-4.2a, REQ-4.2b, REQ-4.3, QG-2 |
| Stage 5 — acceptance, release PR, tag after merge | REQ-5.1–5.3 |
| Stage 6 — changes and bug fixes | REQ-6.1, REQ-6.2 |
| Stage 7 — resume interrupted work | REQ-7.1, REQ-7.2, NFR-2, NFR-3 |
| Documentation and code practices | REQ-1.4, REQ-1.5, QG-7, NFR-7, NFR-8 |
| Verification and Git practices | QG-3–QG-6 |
| Adopting the workflow in this project (+ Superpowers) | §7, REQ-7A.1, REQ-7A.2 |

## 10. Version 1 Acceptance Checklist

V1 is acceptable to release when a fresh managed project can demonstrate,
with evidence, each of the following end to end:

1. Requirements are elicited from an informal idea (any language) with
   recommendations per open decision, and architecture does not start before
   the approved requirements PR merges into the release branch (REQ-1.x, QG-1).
2. Approved architecture yields a release plan/backlog of end-to-end-testable
   user stories via independently reviewed PRs, and the architecture declares
   boundary/dependency rules per the design principles, with each principle
   declared gate-checked and/or skill-guided (REQ-2.4, REQ-2.5, REQ-2.7,
   QG-8, QG-2).
3. Two consecutive tasks run serially, each in its own worktree/`task/*`
   branch, each with recorded TDD red/green evidence and a full local
   verification pass before its PR (REQ-3.x, QG-3, QG-4, QG-5).
4. Each task PR is independently reviewed from fresh context; every
   blocking fix is re-reviewed on its new commit until a pass has zero
   blocking findings (3 unsuccessful fix cycles escalate rather than merge),
   and auto-merge happens only on that latest commit with review +
   verification green and GitHub permitting merge (REQ-4.x); a deliberate
   design-principle violation (REQ-2.6) — including a shallow pass-through
   module from decomposition — is shown to block merge as a testing
   scenario (QG-8), with the skill version cited (REQ-2.7).
5. After the last task merges, developer acceptance initiates release; the
   `release/*` → `main` PR with release notes merges, and only then is the
   release tag created (REQ-5.x).
6. A requirements change returns to the approval gate; an in-scope bug fix
   flows through the normal task path (REQ-6.x).
7. Killing and restarting the plugin mid-task resumes without repeating
   completed actions or trusting stale evidence (REQ-7.x, NFR-2, NFR-3).
8. LoomCode's own development followed the same gates, manually where not yet
   automated, with each manual→automated adoption recorded (§7).

## 11. Assumptions and Open Decisions

Assumptions made here, to be confirmed at approval: GitHub is available and
branch protection on `release/*`/`main` can be configured to match QG-6;
OpenCode V2 provides the plugin/subagent/worktree primitives the workflow
needs; a solo developer is the sole approver.

**Approval record (2026-12-11):** the developer approved requirements v0.1.0
(renumbered from v1.0.0 per developer direction on 2026-12-11 — the first
release is 0.1.0 — and re-merged into `release/0.1.0`)
adopting the recommendations below for DEC-01…DEC-11. Decisions whose values
are inherently per-project (DEC-04 coverage targets, DEC-10 design-check
thresholds) and details reserved for architecture (DEC-05 format, DEC-06
stack, DEC-11 skill mechanics) remain scheduled for their stated stage; the
*approach* in each recommendation is the approved decision.

| ID | Open decision | Recommendation | Needed before |
|---|---|---|---|
| DEC-01 | How is developer approval recorded? | Bind approval to the exact revision (commit SHA) of requirements/architecture in workflow state, in addition to merging the PR. A bare GitHub approval is not sufficient because it may target a superseded commit | Stage 1 exit (REQ-1.6) |
| DEC-02 | Release branch and tag naming | `release/<version>` (e.g. `release/0.1.0` for the first release) and tag `v<version>` (e.g. `v0.1.0`), created per REQ-5.3 | Stage 5 design |
| DEC-03 | How does the plugin know a project's verification commands? | Each managed project declares them (format/lint/syntax/unit/e2e commands, coverage target, and any automatically checked boundary/design rules per REQ-2.5) in a small project config checked into the repo; the plugin runs exactly that set. Missing config fails QG-4 closed | Stage 3 automation |
| DEC-04 | Numeric coverage targets | Set per project in its config/architecture following best practices; no universal percentage in v1 (QG-5 forbids filler tests at 100%) | Stage 2/3 per project |
| DEC-05 | Where workflow state/evidence lives | Project-local state directory excluded from Git, with evidence referencing durable artifacts (PRs, commits, tags); Git/GitHub remain the source of truth on resume (REQ-7.2). Exact format is an architecture decision | Architecture (Stage 2) |
| DEC-06 | Plugin implementation stack | Use OpenCode V2's supported plugin runtime/language; confirm against current V2 plugin documentation during architecture — do not assume V1 APIs | Architecture (Stage 2) |
| DEC-07 | Does the release PR (`release/*` → `main`) need independent review? | Yes: run QG-2 review in addition to the developer's acceptance initiation — acceptance and code review check different things. Developer may override at approval | Stage 5 design |
| DEC-08 | Canonical document language | English for canonical docs/code/comments (QG-7); idea intake in any language (REQ-1.1) | Stage 1 approval |
| DEC-09 | Review-loop escalation threshold (REQ-4.2b) | 3 fix-and-re-review cycles after the initial review (4 reviews total), then pause and escalate to the developer. This is an anti-loop trigger only — never a permission to merge with blocking findings open. Adjust the number at approval if a different loop tolerance is preferred | Stage 1 approval; Stage 4 design before automation |
| DEC-10 | How are design-principle rules checked automatically per stack? (REQ-2.5) | Each project's approved architecture declares its boundary/dependency rules and any numeric thresholds; the plugin runs the stack's own architecture/lint checks through the project's verification config (DEC-03). No universal coupling/cohesion metrics in v1 — judgment-only aspects are skill-guided review findings (REQ-2.7, QG-8) | Architecture (Stage 2) per project |
| DEC-11 | Design-principles skill: name, location, and loading mechanism (REQ-2.7) | One versioned skill covering REQ-2.4 (a)–(e), incl. deep-module decomposition checklist and exception recording, living with LoomCode and loaded by proposing/implementing/reviewing agents; exact format follows OpenCode V2 skill support confirmed at architecture (DEC-06). Until automated, applied manually per REQ-7A.1 | Stage 1 approval of approach; before Stage 2 automation |

## 12. Document Maintenance

- This document is the single source of truth for LoomCode requirements.
  Architecture, release plans, and backlogs reference requirement IDs
  (REQ-/NFR-/QG-) rather than restating them.
- Changes follow REQ-6.2: changes to approved content return to developer
  approval and merge via PR into the release branch; the version/date table
  above is updated in the same PR, and superseded text is removed rather
  than annotated in place.
- An agent with fresh context must be able to start from `README.md` →
  `idea.md` → this file → architecture/release plan and find all durable
  state; transient state belongs to the plugin's resume store (DEC-05), not
  to prose documents.
