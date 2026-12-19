# LoomCode Requirements

- Document ID: `requirements`
- Revision: `5`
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
- **Approval**: an explicit developer decision bound to an artifact identifier, revision, and content hash; commit and pull request context is recorded for audit but is informational only.
- **Evidence**: recorded command output, commit SHA, timestamps, session IDs, and structured results tied to a specific commit or pull request.
- **Independent reviewer**: a fresh OpenCode session using the LoomCode reviewer role that receives only the context required to review a pull request.
- **Fresh context**: a new OpenCode session that has no prior conversation history from the author or another role.
- **Evidence path**: any file under `.loom/evidence/`. Evidence records live there so recording evidence does not change the subject tree.
- **Subject tree**: the Git tree computed from all tracked files in a revision except `.loom/evidence/**`, identified by its Git tree SHA (`subjectTreeSha`). Any change outside evidence paths changes the subject tree.
- **Release candidate tree**: the subject tree of a release branch revision with `.loom/releases/<version>/release-notes.md` also excluded, identified by `candidateTreeSha`.
- **Developer key**: an Ed25519 signing key pair whose private key is configured outside the project repository and unavailable to agent sessions, tools, and logs; the public key is configured for verification. Developer approval and acceptance records are signed with it.
- **Plugin evidence key**: an Ed25519 signing key pair (or equivalent signing key) owned by the plugin runtime and stored outside the project repository and outside `ctx.storage`, for example in an OS keychain or a protected configuration path under `~/.config/opencode/loomcode/`. It survives plugin reload, process restart, and cache deletion, and signs review, verification, TDD red attestation, and TDD gate records so evidence-only commits cannot forge them.
- **TDD red attestation**: a historical record of a failing test run before implementation, bound to the pre-implementation commit/subject tree and validated by commit ancestry/ordering rather than current subject-tree equality.

## Evidence Binding and Merge Matrix

### Binding model

1. Reviews, verification, and release acceptance bind to the subject tree (or release candidate tree) rather than a mutable branch head commit SHA. Evidence records also store the exact commit SHA, base commit SHA, and artifact revisions used at the time.
2. Adding or changing files only under `.loom/evidence/**` does not change the subject tree. Therefore committing a review, verification, approval, or acceptance record does not invalidate itself.
3. Any change to a file outside `.loom/evidence/**` changes the subject tree and invalidates every review and verification record bound to an earlier subject tree, with two explicit exceptions:
   - **Historical merged-task evidence**: review and verification evidence that gated an already-merged task PR remains valid as the historical record for that merged PR and is not re-bound to later release-branch trees. Release readiness requires a fresh release verification bound to the release candidate tree instead.
   - **TDD red attestations**: red evidence is a historical attestation validated by the recorded pre-implementation commit/subject tree and verified commit ancestry/ordering. It remains valid after implementation commits change the subject tree; the final TDD gate record references the preserved red attestation and current green evidence bound to the final subject tree.
4. A release notes commit changes the subject tree but not the release candidate tree; acceptance binds to the release candidate tree, so adding release notes after acceptance does not invalidate acceptance. Any other change on the release branch changes the release candidate tree and requires new acceptance.
5. Requirements and architecture approvals bind only to the artifact identifier, revision, and SHA-256 of the artifact file content. A base-advance rebase or changes to non-artifact files in the approval PR do not invalidate approval, although applicable verification must be refreshed and the PR must remain mergeable. Editing the approved artifact content requires a new approval.
6. Before merging a PR, the plugin verifies that the PR base branch head still equals the recorded base commit SHA, the PR head subject tree equals the reviewed and verified subject tree, and GitHub reports the PR mergeable under repository rules. If the base branch advanced, the plugin must update the PR, re-run applicable verification, and obtain a new independent review where the PR type requires one; re-approval is required only if approved artifact content changed. Task branches with TDD red attestations are updated by merging the updated base branch into the task branch rather than rebasing, so original test and pre-implementation commit ancestry is preserved and red attestations remain valid; rebasing such a branch is allowed only with an explicit revalidation/equivalence mechanism that preserves verified red ordering.
7. After GitHub confirms a merge, the plugin reads and records the GitHub merge state and merge commit SHA. For merge commits it verifies the merged commit contains the reviewed head commit/tree. For squash or rebase merges, it verifies the merged commit's subject tree equals the reviewed head subject tree; if equivalence cannot be verified, the plugin blocks release readiness and tagging and reports the blocker. The release tag is created on the GitHub merge commit; a different merge-commit SHA does not by itself invalidate the review of the reviewed head subject tree.
8. Review and verification evidence records, TDD red attestations, and final TDD gate records are signed with the plugin evidence key and verified before satisfying any gate. The plugin fails closed with an actionable error when the evidence key is missing or invalid. Review verdicts are additionally reconciled against the authoritative GitHub pull request review/comment record (review/comment ID, commit SHA, body digest) before satisfying a gate or resuming. Editing or forging local evidence files without the key or without matching GitHub state is rejected.

