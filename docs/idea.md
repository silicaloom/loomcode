# LoomCode: Project Idea

AI-driven software development for solo developers — lean, Agile, and gate-enforced.

## 1. Vision

LoomCode is a Claude Code plugin that helps solo developers turn ideas into verified software releases. It rests on two core promises:

- **Make AI results trustworthy:** Never rely on AI self-reports. Deterministic checks, real test runs, independent read-only review, and SHA/hash-bound evidence ensure every deliverable genuinely meets approved requirements regardless of model capability.
- **Give the developer visible results after every story:** Each small user story produces a real, observable outcome the developer can inspect and verify right away — catching requirement misunderstandings early instead of after large amounts of code have been written.

At the same time, workflow ceremony invites bypass. LoomCode focuses on deterministic **verification tools** and evidence chains — leaving command-level risk checks and branch protection to Claude Code (permissions, auto mode, sandboxing) and GitHub (branch protection) — keeping the workflow lightweight, non-intrusive, and pleasant for daily solo use, built strictly on Claude Code’s public extension points so it stays resilient as Claude Code evolves.

## 2. Scope

**In scope for `v0.1.0`:**

- Runs on Claude Code and uses Git with GitHub pull requests (PRs).
- Supports a single developer.
- Executes implementation tasks serially within a project.

**Out of scope / deferred to `v0.2+`:**

- Team workflows and parallel task execution.
- Support for opencode and Codex (keep a clean adapter boundary so future adapters are straightforward).
- Parallel next-release branches, hotfix branches from tags, and release-sync PRs.
- Mid-release change impact matrices and separate defect workflows.
- Audit-grade per-requirement SHA evidence summary matrices.
- Persistent `blocked`/`resumed` pause state machines and full-node conflict-arbitration frameworks.

## 3. Division of Responsibilities

| Who | Responsibilities |
| --- | --- |
| Developer | Clarifies and approves requirements, thin architecture, and check configuration; confirms and triggers releases |
| AI (Skills + Read-Only Reviewer) | All judgment work: clarifying ideas, thin architecture, vertical slicing, per-story just-in-time design, TDD with post-green refactoring, and independent review |
| Plugin (Lean Deterministic Core + Hooks) | Only what must be trustworthy and deterministic: content-hash approval and drift detection, a simple path-based guard against AI tool writes to approval/evidence state and Claude settings, serial `task/*` branch lifecycle, trustworthy local verification bound to commit SHA and config hash, pre-push secret scanning, `SubagentStop` review verdict recording, and exact-SHA merge/release automation |

Keep the deterministic core small and deep. Push judgment to skills; keep enforcement in concise, testable plugin code.

## 4. Agile Workflow (No Big Up-Front Detailed Design)

Up-front global detailed design causes premature abstraction, speculative code for future stories, and drift between paper specs and real code. LoomCode replaces it with a thin global boundary and evolutionary per-story design.

### 4.1 Define Requirements

