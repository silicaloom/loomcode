# LoomCode Requirements

- Document ID: `requirements`
- Revision: `1`
- Status: `pending-developer-approval`
- Target release: `v0.1.0`
- Vision and scope source: [`docs/idea.md`](../../docs/idea.md)

This document defines the verifiable requirements for LoomCode `v0.1.0`. The vision, workflow overview, and project-wide practices in `docs/idea.md` remain the product source of truth; this document turns them into observable acceptance criteria.

## Scope

### In scope

- An OpenCode V2 server plugin implemented as an npm-compatible TypeScript package.
- One project per LoomCode instance, with serial task execution inside each project.
- GitHub pull requests as the only change-integration path, using a `task/*` -> `release/*` -> `main` branch flow.
- The complete workflow: requirements approval, architecture approval, release planning, TDD task implementation, independent review and automatic merge, acceptance and release, requirement changes and bug fixes, and resume after interruption.
- Developer interaction through OpenCode commands, tools, and explicit approval gates.
- Automated orchestration of fresh OpenCode sessions for AI roles that need isolated context.

### Out of scope

- Team workflows, concurrent tasks in the same project, or parallel task execution.
- Claude Code and Codex adapters. The design must keep the workflow core independent of OpenCode so these can be added later.
- Git hosts other than GitHub, and non-GitHub pull request flows.
- A dedicated desktop, web, or terminal user interface beyond OpenCode commands, tools, prompts, and status output.
- Automatic merging that bypasses GitHub branch protection or repository rules.

## Glossary

- **Project**: the Git repository managed by one LoomCode plugin instance.
- **Workflow artifact**: a Git-tracked file under `.loom/` that records requirements, architecture, plans, tasks, evidence, reviews, or releases.
- **Gate**: a deterministic rule enforced by the plugin that blocks a workflow transition until its required evidence and approvals are current.
- **Approval**: an explicit developer decision recorded against a specific artifact revision and commit.
- **Evidence**: recorded command output, commit SHA, timestamps, session IDs, and structured results tied to a specific commit or pull request.
- **Independent reviewer**: a fresh OpenCode session using the LoomCode reviewer role that receives only the context required to review a pull request.
- **Fresh context**: a new OpenCode session that has no prior conversation history from the author or another role.

## Functional Requirements

### FR-1: Project setup and configuration

The plugin must initialize and read project configuration from a Git-tracked `.loom/config.json`.

Acceptance criteria:

1. Initializing a project creates `.loom/config.json` with the repository owner/name, base branch (`main`), release branch convention, and verification checks.
2. `.loom/config.json` declares named local verification checks covering formatting, linting, syntax/type checking, unit tests, and end-to-end tests, plus meaningful coverage targets.
3. Missing or invalid configuration produces an actionable error and blocks workflow transitions that depend on it.
4. Configuration can be inspected and validated without modifying the repository.

### FR-2: Workflow artifacts and single source of truth

Workflow documents and decisions must live in Git under `.loom/`; plugin storage may hold only rebuildable runtime data.

Acceptance criteria:

1. Requirements, architecture, detailed design, release plan, backlog/user stories, tasks, implementation notes, verification evidence, review records, release notes, change requests, and bug reports are stored as versioned files under `.loom/`.
2. Each artifact records its identifier, revision, status, and the commit SHA or pull request it belongs to where applicable.
3. Approvals, review verdicts, and verification results are tied to a specific artifact revision or commit SHA.
4. Deleting plugin cache or `ctx.storage` does not lose workflow decisions or evidence; the plugin can reconstruct its view from Git and GitHub.
5. Runtime cache may store locks, active session mappings, and transient progress, but never the only copy of a decision or evidence.

### FR-3: Requirements gathering and approval

The plugin must support drafting requirements in any language the developer uses, asking follow-up questions, and gating architecture work on developer approval.

Acceptance criteria:

1. The requirements workflow inspects existing project context before asking questions, asks prerequisite decisions before dependent ones, and offers a recommendation for every open decision.
2. AI can turn an idea or draft in any language into functional and nonfunctional requirements where every requirement has observable acceptance criteria.
3. Requirements revisions are recorded in `.loom/` and proposed through a pull request into the target release branch.
4. Architecture work is blocked until the developer has explicitly approved the current requirements revision and its pull request has merged into the release branch.
5. Changing an approved requirement creates a new revision and requires a new developer approval before dependent architecture or implementation work proceeds.
6. Approval records include the approver identity, timestamp, revision, and commit SHA that was approved.