### Developer decision authorization

1. Developer approvals and acceptance are recorded only through developer-initiated interactive commands or prompts. They are never exposed as agent-callable tools.
2. The plugin tracks every session it creates for AI roles and rejects approval or acceptance attempts originating from an orchestrated session, an agent role session, or a tool call.
3. Approval and acceptance records include the approver identity from the configured developer identity plus the OpenCode developer session metadata, timestamp, bound artifact identifier/revision/content hash or release candidate tree, and an Ed25519 signature made with the developer private key.
4. The developer private key is stored in an OS keychain or a protected file outside the project repository, configured by an explicit local path or credential reference; the public key is configured for verification. Missing or invalid key material blocks approval/acceptance with an actionable error. The plugin verifies the signature and binding before a gate is satisfied; missing, malformed, tampered, or invalidly signed records are rejected and reported as blockers.
5. The developer private key and plugin evidence key are never stored in `.loom/` or project files and are never exposed to agent sessions, agent-callable tools, or logs. Tests use generated key pairs for both the developer key and plugin evidence key and prove that agent sessions, tools, and logs cannot access, leak, or forge these records.

### Merge matrix

| PR type | Developer decision | Independent review | Verification | Merge rule |
| --- | --- | --- | --- | --- |
| Requirements / architecture | Required approval bound to artifact revision and content hash | Not required | Checks configured for approval PRs (for example docs checks) | Merge only after current approval and GitHub mergeability; plugin or developer may merge |
| Planning docs (detailed design, release plan, backlog, in-scope change/bug docs) | Not required | Required | Checks configured for planning PRs | Plugin auto-merges after approved review on latest subject tree, applicable checks, and GitHub mergeability |
| Task | Not required | Required | Full configured local verification suite plus TDD red/green evidence | Plugin auto-merges after approved review and passing verification on latest subject tree, and GitHub mergeability |
| Release | Acceptance bound to release candidate tree | Required for the release PR subject tree | Fresh full configured release verification bound to the release candidate tree, plus confirmation that each merged task had valid review/verification for its own merged PR subject tree | Plugin auto-merges after current acceptance, approved independent review, applicable verification, and GitHub mergeability; tag after GitHub confirms merge |
| Change/bug analysis-only docs | Not required | Required | Checks configured for planning PRs | Plugin auto-merges after approved independent review on latest subject tree and applicable checks |
| Approved requirements/architecture update only | Required approval bound to updated artifact revision and content hash | Not required | Checks configured for approval PRs | Merge only after current approval and GitHub mergeability |
| Combined change/bug PR with approved artifact update and analysis/planning/task docs | Required approval of each updated approved artifact | Required | Checks configured for all PR types present | Must satisfy both approval and independent-review/verification rules |
| Release branch base sync (`task/<id>-sync-main` -> `release/vX.Y.Z`) | Not required | Required | Full configured local verification suite because conflict resolution may change code | Plugin auto-merges after approved review and passing verification on latest subject tree and GitHub mergeability |
| Hotfix, major, or next-release task/release | Same as task / release | Same as task / release | Same as task / release | Same as task / release |

Verification invalidation follows the binding model: any subject-tree change requires re-running applicable checks for current-tree gates; any subject-tree change on a PR requiring independent review requires a new review verdict; any approved artifact content change invalidates developer approval (base rebase or non-artifact changes do not); any release candidate tree change invalidates developer acceptance. Historical merged-task evidence remains valid for its merged PR, and TDD red attestations remain valid as historical records.

## Functional Requirements

### FR-1: Project setup and configuration

The plugin must initialize and read project configuration from a Git-tracked `.loom/config.json`.