The developer starts with an idea in any language. Following the spirit of [grill-me](https://www.skills.sh/mattpocock/skills/grill-me), the AI checks the existing repository before asking questions, settles prerequisite decisions before dependent ones, and recommends an answer for every open item until every requirement has observable acceptance criteria.

### 4.2 Thin Architecture & Single Approval

After requirements are drafted, the AI proposes a **Thin Architecture** fixing only hard-to-reverse global constraints: runtime/stack, basic layered design and the breadth-level module skeleton (layer responsibilities, allowed dependency direction, top-level module names and boundaries — not their internals), system boundaries, state location, packaging/distribution, and security rules. There is **no Big Up-Front Detailed Design document**; module internals are designed just in time per story.

The developer reviews the planning docs and check configuration together and
locks requirements, architecture, and check configuration with a single
`/loomcode:approve` command (which can also bundle allowlisted local planning,
config, and init edits into one approval PR). Approval binds their content
hashes; any later edit to a locked file invalidates approval and blocks new
tasks until re-approved, eliminating multi-round per-document PR ceremony.
`docs/backlog.md` is intentionally kept outside the hash lock so stories can be
split or refined via developer-merged `docs/*` PRs while `task/*` story
branches remain blocked from modifying it.

### 4.3 Plan a Vertical End-to-End Backlog

The release backlog is derived **directly from approved requirements**, not from a detailed design.

- The first story is always a **Walking Skeleton**: the smallest working end-to-end slice.
- Prefer smaller slices and incremental evolution: start with the happy path and split hardening or consumer hooks into separate slices.
- Every story delivers one primary user scenario, is testable end to end, and fits one focused PR cycle — giving the developer a visible, verifiable result after every story to confirm alignment with intent early and prevent late-stage requirement drift.
- Multi-subsystem work is split into separately testable vertical slices.
- State derivation and gates evolve incrementally as capabilities land — never pre-build fields or branches for future stages in early stories.

### 4.4 Per-Story Loop (Just-in-Time Design + Full TDD)

Each story runs serially on its own `task/*` branch in the main working copy targeting `release/vX.Y.Z`:

1. **Story Planning & Design:** Run an autonomous read-only planning pass
   before coding (via Claude Code's read-only `Plan` subagent) to design
   only what this story needs and check concrete escalation triggers
   (oversized US needing a `docs/*` split, requirement/architecture
   ambiguity, hard-to-reverse trade-offs, or greenfield check
   confirmation); proceed autonomously when clear, pause for the developer
   only when a trigger fires, and record non-obvious module-level decisions
   in `docs/design/<module>.md` (two-level design).
2. **Red:** Write and record failing test(s) for the story’s acceptance criteria before coding (`behavior` stories require at least one failing test check; `refactor` stories and planned `docs` backlog stories are exempt, while ad-hoc Markdown-only edits follow the docs-only flow in R5.9).
3. **Green:** Write the simplest implementation that passes the tests (strict YAGNI — never pre-build fields, options, or layers for future stories).
4. **Refactor (Mandatory before PR):** While tests are green, eliminate duplication, consolidate growing interfaces, and keep modules deep.
5. **Verify, Scan, Open PR:** Run configured checks on a clean working tree bound to commit SHA and config hash, run pre-push secret scanning (default on, configurable), and open or update the PR idempotently with concise implementation notes and evidence.
6. **Independent Read-Only Review & Merge:** A fresh read-only reviewer inspects fixed review-packet files using a neutral prompt (preventing author steering). It checks acceptance criteria, overengineering/YAGNI, test quality, and security. A hook binds the structured verdict to the commit SHA. Up to three rounds are allowed before stopping for the developer. Once verified and reviewed with zero blocking findings, the plugin merges with exact-SHA matching (`--match-head-commit`), switches back to and syncs `release/vX.Y.Z`, and deletes the `task/*` branch.

### 4.5 Accept and Release

When every backlog story has merged, the developer confirms acceptance and triggers release with `/loomcode:release` (`disable-model-invocation: true`). The plugin deterministically updates concise release notes / `CHANGELOG.md` and configured `versionFiles`, merges `release/vX.Y.Z` into `main` through a GitHub PR, and creates tag `vX.Y.Z` on the main merge commit once GitHub confirms the merge (idempotent on retry). Versions follow `vX.Y.Z` starting at `v0.1.0`.

## 5. Engineering, Distribution & Security Standards

- **Design principles:** Keep layer and module boundaries clear, with low coupling and high cohesion; follow KISS and YAGNI and avoid overengineering; prefer deep modules (hiding substantial functionality behind simple interfaces) over shallow pass-through wrappers; apply these principles during every story’s design and post-green refactor pass. Enforce mechanically checkable principles (such as dependency direction) as gates, and guide the rest through skills and the review checklist.
- **Lean documentation & structural hygiene:** Single source of truth, two-level design (`docs/architecture.md` + `docs/design/<module>.md`). Code, comments, and LoomCode docs are written in English.
- **Testing & verification:** Standard checks are scaffolded on initialization, at least one test check is required, CI is optional, and all configured checks run locally before opening a PR. Default coverage targets are 90% on business logic (adjustable per project), with meaningful tests only.
- **Verification integrity & security (practical solo-developer focus):** LoomCode focuses on making verification results trustworthy while leaving command-risk controls and server-side branch protection to Claude Code (permissions, auto mode, sandboxing) and GitHub (branch protection):
  - *Developer-only approval & release commands and simple guard:* `/loomcode:approve` and `/loomcode:release` set `disable-model-invocation: true`; a lightweight path-based `PreToolUse` guard blocks AI file-tool writes to `loomcode.approvals.json`, `.loomcode/` (state and evidence), `.claude/settings.json`, and `.claude/settings.local.json` without inspecting shell commands. `/loomcode:init` idempotently scaffolds `.claude/settings.json` with default `permissions.ask` rules (`approve`, `release`, raw `git push*`, and `gh pr merge*`) so GitHub Free private repositories without branch protection are protected out of the box, while agent-invoked flows stay on gated CLI subcommands rather than shell command parsing. SHA-256 content hashes in `loomcode.approvals.json` lock `docs/requirements.md`, `docs/architecture.md`, and `loomcode.config.json` and block new stories on drift until re-approved.
  - *Trustworthy verification & review evidence:* plugin-executed verification on a clean tree bound to commit SHA and config hash; independent read-only review with neutral prompt, external content treated as untrusted data, obvious security issues flagged as blocking findings, and `SubagentStop`-recorded verdicts bound to the reviewed commit SHA; exact-SHA merge (`--match-head-commit`).
  - *Basic pre-push secret leak prevention:* default-on configurable secret scan in the plugin push flow.
  - *Fail closed on verification & state errors:* failed checks, failed required Git/GitHub queries, or missing/mismatched/corrupted evidence stop execution rather than silently passing.

## 6. Building LoomCode with LoomCode

LoomCode builds itself with this workflow starting from the Walking Skeleton. All subsequent changes to this repository follow the in-force workflow (story/task-branch or docs-only flow, approval and evidence). Until a step is automated, it is performed with available tools and its evidence is recorded manually; each automated capability is adopted as soon as it merges.

[Superpowers](https://github.com/obra/superpowers), [grill-me](https://www.skills.sh/mattpocock/skills/grill-me), and `nightshift` serve as design references only — none of them are installed or dependencies.