### FR-4: Architecture design and approval

The plugin must support architecture design after requirements approval and enforce a developer approval gate before planning and implementation.

Acceptance criteria:

1. Architecture work cannot start until FR-3 gate 4 is satisfied.
2. The architecture artifact describes system boundaries, module responsibilities, interfaces, and major technical tradeoffs.
3. Architecture guidance covers clear layer/module boundaries, low coupling, high cohesion, avoidance of overengineering, and preference for deep modules over pass-through wrappers.
4. Design principles that cannot be checked mechanically are provided to the architecture agent through a skill rather than a brittle automated gate.
5. Implementation and release-planning tasks are blocked until the developer explicitly approves the current architecture revision and its pull request has merged into the release branch.
6. Changing approved architecture creates a new revision and requires a new developer approval before dependent work proceeds.

### FR-5: Detailed design, release plan, and backlog

Within approved requirements and architecture, AI must produce detailed design, release planning, and backlog artifacts through independently reviewed pull requests without separate developer approval.

Acceptance criteria:

1. The plugin supports creating a detailed design, release plan, and backlog for a target release without a separate developer approval gate.
2. The backlog decomposes each release into user stories; every user story delivers an end-to-end testable user scenario and maps to one implementation task.
3. Each planning document is proposed through a pull request into the release branch and cannot auto-merge until it has passed independent review.
4. Planning artifacts remain consistent with the approved requirements and architecture revisions; the plugin detects and blocks work based on stale approvals.

### FR-6: Task execution and TDD

Each user story must be implemented as one serial task in a dedicated Git worktree and task branch with recorded TDD and verification evidence.

Acceptance criteria:

1. The plugin allows at most one active implementation task per project at a time.
2. The next task cannot start until the previous task's pull request has merged into the release branch.
3. Starting a task creates a dedicated Git worktree on a `task/<id>-<slug>` branch based on the current release branch.
4. For new or changed behavior, the task workflow records tests written and run before implementation, including expected failure evidence and subsequent passing evidence.
5. The author agent runs the full configured local verification suite in the task worktree before opening the task pull request.
6. A task pull request is not opened when any required verification check fails, and the blocking failure is reported to the developer.
7. Implementation notes are recorded in `.loom/` and included with the task pull request.
8. Task pull requests target the release branch and contain the task identifier, user story, summary of changes, verification summary, and implementation notes location.
9. Delegating part of a task to a subagent is optional and depends on whether the existing context is useful; the task remains one serialized task with one reviewable pull request.

### FR-7: Independent review and automatic merge

Every pull request that does not require developer approval must pass independent review before the plugin can merge it.

Acceptance criteria:

1. Before review, the plugin creates a fresh OpenCode session for the independent reviewer with no author conversation history.
2. The reviewer receives only the minimal context needed: the pull request diff, relevant approved requirements/architecture/design documents, task or planning artifact, and verification evidence.
3. The reviewer records structured findings classified as blocking or non-blocking, plus a verdict of approved or changes requested, in `.loom/` and on the pull request.
4. The author addresses blocking findings; any new commit invalidates the previous review verdict and requires a new independent review.
5. The plugin merges automatically only when the latest commit has an approved independent review, all applicable verification evidence matches the latest commit and passed, and GitHub reports the pull request is mergeable under repository rules.
6. The plugin never force-merges, bypasses branch protection, or ignores required GitHub checks or reviews.
7. If GitHub or a required check blocks the merge, the plugin leaves the pull request open and reports the exact blocker.
8. Review and merge operations are idempotent: retrying after a partial failure does not create duplicate reviews, comments, or merges.

### FR-8: Acceptance testing and release

The plugin must support release readiness, developer acceptance and release initiation, release pull requests, and post-merge tagging.

Acceptance criteria:

1. A release is reported ready for acceptance only when all task pull requests in its release plan have merged into the release branch and required verification evidence is current.
2. The developer explicitly records acceptance and initiates the release; no release pull request is opened without that decision.
3. AI records release notes in `.loom/` and opens a pull request from the release branch into `main`.
4. The release pull request is subject to independent review where developer approval is not the gate, and is merged only when the recorded developer acceptance is current and GitHub permits the merge.
5. After GitHub confirms the release pull request merged, the plugin creates the release tag `vX.Y.Z` on the merge commit and records the tag in release evidence.
6. Versioning follows `vMAJOR.MINOR.PATCH`: new features increment minor, bug fixes increment patch, and breaking changes increment major.
7. The plugin supports starting the next release from `main` and handling hotfix releases through the same branch and pull request path.