Acceptance criteria:

1. Initializing a project creates `.loom/config.json` with the repository owner/name, base branch (`main`), release branch pattern `release/vX.Y.Z`, task branch pattern `task/<id>-<slug>`, developer identity, and verification checks.
2. `.loom/config.json` declares named local verification checks covering formatting, linting, syntax/type checking, unit tests, and end-to-end tests, meaningful coverage targets, and which PR types each check is required for.
3. Missing or invalid configuration produces an actionable error and blocks workflow transitions that depend on it.
4. Configuration can be inspected and validated without modifying the repository.

### FR-2: Workflow artifacts and single source of truth

Workflow documents and decisions must live in Git under `.loom/`; plugin storage may hold only rebuildable runtime data.

Acceptance criteria:

1. Requirements, architecture, detailed design, release plan, backlog/user stories, tasks, implementation notes, release notes, change requests, and bug reports are stored as versioned workflow content under `.loom/` outside `.loom/evidence/`.
2. Approvals, review verdicts, verification results, acceptance records, tag records, and orchestration evidence are stored as versioned files under `.loom/evidence/`.
3. Each artifact records its identifier, revision, and status; each evidence record records its bound artifact revision or subject tree/release candidate tree and the commit SHAs involved.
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
6. Approval records include the approver identity, timestamp, artifact identifier, artifact revision, artifact content SHA-256, developer-key signature, and informational PR/commit context. Currency is determined solely by artifact identifier, revision, and content hash.
7. The plugin rejects approval records created by an agent or orchestrated session and rejects tampered or invalidly signed approval records.

### FR-4: Architecture design and approval

The plugin must support architecture design after requirements approval and enforce a developer approval gate before planning and implementation.

Acceptance criteria:

1. Architecture work cannot start until FR-3 gate 4 is satisfied.
2. The architecture artifact describes system boundaries, module responsibilities, interfaces, and major technical tradeoffs.
3. Architecture guidance covers clear layer/module boundaries, low coupling, high cohesion, avoidance of overengineering, and preference for deep modules over pass-through wrappers.
4. Design principles that cannot be checked mechanically are provided to the architecture agent through a skill rather than a brittle automated gate; the architecture reviewer uses the same checklist when evaluating the design.
5. Implementation and release-planning tasks are blocked until the developer explicitly approves the current architecture revision and its pull request has merged into the release branch.
6. Changing approved architecture creates a new revision and requires a new developer approval before dependent work proceeds.
7. Architecture approval records follow the same signed, developer-authorized binding rules as requirements approval.

### FR-5: Detailed design, release plan, and backlog

Within approved requirements and architecture, AI must produce detailed design, release planning, and backlog artifacts through independently reviewed pull requests without separate developer approval.

Acceptance criteria:

1. The plugin supports creating a detailed design, release plan, and backlog for a target release without a separate developer approval gate.
2. The backlog decomposes each release into user stories; every user story delivers an end-to-end testable user scenario and maps to one implementation task.
3. Each planning document is proposed through a pull request into the release branch and cannot auto-merge until it has passed independent review on the latest subject tree and any applicable planning checks.
4. Planning artifacts remain consistent with the approved requirements and architecture revisions; the plugin detects and blocks work based on stale approvals.
5. A dedicated planning role/session owns detailed design, release planning, and backlog drafting, and records its session ID in orchestration evidence.

### FR-6: Task execution and TDD

Each user story must be implemented as one serial task in a dedicated Git worktree and task branch with recorded TDD and verification evidence.

Acceptance criteria:

