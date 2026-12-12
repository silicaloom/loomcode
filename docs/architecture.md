# LoomCode Architecture

| Field | Value |
|---|---|
| Status | Approved — developer approval recorded 2026-12-12 (bound to the exact revision merged into `release/0.1.0` by PR #3: content commit `5746e50`, merge commit `296184a`; REQ-2.1, QG-1) |
| Date | 2026-12-12 |
| Requirements | [requirements.md](requirements.md) v0.1.0 (approved 2026-12-11; PR #2 merged into `release/0.1.0` at `f700219`, satisfying REQ-1.6) |
| Scope | LoomCode v1: OpenCode V2 plugin, GitHub PR host, serial tasks (requirements §2) |

> **Approval gate:** No detailed design, release plan, or implementation
> begins until the developer has approved this revision and its PR has merged
> into `release/0.1.0` (REQ-2.1, QG-1). That gate completed when PR #3 merged
> this revision (developer approval recorded 2026-12-12). This proposal was verified against
> the installed OpenCode v2.5.1 and the [V2 plugin
> documentation](https://opencode.ai/docs/build/plugins) (DEC-06).

## 1. Architectural drivers

From the approved requirements, the decisions below are forced by:

- **Determinism over model discretion** (§1, NFR-1): gates must be enforced
  by plugin code, not by prompts an agent may ignore. A weaker model must
  not be able to skip a gate.
- **Resumability against external truth** (REQ-7.1/7.2, NFR-2/3): saved
  state is a cache; Git and GitHub are re-checked before any action repeats.
- **Host isolation** (NFR-4): OpenCode-specific code must be confined so
  Claude Code/Codex support (future, §2.3) does not rewrite the gates.
- **No overengineering** (REQ-2.4d, QG-8): v1 is a server-part plugin only;
  anything the serial solo workflow does not need is deferred.

## 2. System overview

LoomCode v1 is a single OpenCode V2 **server-part** plugin package
(DEC-06, §5). It registers a small set of `loomcode_*` tools, commands, one
reviewer subagent, permission profiles for its registered agents (including
an implementer profile applied to the host's implementing agent, §5.3), and
one skill with the host, and it owns all deterministic
workflow steps behind those tools. Agents (human-directed main agent,
implementing agent, reviewer) exercise judgment *through* the tools; the
plugin's own stage advancement, merge, and tag operations exist only behind
them. Bypassing the tools with raw shell/GitHub commands is addressed by the
layered defenses in §5.3 — including GitHub branch protection, which does
not depend on agent behavior at all.

Rejected for v1: TUI/GUI plugin parts and RPC surface — the serial workflow
needs no custom UI, and each extra part is an unneeded boundary to maintain
(REQ-2.4d). They can be added later without touching the core (§3).

### 2.1 How a managed project installs it

The developer adds the published package (or a local path during
development) to `plugins` in the project's `opencode.jsonc`, per the V2
plugin loading rules. The plugin id is `loomcode`. Registration alone
mutates no project files; project configuration and the state-directory
`.gitignore` entry (§§4, 6) are created by an explicit init action and
committed through the normal PR path.

## 3. Layers and modules

Dependencies point one way: **host adapter → workflow core → ports**;
concrete adapters implement ports from outside the core. The core imports
nothing host-, Git-, GitHub-, or filesystem-specific.

| Module | Responsibility | Public interface (sketch) |
|---|---|---|
| `host/opencode` (adapter) | The only module importing `@opencode/plugin`. Registers tools, commands, agents, skill; converts tool calls to core operations over injected dependencies; surfaces core errors as tool errors | `register(ctx, deps)` called from plugin `setup`; `deps` carries the port implementations and core services built by the composition root |
| `core/workflow` | Stage state machine (Stages 1–7) and gate decisions as pure functions over state + evidence predicates | `decide(state, action) → Decision` (allow/refuse + reason) |
| `core/review-loop` | Review rounds: latest-commit binding, re-review checks, escalation after 3 unsuccessful fix cycles (REQ-4.2b) | `recordReview(...)`, `nextStep(...)` |
| `core/verify` | Interprets a project's declared verification set (§6); pass/fail is data, never an agent claim | `plan(config)`, `evaluate(results)` |
| `core/state` | Pure reconcile/validation logic over saved state (§4); schema-versioned. Performs no IO itself | `reconcile(saved, gitFacts, githubFacts) → ReconciledState` |
| `ports/state` | Persistence interface for workflow state + evidence files, owned by core | `load()`, `save(state)`, `putEvidence(name, bytes)`, `evidence(name)` |
| `ports/git` | Git operations behind an interface: worktree/branch, status, push, tag | interface only in core |
| `ports/github` | PR create/list/merge-state, tag-lookup, and branch-protection-lookup (§5.3 layer 4) behind an interface | interface only in core |
| `adapters/git-cli` | Implements `ports/git` by executing `git` | implements `ports/git` |
| `adapters/gh-cli` | Implements `ports/github` by executing `gh` (§5) | implements `ports/github` |
| `adapters/fs-state` | Implements `ports/state` on the local filesystem (§4) | implements `ports/state` |
| `skills/design-principles` | Versioned skill content for REQ-2.7 (DEC-11, §7) | `id`, `version`, `content` |

These are deliberately **deep modules** (REQ-2.4e): e.g. `core/workflow`
hides the whole gate matrix behind `decide`; `adapters/gh-cli` hides CLI
invocation, JSON parsing, and error mapping behind two or three port
operations. No module is a pass-through wrapper around another module's
interface; adapters exist at genuine system boundaries (host, `git`, `gh`,
filesystem), which is the recorded exception case in REQ-2.4e.

### 3.1 Dependency rules (REQ-2.5 declaration for LoomCode itself)

Enforced by `dependency-cruiser` configuration checked into this repo and run
in the local verification set (QG-4):

1. `core/**` MUST NOT import `@opencode/plugin`, `node:child_process`, or any
   adapter. Core depends only on `ports/**` interfaces and its own modules.
2. `adapters/**` MUST NOT import each other; they may import `ports/**`.
3. `host/**` MUST NOT import `adapters/**` directly — composition happens in
   the plugin entrypoint (`src/index.ts`), the single composition root.
4. No circular dependencies anywhere (dependency-cruiser `no-circular`).
5. `skills/**` is content only: no TypeScript imports in either direction
   between `skills/**` and `src/**`. The composition root (`src/index.ts`)
   may read skill files *as data* and inject the content via `deps`, which
   the host adapter then hands to the skill registration.
6. Intra-core direction: `core/workflow` sits on top and depends on
   `core/review-loop`, `core/verify`, and `core/state`; none of those three
   may import `core/workflow`.

`src/index.ts` is the **single composition root**: the only module allowed to
import `host/**` and `adapters/**` together. It constructs the adapters,
wires them into the core services, and calls
`host/opencode.register(ctx, deps)`. It is intentionally thin — a
composition root, not a pass-through module.

### 3.2 Design-principle enforcement table (REQ-2.5)

| Principle (REQ-2.4) | Gate-checked | Skill-guided | How |
|---|---|---|---|
| (a) Clear boundaries | Yes (import/dependency rules) | Yes (single-responsibility and interface judgments) | dependency-cruiser rules §3.1 in QG-4 set — a deliberate layering violation must fail verification (AC-2.5); responsibility/interface judgments via the §7 skill in author + reviewer rubrics |
| (b) Low coupling | Partial (boundaries only) | Yes | No core→host/adapter imports (§3.1); shared-mutable-state/globals and interaction-shape judgments by skill review — the cruiser cannot see those |
| (c) High cohesion | No | Yes | §7 skill checklist in author + reviewer rubrics (QG-8) |
| (d) No overengineering | No | Yes | Skill: every abstraction must cite the requirement/story justifying it |
| (e) Deep modules | No | Yes | Skill: decomposition checklist + recorded-exception rule (REQ-2.4e) |

For managed projects the same table is required in *their* approved
architecture, with stack-appropriate automatic checks declared per DEC-10;
no numeric coupling/cohesion thresholds are imposed by LoomCode in v1
(DEC-10). For LoomCode itself, the boundary rules above are its declared
automatic checks; numeric thresholds are not used in v1 because the module
count is small and boundary rules catch the failure modes that matter here.

### 3.3 Additional tradeoff decisions

| Decision | Chosen | Rejected alternative and why |
|---|---|---|
| Core ↔ outside world | Ports/adapters (§3): core depends on interfaces only | Core importing concrete adapters or executing CLIs directly — untestable decision logic, host leakage into the core (NFR-4), and gate tests would need a real host |
| Plugin API style | TypeScript on the V2 Promise API (`Plugin.define`/`setup`) | V2 Effect plugins — a second programming model to learn and staff for v1's async needs (sessions, transforms, hooks), which the Promise API already covers; revisit only if a concrete need appears (REQ-2.4d) |
| Project config home | Separate committed `loomcode.json` (§6) | Nesting the verification set inside `opencode.jsonc` plugin options — host config merging/lifecycle is then ours to fight, and non-host tooling (CI, reviewers) cannot read the set without the host |
| Reviewer invocation | Plugin creates the reviewer session and prompt (§5.3) | Delegating to the host's subagent mechanism at the main model's discretion — the model could skip review, review its own work, or omit prior findings on re-review (REQ-4.2a) |

## 4. Workflow state and evidence (DEC-05)

- **Location:** `.loomcode/state/` at the **canonical checkout root** —
  derived from the Git common directory (`git rev-parse --git-common-dir`),
  not from the current worktree — so all task worktrees of a project share
  one state and REQ-3.1's one-active-task check and Stage-7 resume see a
  single anchor. Excluded from Git via a `.gitignore` entry created by the
  explicit init action (§2.1), never silently. Committed project
  configuration lives separately (§6) so state and configuration never mix.
- **Format:** one JSON document (`state.json`) with a `schemaVersion` field,
  plus an `evidence/` subdirectory of per-step output files (TDD red/green
  output, verification logs, review records). Writes are atomic
  (write-temp-then-rename) so a crash cannot leave torn JSON (NFR-3).
- **Contents:** current stage, task/PR links, approval bindings (exact
  commit SHAs per DEC-01), review rounds bound to reviewed commit SHAs,
  verification results bound to the commit they ran on, escalation state.
- **Resume (REQ-7.2):** on load, the caller fetches current facts via the
  ports (Git branch/HEAD/worktrees; GitHub PR state, mergeability) and
  passes them to the pure `core/state.reconcile`, which re-checks every
  saved binding against those facts; any contradiction invalidates the
  affected gate decision and forces re-check. Completed merges/tags
  discovered on GitHub are recorded, never repeated (NFR-2).

Rejected alternatives:

| Alternative | Why rejected |
|---|---|
| `ctx.storage` (V2 plugin storage API) | Decision rationale (scope semantics are not documented per-project in the V2 plugin docs): state must be inspectable and deletable per managed project at a known path, shared across worktrees (§4 anchor). Filesystem state under the project satisfies DEC-05 directly. |
| Committed state file | Merge conflicts on serial-but-long-lived state, noise in PR diffs, and violates REQ-4.1's clean PR record. Git/GitHub are already the durable record. |
| SQLite / embedded DB | No query need in v1; a single JSON document is sufficient and debuggable (REQ-2.4d). |

Evidence durability: full logs stay in `.loomcode/state/evidence/`; PR bodies
and review records carry the commit-bound summary (pass/fail, counts, hashes)
a reviewer needs to reopen the check (REQ-4.1). The **durable minimum** that
must live in the PR (surviving worktree/state deletion) is fixed here, per
gate: approvals — approving revision SHA; TDD — red failure names/count and
green pass count for the new behavior; verification — command set, per-command
pass/fail, and coverage result; review — findings, per-finding resolution,
and the reviewed commit SHA; skill — applied skill version (§7). Anything
beyond that minimum may stay local. Detailed design fixes exact
truncation/formatting rules within this minimum.

## 5. External systems

### 5.1 GitHub via the `gh` CLI port (DEC-03 companion decision)

`ports/github` is implemented by executing the developer's authenticated
`gh` CLI (`pr create/list/view/merge`, `--json` output).

| Alternative | Why rejected |
|---|---|
| GitHub REST API with a stored token | Token handling inside the plugin expands the secret surface NFR-6 forbids complicating; `gh` reuses the developer's existing auth and permission model. |
| V2 `ctx.integration` GitHub credential | Couples the port to host integration plumbing before its GitHub method surface is proven for PR operations; can be swapped in later behind the same port if needed. |

If `gh` is missing or unauthenticated the port fails closed with an
actionable error; no gate silently passes. The CLI dependency is also the
test seam: e2e tests put a stub `gh` executable on `PATH` (§8).

### 5.2 Git via CLI adapter behind `ports/git`

Worktree creation, branch, push, and tag operations go through one
`adapters/git-cli` module. The host's `ctx.worktree`/`ctx.vcs` APIs were
considered and deferred for v1: a single CLI mechanism is deterministic,
unit-testable without a running host, and sufficient for the serial
one-task-at-a-time flow. The port keeps the choice reversible (NFR-4).

### 5.3 Host enforcement surface (mechanisms present on OpenCode v2.5.1)

Enforcement is layered, because no single layer is trusted alone. The
surfaces below were confirmed present in the installed v2.5.1 server-plugin
documentation; exactly which of them *block* is scoped honestly in R-1.

1. **Registered tools** (`ctx.tool.transform`): the plugin's stage
   advancement, task start, PR open, merge, and tag operations exist only as
   `loomcode_*` tools whose executors call `core/workflow.decide` first. The
   plugin itself never advances state except through them.
2. **Registered agents** (`ctx.agent.transform`): a read-only
   `loomcode-reviewer` subagent, and an implementer profile whose permission
   rules deny merge/tag/direct-push shell patterns. Reviews run in a fresh
   `ctx.session` created by the plugin with a prompt the plugin constructs
   (including prior findings on re-review, REQ-4.2a); independence comes
   from that prompt construction plus the read-only permissions — freshness
   alone would guarantee nothing.
3. **Permission hook** (`ctx.permission.hook("evaluate")`): the V2 docs
   state a hook may set the decision `effect` to `deny`; LoomCode uses it to
   deny known bypass patterns (direct `git push` to `release/*`/`main`,
   `gh pr merge`, tag pushes) regardless of which agent issues them.
4. **GitHub branch protection (backstop, agent-independent):** QG-6 holds
   even if every in-host layer fails, provided `release/*` and `main` are
   protected against direct pushes (assumption already recorded in
   requirements §11). Plugin initialization verifies this protection through
   `ports/github` and **fails closed** — Stage-4 automation stays disabled —
   until it is present. Detailed design specifies the exact protection
   settings required.

Risk R-1: the permission hook's `deny` is documented, but whether throwing
from `ctx.tool.hook("execute.before")` or `ctx.shell.hook("create.before")`
reliably blocks execution is *not* documented and must be spiked in the
first Stage-4 implementation task. The spike decides only whether layers
1–3 are backed by tool/shell hooks; it does **not** affect layer 4 or the
tool-only surface, which are the enforcement of record until then. If the
spike shows a hook is non-blocking, that hook is simply not relied upon —
the architecture does not change, but in-host enforcement then rests on
layers 1–3 (layer 3 via the documented permission-hook `deny`) with QG-6
backstopped by the GitHub-side layer 4, and the PR record must say so.

## 6. Project configuration (DEC-03) and LoomCode's own quality set (DEC-04)

Each managed project commits `loomcode.json` at its root (coverage value
below is illustrative for format only — targets are per-project, DEC-04):

```jsonc
{
  "schemaVersion": 1,
  "verification": {
    "commands": {
      "format": "...", "lint": "...", "syntax": "...",
      "boundaries": "...", "unit": "...", "e2e": "..."
    },
    "coverage": { "target": { "lines": 0.80 } }
  }
}
```

The plugin runs exactly this set locally (QG-4); a missing or invalid config
fails verification closed. Commands are opaque strings executed in the task
worktree — LoomCode imposes no stack (DEC-10).

For **LoomCode itself** (DEC-04/DEC-10 values proposed here):

- Stack: TypeScript (ESM, `strict`), tested with Vitest (native TS support
  and coverage via the V8 provider); Prettier for formatting, ESLint for
  linting, `tsc --noEmit` for syntax/type checks, dependency-cruiser for
  boundaries (§3.1).
- Coverage target: **≥ 80% lines** over `src/**` business logic (core,
  ports' consumers, adapters), enforced as a verification command that fails
  below target. Exclusions (e.g. type-only files) must be explicit in the
  config and reviewed. 100% is explicitly not a goal (QG-5).

Rejected: Node's built-in test runner alone — adequate tests, but coverage
tooling is still maturing; Vitest's coverage is a stable, CI-standard gate.

## 7. Design-principles skill (DEC-11)

One versioned skill shipped with the plugin package and registered at
runtime via `ctx.skill.transform` (editor `add`), id
`loomcode-design-principles`. This section is the single home of that id and
its versioning. The initial version is **`0.1.0`** — the manual checklist
first applied to this proposal's independent review (recorded on PR #3) —
and the version is a constant in the skill module, bumped on every content
change and embedded in the skill content itself (the host skill editor
exposes no version field). Registering through the host API — rather than
copying `SKILL.md` into each managed project — keeps a single source of
truth (REQ-1.4) and binds the skill version to the plugin release; the
applied version is recorded in architecture/PR evidence (REQ-2.7), and
during the manual phase (REQ-7A.1) in the PR body.

The skill teaches REQ-2.4 (a)–(e): boundary/interface/dependency-direction
checks, coupling/cohesion judgment, overengineering tests (cite the
requirement justifying each abstraction), the deep-module decomposition
checklist, and how to record exceptions (REQ-2.4e boundary adapters only).
Both proposing/implementing agents and the reviewer agent load the same
skill version, so author and reviewer judge by one rubric.

Known collision risk: a managed project defining the same skill id would,
per host precedence, override the plugin's registration. The
`loomcode-` prefix makes accidental collision unlikely; detailed design
verifies precedence behavior in the registration spike.

Until this automation ships, the skill content is applied manually with
evidence recorded in PRs (REQ-7A.1) and adopted as soon as it is ready
(REQ-7A.2) — starting with the independent review of this very proposal.

## 8. Verification and testing strategy (for LoomCode itself)

- **Unit tests** (Vitest): `core/workflow` gate matrix (every AC in
  requirements §5 expressed as a decision test), `core/review-loop`
  escalation boundaries, `core/state` reconcile contradictions,
  `core/verify` evaluation.
- **Boundary-rule test** (AC-2.5): a deliberate layering violation (a core
  module importing an adapter) introduced in a scratch copy must fail the
  dependency-cruiser step of the local verification set.
- **Adapter tests**: `gh`/`git` adapters against stub executables on `PATH`
  asserting exact argv and parsed `--json` output, including failure modes.
- **E2E tests**: ephemeral Git repository + stub `gh` + fake project config,
  driving two consecutive serial tasks end to end (acceptance checklist §10
  items 3–5), kill/restart resume (item 7, NFR-3), and a deliberate
  design-principle violation shown to block merge (item 4, QG-8). One
  integration test loads the built plugin in a real OpenCode process to
  prove the registration surface works as documented.
- **TDD (QG-3)** applies from the first implementation task: red evidence,
  then green, recorded per task.

## 9. Workflow mapping (summary; detailed design owns the rest)

| Stage | Plugin mechanism |
|---|---|
| 1 Requirements | `loomcode_record_approval` binds developer approval to the exact requirements commit SHA (DEC-01); workflow refuses Stage 2 until that revision is merged into `release/*` (REQ-1.6) |
| 2 Architecture | Same approval binding for this document; detailed design/release-plan/backlog are ordinary reviewed PRs (REQ-2.2), with the backlog decomposed into end-to-end-testable user stories (REQ-2.3) |
| 3 Implement | `loomcode_start_task` enforces one active task, creates worktree + `task/*` branch (REQ-3.1/3.2); TDD and verification evidence recorded via tools before PR (REQ-3.3/3.5) |
| 4 Review/merge | PR via `ports/github`; plugin-spawned fresh-context reviewer session; re-review loop with escalation (REQ-4.2a/b); `loomcode_merge` re-checks latest-commit review + verification + GitHub mergeability at call time and only then invokes the merge — GitHub's own response remains the final arbiter if mergeability changes in between (REQ-4.3) |
| 5 Release | Release initiation requires all task PRs merged + developer action (REQ-5.1); tag created only after GitHub confirms merge to `main` (REQ-5.3) |
| 6 Changes | Requirements/architecture changes re-enter Stages 1/2 approval bindings (REQ-6.2) |
| 7 Resume | §4 reconcile-on-load; idempotent port operations (no duplicate PR/merge/tag, NFR-2) |

## 10. Deferred to detailed design (post-approval)

- Exact `loomcode_*` tool/command names, JSON schemas, and error texts.
- Hook-blocking spike results (R-1, §5.3) and skill-precedence spike (§7).
- `loomcode.json` exact schema, evidence truncation rules in PR bodies (§4).
- Subagent-vs-main-agent delegation heuristic recording (REQ-3.4).
- Release-notes format and tag naming mechanics beyond DEC-02.

## 11. Bootstrap note for this proposal

Per REQ-7A.1 this architecture PR is produced manually: drafted by the main
agent, independently reviewed by a fresh-context reviewer agent with
findings recorded on the PR, and merged manually after developer approval —
the same evidence the automated path will later produce. The stale status
wording in `docs/requirements.md` (gate "completes when PR merges"; PR #2 has
merged) is **not** edited here; it is recorded in the PR body as a follow-up
for a separate bookkeeping PR so approved requirement content is never
changed inside an architecture approval. The follow-up is tracked as
[issue #4](https://github.com/silicaloom/loomcode/issues/4); link the
bookkeeping PR from there when it lands.