### FR-9: Requirements changes and bug fixes

The plugin must handle change requests and bug reports with impact analysis and route them to the correct approval or task flow.

Acceptance criteria:

1. The developer can submit a change request or bug report; AI analyzes it and records the analysis in `.loom/`.
2. If the change affects approved requirements or architecture, the plugin routes it to the corresponding developer approval gate before dependent work proceeds.
3. A bug fix or change that stays within approved requirements and architecture proceeds through the normal task workflow.
4. Documentation updates caused by a change or fix go through pull requests using the same `task/*` -> `release/*` path.
5. The recorded analysis states whether requirements, architecture, or only implementation/tests are affected and why.

### FR-10: Resume and reconciliation

The plugin must preserve progress across OpenCode or machine restarts and reconcile stale local state before continuing.

Acceptance criteria:

1. Workflow progress, approvals, reviews, verification evidence, active task, and release state survive plugin reload and process restart.
2. On resume, the plugin reconciles saved state against local Git branches/worktrees/commits and GitHub pull request, merge, check, and tag state.
3. Evidence or approvals tied to a superseded commit or revision are detected as stale and cannot satisfy a gate.
4. Resuming does not repeat completed external actions such as creating an existing pull request, review comment, merge, or tag.
5. Interrupted operations leave a recoverable state and report what was resumed, what was reconciled, and what remains blocked.
6. Stale locks from a crashed process can be detected and safely recovered without allowing two active tasks in one project.

### FR-11: Commands, tools, agents, and orchestration

LoomCode must expose workflow control through OpenCode commands and tools and orchestrate AI roles in dedicated sessions.

Acceptance criteria:

1. The plugin registers discoverable `/loom-*` commands covering initialization, requirements, architecture, planning, task execution, review, release, changes/bugs, and status/resume.
2. The plugin registers tools that let an agent read workflow status, create or update artifacts, request approvals, and advance allowed workflow steps.
3. The plugin registers role-specific agents and skills for requirements questioning, architecture design, implementation, and independent review.
4. AI work that needs a role-specific context is run in a plugin-created session whose session ID is recorded in evidence; the developer is notified when input or approval is required.
5. The plugin enforces gates deterministically: attempts to skip approvals, verification, independent review, serial task ordering, or merge conditions are rejected with a clear reason.
6. A status command reports current release, active task, completed steps, pending approvals, blockers, and the next allowed action.

### FR-12: Verification execution and evidence

The plugin must run configured local verification checks and record trustworthy evidence.

Acceptance criteria:

1. Each configured check runs locally in the task worktree with the configured command and timeout.
2. Evidence records check name, command, exit code, pass/fail status, duration, timestamp, commit SHA, and a bounded output summary or artifact reference.
3. The full required check set runs before opening a task pull request and before merge when applicable.
4. Evidence is invalidated when the associated commit SHA changes.
5. A check failure blocks the dependent workflow transition and identifies the failing check and relevant output.
6. CI may optionally run the same checks, but local verification remains sufficient to complete a task without CI.

### FR-13: GitHub gateway

GitHub interactions must be isolated behind a gateway with explicit authentication fallback.

Acceptance criteria:

1. The plugin performs GitHub operations through an internal gateway interface that can be replaced by a fake in tests.
2. Authentication prefers `GITHUB_TOKEN` or an active OpenCode GitHub integration, and falls back to an authenticated `gh` CLI when a token is unavailable.
3. The gateway supports reading repository and branch state, creating and reading pull requests, posting review results, checking mergeability and rules, merging pull requests, and creating and reading tags.
4. Gateway errors preserve the actionable GitHub error message and never expose secret tokens in logs or artifacts.
5. GitHub operations used by resume are idempotent or safely reconcile existing state.

## Nonfunctional Requirements

### NFR-1: OpenCode V2 compatibility

- The plugin uses documented public OpenCode V2 plugin interfaces (`@opencode/plugin`) and does not depend on OpenCode private internals or V1 APIs.
- The package declares its compatible OpenCode/plugin API version and is tested against the installed OpenCode V2 version.
- Core workflow logic is separated from the OpenCode adapter so future hosts can be added.