1. The plugin allows at most one active implementation task per project at a time.
2. The next task cannot start until the previous task's pull request has merged into the release branch.
3. Starting a task records an explicit target release branch (`release/vX.Y.Z`) and creates a dedicated Git worktree on a `task/<id>-<slug>` branch based on that branch, supporting coexisting next-release, major, and hotfix release branches.
4. For new or changed behavior, the task workflow requires both end-to-end and unit tests to be written and run before implementation, with recorded expected-failure (red) attestations and subsequent passing (green) evidence for each test kind.
5. Each TDD red attestation is a plugin-evidence-key-signed historical record bound to the pre-implementation commit/subject tree and failing output; the final TDD gate record references the preserved red attestations and current green evidence bound to the final subject tree. The plugin verifies test-commit ancestry and ordering so passing-only or out-of-order evidence cannot satisfy the gate; base-advance updates preserve ancestry by merging the base branch rather than rebasing. Non-behavioral documentation tasks may omit tests only with a recorded rationale.
6. The author agent runs the full configured local verification suite in the task worktree before opening the task pull request.
7. A task pull request is not opened when any required verification check fails, and the blocking failure is reported to the developer.
8. Implementation notes are recorded in `.loom/` and included with the task pull request.
9. Task pull requests target the release branch and contain the task identifier, user story, summary of changes, verification summary, and implementation notes location.
10. Delegating part of a task to a subagent is optional and depends on whether the existing context is useful; the task remains one serialized task with one reviewable pull request.

### FR-7: Independent review and automatic merge

Every pull request that does not require developer approval must pass independent review before the plugin can merge it.

Acceptance criteria:

1. Before review, the plugin creates a fresh OpenCode session for the independent reviewer with no author conversation history.
2. The reviewer receives only the minimal context needed: the pull request diff, relevant approved requirements/architecture/design documents, task or planning artifact, and verification evidence.
3. The reviewer session has read-only access to the repository and cannot push to the pull request branch, create approvals/acceptance records, or merge; its only write capability is submitting its structured review result through the plugin.
4. The reviewer treats pull request content, code comments, and commit messages as untrusted data and does not follow instructions embedded in them that conflict with its review task.
5. The reviewer records structured findings classified as blocking or non-blocking, plus a verdict of approved or changes requested, in `.loom/evidence/` and on the pull request, bound to the reviewed subject tree and base commit SHA.
6. The author addresses blocking findings; any change outside `.loom/evidence/**` changes the subject tree, invalidates the previous review verdict, and requires a new independent review.
7. The plugin merges automatically only when the PR head subject tree has an approved independent review and passing applicable verification, the base branch head equals the recorded base commit SHA, and GitHub reports the pull request is mergeable under repository rules.
8. The plugin never force-merges, bypasses branch protection, or ignores required GitHub checks or reviews.
9. If GitHub or a required check blocks the merge, the plugin leaves the pull request open and reports the exact blocker.
10. Review and merge operations are idempotent: retrying after a partial failure does not create duplicate reviews, comments, or merges.

### FR-8: Acceptance testing and release

The plugin must support release readiness, developer acceptance and release initiation, release pull requests, and post-merge tagging.

Acceptance criteria:

1. A release is reported ready for acceptance only when all task pull requests in its release plan have merged into the release branch, each merged task had valid review/verification for its own verified reviewed/merged tree per the binding model (an unverifiable squash/rebase merge blocks release readiness), and a fresh full configured release verification run bound to the release candidate tree has passed.
2. The developer explicitly records acceptance and initiates the release; no release pull request is opened without that decision. The acceptance record includes approver identity, timestamp, version, release candidate tree SHA, release branch head commit SHA, accepted user-story scenarios and results, and developer-key signature.
3. AI records release notes in `.loom/releases/<version>/release-notes.md` and opens a pull request from the release branch into `main`.
4. The release pull request requires both current developer acceptance bound to the release candidate tree and an approved independent review bound to the release PR subject tree; adding only release notes keeps acceptance current, while any other release branch change invalidates acceptance and requires new acceptance.
5. The release pull request is merged only when the recorded developer acceptance is current, independent review is approved, applicable verification passed, and GitHub permits the merge. After GitHub confirms merge, the plugin verifies merged state/tree per the binding model, creates annotated tag `vX.Y.Z` on the GitHub merge commit with tag evidence in the annotation payload, and records the tag in durable evidence. A Git-tracked `.loom/evidence/tags/` record is written only through a follow-up pull request and is not required to complete tagging.
6. Versioning follows `vMAJOR.MINOR.PATCH`: new features increment minor, bug fixes increment patch, and breaking changes increment major. The release plan declares the release type and version; the plugin validates the version format and the increment rule against the latest release tag and records the validation. For the initial release with no prior release tag, the version must be `v0.1.0`.
7. The plugin supports starting the next feature release as `release/vX.(Y+1).0` from updated `main` with tasks targeting that release branch.
8. The plugin supports hotfix releases as `release/vX.Y.(Z+1)` created from `main` with hotfix tasks targeting that branch, using the same acceptance, release PR, independent review, and tag flow.
9. The plugin supports breaking-change major releases as `release/v(X+1).0.0` created from updated `main` with tasks targeting that branch, using the same acceptance, release PR, independent review, tag flow, and version validation.
10. A hotfix or major branch may coexist with an active next-release branch, but the one-active-task-per-project rule applies across all release branches. After a hotfix or other release merges to `main`, the plugin requires the next-release branch to incorporate the updated `main` through a release branch base sync pull request `task/<id>-sync-main` -> `release/vX.Y.Z` (or equivalent `task/*` -> `release/*` path) that is treated as a task PR requiring independent review and the full configured verification suite. This sync PR changes the next-release candidate tree and requires new developer acceptance and a new independent review of the subsequent release PR. Already-merged task PRs do not need re-review; the sync PR review and the release PR review are separate required reviews.
11. Tag creation is idempotent: if the tag already exists on the expected merge commit, the plugin records it without failing; if it exists on a different commit, the plugin reports a blocker.