### NFR-2: Modularity and maintainability

- Modules follow clear boundaries, low coupling, high cohesion, and deep interfaces that hide substantial behavior rather than pass-through wrappers.
- The implementation avoids speculative abstractions and overengineering beyond the `v0.1.0` requirements.
- Code and comments are in English, and comments are added only where they add value.
- Each piece of information has one source of truth; documentation does not duplicate facts already expressed by code or another artifact.

### NFR-3: Reliability and idempotency

- Workflow transitions validate preconditions before mutating Git, GitHub, or `.loom/` state.
- External mutations are idempotent or reconcilable after partial failure.
- File writes to workflow artifacts are atomic enough to avoid corrupting evidence after interruption.
- Errors are surfaced with enough context to decide the next action.

### NFR-4: Security and safety

- Secrets and authentication tokens are never written to `.loom/`, logs, pull request bodies, or review artifacts.
- Commands are executed without shell injection from task titles, branch names, or untrusted model output.
- Paths are constrained to the project, worktrees, and `.loom/` as intended; path traversal is rejected.
- The plugin never bypasses GitHub protections or performs destructive Git operations without explicit recovery rules.

### NFR-5: Testability and coverage

- Business logic is covered by unit and end-to-end tests without requiring real GitHub access; fakes implement the GitHub and agent/session boundaries.
- End-to-end tests use real temporary Git repositories and worktrees for Git behavior.
- A meaningful coverage target is enforced locally: at least 80% line coverage for core workflow modules, with all business rules covered by behavior-focused tests; redundant tests are not added just to reach 100%.
- An OpenCode plugin smoke test verifies registration, commands/tools availability, and cleanup.

### NFR-6: Observability

- Each workflow transition records a structured, human-readable log entry and durable evidence where relevant.
- Status output distinguishes completed, pending, blocked, stale, and failed states.

### NFR-7: Usability

- Commands report the exact artifact revision, commit, or pull request involved in an approval or blocker.
- Errors state what failed, why, and the next allowed action.
- Developer approval prompts make the revision and consequences clear.

### NFR-8: Performance

- Deterministic gates and status checks avoid unnecessary model calls.
- Verification and GitHub operations honor configured timeouts and report timeouts clearly.
- Serial task execution is enforced without busy-waiting or unbounded background processes.

### NFR-9: Portability

- The plugin runs where OpenCode V2 runs on macOS and Linux, avoiding platform-specific assumptions in Git and shell handling where practical.
- Repository workflows use Git and GitHub concepts only; project verification commands come from project configuration.

### NFR-10: Extensibility

- The workflow state machine and gates do not import OpenCode or GitHub implementations directly.
- Role definitions and verification check declarations are data-driven enough to support future hosts and additional checks.

## Release v0.1.0 Acceptance Criteria

The release is acceptable when all of the following are demonstrated with recorded evidence:

1. A complete workflow from requirements draft to release tag runs end to end in automated tests using real temporary Git repositories, a fake GitHub gateway, and deterministic AI-session fixtures.
2. Negative gate tests prove that architecture cannot start before requirements approval, implementation cannot start before architecture approval, a second task cannot start before the previous task merges, a failing verification blocks PR creation, a stale review blocks merge, and release cannot start before acceptance.
3. Resume tests prove that deleting plugin cache and restarting reconstructs state from Git/GitHub, stale evidence is rejected, and completed PR/merge/tag actions are not duplicated.
4. Independent review tests prove the reviewer receives a fresh session with no author history and only the minimal required context, and blocking findings prevent merge until fixed and re-reviewed.
5. GitHub gateway tests prove authentication fallback, secret redaction, mergeability/rule enforcement, and reconciliation behavior.
6. The plugin loads in OpenCode V2, registers its commands, tools, agents, and skills, and unloads cleanly in a smoke test.
7. Local verification covers formatting, linting, type checking, unit tests, end-to-end tests, coverage target, and a plugin smoke test.
8. Project documentation lets an agent with fresh context find the workflow, architecture, configuration, and development instructions without relying on prior conversation history.

## Open Decisions

None for `v0.1.0`. Implementation choices such as exact module layout, storage schema details, and test tooling are delegated to architecture and detailed design within these requirements.