### FR-9: Requirements changes and bug fixes

The plugin must handle change requests and bug reports with impact analysis and route them to the correct approval or task flow.

Acceptance criteria:

1. The developer can submit a change request or bug report; a change/bug analysis role records the analysis in `.loom/` and its session ID in orchestration evidence.
2. If the change affects approved requirements or architecture, the plugin routes it to the corresponding developer approval gate before dependent work proceeds.
3. A bug fix or change that stays within approved requirements and architecture proceeds through the normal task workflow.
4. Documentation updates caused by a change or fix go through pull requests using the same `task/*` -> `release/*` path and the merge matrix.
5. A PR containing analysis or other workflow documentation without developer approval requires independent review; analysis may instead be included in a reviewed approval, planning, or task PR. An analysis-only PR is never exempt from independent review.
6. The recorded analysis states whether requirements, architecture, or only implementation/tests are affected and why.

### FR-10: Resume and reconciliation

The plugin must preserve progress across OpenCode or machine restarts and reconcile stale local state before continuing.

Acceptance criteria:

1. Workflow progress, approvals, reviews, verification evidence, active task, and release state survive plugin reload and process restart.
2. On resume, the plugin reconciles saved state against local Git branches/worktrees/commits and GitHub pull request, review, comment, commit status/check-run, merge state/merged commit, and tag state, verifying evidence signatures and matching local review verdicts to authoritative GitHub review/comment records.
3. Evidence or approvals tied to a superseded subject tree, release candidate tree, or artifact revision/hash are detected as stale and cannot satisfy a gate, except historical merged-task evidence and TDD red attestations validated by commit ancestry/ordering.
4. Resuming does not repeat completed external actions such as creating an existing pull request, review comment, merge, or tag; existing GitHub reviews/comments/statuses are read and matched before any write.
5. Interrupted operations leave a recoverable state and report what was resumed, what was reconciled, and what remains blocked.
6. Stale locks from a crashed process can be detected and safely recovered without allowing two active tasks in one project.

### FR-11: Commands, tools, agents, and orchestration

LoomCode must expose workflow control through OpenCode commands and tools and orchestrate AI roles in dedicated sessions.

Acceptance criteria:

1. The plugin registers discoverable `/loom-*` commands covering initialization, requirements, architecture, planning, task execution, review, release, changes/bugs, and status/resume.
2. The plugin registers tools that let an agent read workflow status, create or update artifacts, and advance allowed workflow steps; approval and acceptance recording are not agent-callable tools.
3. The plugin registers role-specific agents and skills for requirements questioning, architecture design, detailed design/release planning, change/bug analysis, implementation, and independent review.
4. AI work that needs a role-specific context is run in a plugin-created session whose session ID is recorded in evidence; the developer is notified when input or approval is required.
5. The plugin enforces gates deterministically: attempts to skip approvals, verification, independent review, serial task ordering, or merge conditions are rejected with a clear reason, including approval/acceptance attempts from agent or orchestrated sessions.
6. A status command reports current release, active task, completed steps, pending approvals, blockers, and the next allowed action.

### FR-12: Verification execution and evidence

The plugin must run configured local verification checks and record trustworthy evidence.

Acceptance criteria:

1. Each configured check runs locally in the task worktree with the configured command and timeout.
2. Evidence records check name, command, exit code, pass/fail status, duration, timestamp, executed commit SHA, bound subject tree or release candidate tree SHA, base commit SHA, a bounded output summary or artifact reference, and a plugin-evidence-key signature.
3. `.loom/config.json` declares which checks are required for each PR type; the full configured suite runs before opening a task pull request, all applicable checks for the PR type run before merge, and a fresh full configured release verification runs on the release candidate tree before acceptance.
4. Current-tree evidence is invalidated when the bound subject tree changes; evidence-only changes under `.loom/evidence/**` do not invalidate it. Historical merged-task evidence remains valid for its merged PR, and TDD red attestations remain valid as historical records validated by ancestry/ordering.
5. A check failure blocks the dependent workflow transition and identifies the failing check and relevant output.
6. After a review-fix commit changes the subject tree, applicable verification checks and independent review must both be refreshed before merge.
7. CI may optionally run the same checks, but local verification remains sufficient to complete a task without CI.

### FR-13: GitHub gateway

GitHub interactions must be isolated behind a gateway with explicit authentication fallback.

Acceptance criteria:

1. The plugin performs GitHub operations through an internal gateway interface that can be replaced by a fake in tests.
2. Authentication uses deterministic precedence: a valid `GITHUB_TOKEN`; otherwise an active OpenCode GitHub integration credential; otherwise an authenticated `gh` CLI. Before selecting a source the gateway validates the authenticated identity and required permissions; a source is used only when present and valid; an explicitly configured but invalid/expired credential fails closed with an auth error instead of silently falling back, including an active but invalid OpenCode GitHub integration credential.
3. The gateway supports reading/validating the authenticated identity and required permissions, reading repository and branch state, creating and reading pull requests, reading pull request merge state and merged commit SHA, reading pull request reviews and comments, posting review results, reading commit statuses and check runs, reading required checks and branch rules, checking mergeability, merging pull requests, and creating and reading tags.
4. Gateway errors preserve the actionable GitHub error message and never expose secret tokens in logs or artifacts.
5. GitHub operations used by resume are idempotent or safely reconcile existing state by reading existing reviews, comments, checks, merge state/merged commits, and tags before writing; fake-gateway tests cover reconciliation, credential validation for each auth source, merged-state reads, and duplicate prevention.

## Nonfunctional Requirements

### NFR-1: OpenCode V2 compatibility

- The plugin uses documented public OpenCode V2 plugin interfaces (`@opencode/plugin`) and does not depend on OpenCode private internals or V1 APIs.
- The package declares its compatible OpenCode/plugin API version and is tested against the installed OpenCode V2 version.
- Core workflow logic is separated from the OpenCode adapter so future hosts can be added.

### NFR-2: Modularity and maintainability

- Modules follow clear boundaries, low coupling, high cohesion, and deep interfaces that hide substantial behavior rather than pass-through wrappers; the architecture skill checklist and independent review are used to guide and evaluate these qualities.
- The implementation avoids speculative abstractions and overengineering beyond the `v0.1.0` requirements.
- Code and comments are in English, and comments are added only where they add value.
- Each piece of information has one source of truth; documentation does not duplicate facts already expressed by code or another artifact.

### NFR-3: Reliability and idempotency

- Workflow transitions validate preconditions before mutating Git, GitHub, or `.loom/` state.
- External mutations are idempotent or reconcilable after partial failure.
- File writes to workflow artifacts are atomic enough to avoid corrupting evidence after interruption.
- Errors are surfaced with enough context to decide the next action.

### NFR-4: Security and safety

- Secrets, authentication tokens, the developer private key, and the plugin evidence key are never written to `.loom/`, logs, pull request bodies, or review artifacts.
- Developer approval and acceptance records are signed with the developer key and verified before use; unsigned, tampered, or agent-created records are rejected. Review and verification records are signed with the plugin evidence key and review verdicts are cross-checked against GitHub authoritative records.
- Commands are executed without shell injection from task titles, branch names, or untrusted model output.
- Paths are constrained to the project, worktrees, and `.loom/` as intended; path traversal is rejected.
- The plugin never bypasses GitHub protections or performs destructive Git operations without explicit recovery rules.

### NFR-5: Testability and coverage

- Business logic is covered by unit and end-to-end tests without requiring real GitHub access; fakes implement the GitHub and agent/session boundaries.
- End-to-end tests use real temporary Git repositories and worktrees for Git behavior.
- A meaningful coverage target is enforced locally: at least 90% line coverage and 90% branch coverage for core workflow modules. All business rules, gate conditions, state transitions, and error paths must be covered by behavior-focused tests; any uncovered lines or branches must be limited to defensive, unreachable, or platform-specific code and justified in review. Redundant tests are not added just to reach 100%.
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

- The plugin runs where OpenCode V2 runs on macOS and Linux; platform-specific behavior in Git and shell handling is isolated and covered by tests or explicitly documented constraints.
- Repository workflows use Git and GitHub concepts only; project verification commands come from project configuration.

### NFR-10: Extensibility

- The workflow state machine and gates do not import OpenCode or GitHub implementations directly.
- Role definitions and verification check declarations are data-driven enough to support future hosts and additional checks.

## Release v0.1.0 Acceptance Criteria

The release is acceptable when all of the following are demonstrated with recorded evidence:

1. A complete workflow from requirements draft to release tag runs end to end in automated tests using real temporary Git repositories, a fake GitHub gateway, and deterministic AI-session fixtures, including next-feature, major, and hotfix release scenarios, version validation against the latest release tag, initial `v0.1.0` bootstrap validation, and a hotfix/major-to-next-release sync PR handoff.
2. Negative gate tests prove that architecture cannot start before requirements approval, implementation cannot start before architecture approval, a second task cannot start before the previous task merges across release branches, a failing verification blocks PR creation, a stale review blocks merge, a stale acceptance blocks release, and release cannot start before acceptance.
3. Evidence binding tests prove that evidence-only commits do not invalidate their own review, verification, approval, or acceptance, while changes outside evidence paths invalidate review/verification, artifact edits invalidate approval, base-advance rebases and non-artifact changes do not invalidate approval, and non-release-notes release branch changes invalidate acceptance. Multi-task release tests prove earlier task evidence remains valid for its merged PR while a fresh candidate-tree verification is required before release; unverifiable squash/rebase task merges block release readiness.
4. Evidence tamper tests prove that editing an evidence-only review verdict or verification result without the plugin key is rejected, local review verdicts are cross-checked against authoritative GitHub review records, plugin evidence key survives reload/restart/cache deletion and fails closed when missing or invalid, and unsigned or tampered records cannot satisfy gates.
5. Developer authorization tests prove approval/acceptance attempts from agent or orchestrated sessions are rejected, unsigned or tampered records are rejected, missing/invalid keys block with an actionable error, key material never appears in logs or agent-accessible surfaces, and self-approval cannot satisfy a gate.
6. TDD tests prove both end-to-end and unit red/green evidence are required for behavioral tasks, red attestations remain valid through implementation commits via ancestry/ordering, a base-advance merge update preserves red attestations while green evidence and review refresh, and passing-only or out-of-order evidence cannot satisfy the TDD gate.
7. Resume tests prove that deleting plugin cache and restarting reconstructs state from Git/GitHub, stale evidence is rejected, and completed PR/review/merge/tag actions are not duplicated.
8. Independent review tests prove the reviewer receives a fresh session with no author history and only the minimal required context, has no push/approval/merge capability, and blocking findings prevent merge until fixed and re-reviewed; an analysis-only change/bug PR requires independent review.
9. GitHub gateway tests prove deterministic authentication precedence with identity/permission validation for each source, invalid-credential failure including active-but-invalid integration fail-closed behavior, secret redaction, mergeability/rule enforcement, review/comment/check/merge-state reconciliation including merged commit SHA, and duplicate prevention.
10. The plugin loads in OpenCode V2, registers its commands, tools, agents, and skills, and unloads cleanly in a smoke test.
11. Local verification covers formatting, linting, type checking, unit tests, end-to-end tests, coverage target (at least 90% line and 90% branch coverage for core workflow modules, with every business rule/gate/error path covered and any uncovered code justified), and a plugin smoke test.
12. Project documentation lets an agent with fresh context find the workflow, architecture, configuration, and development instructions without relying on prior conversation history.

## Open Decisions

None for `v0.1.0`. Implementation choices such as exact module layout, storage schema details, and test tooling are delegated to architecture and detailed design within these requirements.
