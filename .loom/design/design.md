# LoomCode Detailed Design

- Document ID: `design`
- Revision: `1`
- Status: `draft`
- Target release: `v0.1.0`
- Requirements: `.loom/requirements/requirements.md` revision 5
- Architecture: `.loom/architecture/architecture.md` revision 7

This document translates the approved architecture into concrete module interfaces, schemas, and implementation rules for `v0.1.0`. It does not duplicate the requirements or architecture rationale.

## 1. Package and Repository Layout

- Runtime: Node.js ESM (`"type": "module"`), TypeScript source executed directly by Node 26 type stripping; `tsc --noEmit` for type checking.
- Package entrypoint: `src/index.ts` default-exports `Plugin.define({ id: "loomcode", setup })`.
- Dependencies: `@opencode/plugin` peer/dev (`>=2.6.4 <3`, dev `2.6.4`), `effect` peer/dev (`4.1.0` matching `@opencode/plugin`), `fs-ext` for advisory `flock` guard, `typescript`, `prettier`, `eslint` dev tooling. No runtime test framework; Node `node:test` is used.
- Source layout:

```text
src/
  index.ts
  core/
    errors.ts          # typed domain errors with code, context, nextAction
    config.ts          # ProjectConfig schema + validation
    artifacts.ts       # artifact paths, revisions, content hash, path policy
    binding.ts         # subject/candidate tree rules, evidence currency
    versions.ts        # semver, bootstrap, branch names, release types
    merge-matrix.ts    # PR types -> required gates
    gates.ts           # pure gate evaluators
    tdd.ts             # TDD state machine + red/green validation
    changes.ts         # change/bug classification + routing
    evidence.ts        # evidence schemas, canonical JSON, domain payloads
    status.ts          # status categories and next-action calculation
  ports/
    git.ts
    github.ts
    agent.ts
    process.ts
    workspace.ts
    keys.ts
    lock.ts
    logger.ts
    clock.ts
  adapters/
    git-cli.ts
    github-rest.ts
    github-gh.ts
    github-auth.ts
    opencode-agent.ts
    sandbox-process.ts
    fs-workspace.ts
    protected-keys.ts
    file-lock.ts
    console-logger.ts
    system-clock.ts
  app/
    loom.ts
    developer-decision.ts
    workflow-tool-service.ts
    review-submission.ts
    role-orchestrator.ts
    workspace-manager.ts
    task-manager.ts
    release-manager.ts
    verifier.ts
    reconciler.ts
    change-router.ts
    changelog.ts
  opencode/
    plugin.ts
    commands.ts
    tools.ts
    agents.ts
    skills.ts
    hooks.ts
    runtime.ts
skills/
  loom-grill-requirements/SKILL.md
  loom-architecture-principles/SKILL.md
  loom-tdd/SKILL.md
  loom-review-checklist/SKILL.md
scripts/changelog.mjs
test/unit/...
test/e2e/...
test/smoke/...
test/helpers/...
```

- Worktree root default: `~/.local/share/opencode/loomcode/worktrees/<project-id>/<task-id>`; lock dir default `~/.local/share/opencode/loomcode/locks/<project-id>.lock`; local trust config default `~/.config/opencode/loomcode/trust.json`. All configurable via local trust config/plugin options, never `.loom/config.json`.

## 2. Config Schema (`.loom/config.json`)

Validated by `parseProjectConfig(raw)` returning `ProjectConfig` or `ConfigError` with path-specific messages. Unknown fields are rejected, especially `trust`, `keys`, `publicKeys`, `fingerprints`, `keyPaths`, `worktreeRoot`, `signaturePolicy`.

```ts
type PrType = "approval" | "planning" | "task" | "release-prep" | "release" | "sync";

interface RedFailureParser {
  kind: "tap" | "json" | "pattern";
  pattern?: string;       // required for "pattern", bounded length <= 500, compiled safely
}

interface CheckConfig {
  name: string;           // unique, [a-z0-9-]+
  argv: string[];         // non-empty, no shell string mode
  requiredFor: PrType[];
  timeoutMs: number;      // 1_000..1_800_000
  redFailure?: RedFailureParser; // required only for TDD test checks
}

interface ProjectConfig {
  repository: string;     // owner/name
  baseBranch: string;     // default "main"
  releaseBranchPattern: "release/vX.Y.Z";
  taskBranchPattern: "task/<id>-<slug>";
  developerLabel: string; // display-only, never authoritative identity
  coverage: { lines: number; branches: number }; // both >= 90
  checks: CheckConfig[];
}
```

Required check names in `.loom/config.json`: `format`, `lint`, `typecheck`, `unit`, `e2e`, `smoke`, `changelog`; `unit` and `e2e` declare `redFailure` and are required for `task`; `smoke`/`changelog` as applicable.

## 3. Artifacts and Paths

Artifact root `.loom/`. Path policy:

- Workflow content: `.loom/config.json`, `.loom/requirements/requirements.md`, `.loom/architecture/architecture.md`, `.loom/design/design.md`, `.loom/releases/<version>/{plan,backlog,release-notes}.md`, `.loom/tasks/<task-id>/{task,implementation-notes}.md`, `.loom/changes/<id>.md`.
- Evidence: `.loom/evidence/{approvals,reviews,verification,tdd,acceptance,versions,tags,sessions}/...json`.
- Task IDs/slugs: `[a-z0-9][a-z0-9-]{0,63}`. Version: `vMAJOR.MINOR.PATCH`.
- All path checks resolve real paths and reject `..`, absolute escapes, symlink escapes, and writes outside the assigned worktree/artifact policy.
- `contentSha256(content)` is SHA-256 hex of UTF-8 bytes. `isEvidencePath(path)` checks `.loom/evidence/` prefix; `isReleaseNotesPath(path, version)` checks `.loom/releases/<version>/release-notes.md`.

## 4. Evidence and Signing

Evidence records are JSON with canonical serialization (recursively sorted object keys, no whitespace) and fields:

```ts
interface SignedEnvelope<T> {
  version: 1;
  domain: string;          // e.g. "loomcode/plugin-review/v1"
  signer: { kind: "developer" | "plugin"; fingerprint: string };
  payload: T;
  signature: string;       // base64 Ed25519 over `${domain}\n${canonicalJson(payload)}`
}
```

Domains: `loomcode/developer-approval/v1`, `loomcode/developer-acceptance/v1`, `loomcode/plugin-review/v1`, `loomcode/plugin-verification/v1`, `loomcode/plugin-tdd-red/v1`, `loomcode/plugin-tdd-gate/v1`, `loomcode/plugin-version-validation/v1`, `loomcode/plugin-tag/v1`.

Key provider contract:

```ts
interface KeyProvider {
  verifyDeveloper(domain: string, payload: unknown, signature: string, fingerprint: string): boolean;
  signDeveloper(domain: string, payload: unknown, proof: DeveloperAuthorizationProof): Promise<SignedEnvelope<unknown>>;
  signPlugin(domain: string, payload: unknown): Promise<SignedEnvelope<unknown>>;
  verifyPlugin(domain: string, payload: unknown, signature: string, fingerprint: string): boolean;
  authoritativeDeveloperIdentity(): { id: string; keyFingerprint: string };
}
```

`ProtectedKeyProvider` loads local trust config (`trust.json`) with `{ developerIdentity: { id, keyFingerprint }, publicKeys: { [fingerprint]: base64 }, pluginKeyFingerprint, worktreeRoot, activeKeyId, revokedFingerprints }`; private keys are loaded from OS keychain/credential store via an adapter into memory or supplied by an in-process broker; missing/invalid/mismatch/revoked keys throw `KeyError` with `nextAction`. Tests use `InMemoryKeyProvider` with generated Ed25519 key pairs.

Evidence payload shapes:

- Approval: `{ artifact, documentId, revision, contentSha256, approver, approvedAt, prNumber }`.
- Acceptance: `{ version, candidateTreeSha, releaseBranchHead, approver, acceptedAt, scenarios: [{ id, result }], prNumber }`.
- Review: `{ prNumber, round, baseCommitSha, headCommitSha, subjectTreeSha, verdict: "approved" | "changes_requested", findings: [{ severity: "blocking" | "non-blocking", file?, line?, issue, requiredFix? }], reviewerSessionId, githubMarker, bodyDigest }`.
- Verification: `{ checkName, command, exitCode, passed, startedAt, finishedAt, commitSha, subjectTreeSha, baseCommitSha, outputSummary, runId }`.
- TDD red: `{ taskId, kind: "e2e" | "unit", testCommitSha, subjectTreeSha, testPaths, command, exitCode, failureParser, failingTestCount, outputSummary, runId }`.
- TDD gate: `{ taskId, finalSubjectTreeSha, redAttestations: [{ id, domain, signature, payloadSha256 }], greenEvidenceIds: [...], docsOnlyRationale? }`.
- Version validation: `{ version, releaseType, planRevision, planContentSha256, previousTag, rule, valid }`.
- Tag: `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt }`.

## 5. Binding and Gate Rules

Core functions:

- `computeSubjectTreeSha(git, commit)`: Git tree hash excluding `.loom/evidence/**`.
- `computeCandidateTreeSha(git, commit, version)`: subject tree additionally excluding `.loom/releases/<version>/release-notes.md`.
- `isReviewCurrent(review, prState)`: review.verdict approved, review.subjectTreeSha === current subject tree, review.baseCommitSha === current base head, GitHub authoritative record matches marker + commit + body digest.
- `isVerificationCurrent(evidence, subjectTreeSha)`: all required checks for PR type passed and bound to current subject tree; evidence-only changes keep it current.
- `isApprovalCurrent(approval, artifactContent)`: signature valid, artifact/revision/contentSha256 match, not revoked, approver identity matches local trust config.
- `isAcceptanceCurrent(acceptance, candidateTreeSha, version)`: signature valid, version/tree match, approver identity valid.
- Historical merged-task evidence remains valid for its merged PR; TDD red attestations remain valid via ancestry.
- `evaluateMergeEligibility(state, prType)` implements the requirements merge matrix; developer-gated PRs require approval, review-required PRs require current approved review, verification-required PRs require current checks, base head must match, GitHub mergeable must be true.

## 6. TDD State Machine

States: `tests_required -> red_recorded -> implementation -> green_recorded -> verified -> pr_open`.

- Author writes e2e and unit tests; plugin commits test files on task branch (`testCommitSha`).
- `loom_tdd_phase("red")`: requires active author session/worktree, clean tree at testCommitSha, test paths changed vs pre-test commit; runs configured e2e and unit commands in sandbox; each check's `redFailure` parser must report `failingTestCount > 0` and exit code != 0; rejects infra/config/command-not-found/syntax/compile error patterns; records signed red attestations for both kinds; state -> `red_recorded`.
- Author implements; plugin commits implementation changes (`implementation` commits descend from testCommitSha).
- `loom_tdd_phase("green")`: runs e2e and unit commands; both exit 0; records current green evidence bound to subject tree; state -> `green_recorded`.
- Full verification (`loom_verify`): required checks for `task` pass; plugin writes signed final TDD gate record referencing preserved red attestations + green evidence; state -> `verified`.
- `openTaskPullRequest`: requires `verified` or docs-only rationale; state -> `pr_open`.
- Docs-only tasks: task artifact declares `docsOnly: true` + rationale; reviewer validates; gate allows without TDD evidence.
- Base advance: merge base branch into task branch via GitPort (never rebase), preserving ancestry; subject tree changes, so green evidence and review must refresh while red attestations stay valid.

## 7. Lock and Fencing

`FileLockManager` implements `LockPort`:

- Guard: `fs-ext` `flock` on persistent `<locks>/<project-id>.guard` file (`LOCK_EX`); OS releases on crash. All acquire/renew/release/takeover/fencing updates run while holding guard.
- Lock file `<locks>/<project-id>.lock` JSON: `{ runId, taskId, owner: { pid, host }, heartbeatAt, fencingToken }`.
- Counter file `<locks>/<project-id>.fencing` stores last token, written atomically (temp file + fsync + rename) under guard.
- `acquire(owner, taskId)`: under guard, derive durable active task state from Git/evidence/PRs; if active lock not stale -> `LockHeldError`; if stale (heartbeat older than lease, owner inactive) -> increment token, write new lock; else increment token, write new lock.
- `renew(token)`, `release(token)` under guard verify token; release removes lock only if token matches.
- `assertFencing(token)` under guard; callers hold guard for local state mutations and short external mutations or revalidate/reconcile after longer operations, discarding results on mismatch.
- Tests: concurrent acquire single winner, crash while guard held releases guard, stale takeover single winner, renewal/release racing takeover, stale owner delayed mutation rejected.

## 8. Git and GitHub Adapters

`GitPort` methods (all use `execFile("git", args)` with cwd/args arrays, no shell):

- `run(args, { cwd })`, `init`, `add`, `commit`, `revParse`, `branch`, `checkout`, `merge`, `mergeBase`, `isAncestor`, `log`, `diff`, `status`, `worktreeAdd/Remove/List`, `tagCreate/Read/List`, `fetch(refspecs)`, `push(ref, { force: false })`, `lsRemote(pattern)`.
- `subjectTreeSha(commit, { excludeEvidence: true, excludePaths? })` via temporary `GIT_INDEX_FILE` index: `git ls-tree -r -z` filtered, `git update-index --index-info`, `git write-tree`.
- `candidateTreeSha(commit, version)` excludes evidence and release notes path.

`GitHubGateway` methods: `validateAuth()` returning identity+permissions; `getRepo()`, `getBranch(name)`, `getPullRequest(number)`, `createPullRequest(input)`, `listPullRequests(filters)`, `getPullRequestReviews(number)`, `getPullRequestComments(number)`, `postReview(number, input)` with deterministic marker, `getCommitStatuses(sha)`, `getCheckRuns(sha)`, `getRequiredChecks(branch)`, `getBranchRules(branch)`, `getMergeability(number)`, `getMergeState(number)` returning merged/mergedCommitSha, `mergePullRequest(number, method)`, `createTag/readTag/listTags`. Errors normalized to `GitHubError` with status, code, message redacted.

Auth resolver precedence: valid `GITHUB_TOKEN` -> active OpenCode GitHub integration credential (non-external; `Credential.External` routes to CLI or fails closed) -> authenticated `gh` CLI. Invalid configured credential fails closed; identity/permissions validated before use.

`FakeGitHubGateway` in tests implements full contract in memory with call log and configurable failures/races.

## 9. Sandboxed Process Runner

`ProcessRunner.run({ argv, cwd, timeoutMs, envAllowlist, signal })`:

- Base allowlist: `PATH`, `HOME` (sandbox-safe temp home), `TMPDIR`, `LANG`, `LC_ALL`, `CI`, `NO_COLOR`, plus check-specific non-secret vars from config? Config cannot define secrets; only `PATH`-like allowlist.
- macOS: `sandbox-exec -p <profile>` with `(version 1)`, `(allow default)`, `(deny file-read* file-write* (subpath ...))` for trust/key/config dirs, `(deny mach-lookup ...)` credential services, `(deny process-exec (literal "/usr/bin/security") ...)`, `(deny network*)`.
- Linux: `bwrap --ro-bind / / --bind <cwd> <cwd> --tmpfs /home ...` plus unshare net and deny secret paths/credential sockets/tools; if `bwrap` missing or sandbox init fails -> `SandboxUnavailableError` fail closed.
- Timeout kills process group; output capped (e.g., 64KB summary); redacts configured secret patterns; returns exit code, signal, output.

## 10. Application Services

- `Loom` facade composes ports/core and exposes methods listed in architecture; each method checks preconditions via gates and calls services.
- `WorkspaceManager`: create/remove isolated worktrees under local worktree root; document roles get `task/<id>-<slug>` branch from target release branch; author gets task branch; reviewer gets detached read-only checkout at reviewed head; plugin owns commits/pushes (staged via GitPort); canonical checkout untouched.
- `RoleOrchestrator`: creates session via `AgentRuntime.runRole({ role, directory, prompt, permissions, title })`, records session ID in `.loom/evidence/sessions/`, waits with timeout, interrupts on cleanup; reviewer session permissions deny shell/edit and only allows `loom_submit_review`.
- `WorkflowToolService`: methods `status`, `readArtifact`, `writeArtifact`, `advance`, `tddPhase`, `verify`, `submitReview`; validates caller session/role against active runs and role-to-path policy.
- `ReviewSubmissionService`: resolves reviewer session -> ReviewRun, validates findings/verdict, signs review evidence, posts deterministic GitHub marker/comment, updates state, resolves orchestrator, rejects duplicates.
- `DeveloperDecisionService`: validates `DeveloperAuthorizationProof`, resolves authoritative identity from trust config, signs approval/acceptance, writes evidence; not exposed on tool service.
- `TaskManager`, `ReleaseManager`, `Verifier`, `Reconciler`, `ChangeRouter`, `ChangelogGenerator` implement flows from architecture. `ChangelogGenerator` deterministically renders `CHANGELOG.md` from `.loom/releases/*/release-notes.md` sorted by semver; `scripts/changelog.mjs --write|--check` uses the same generator.

## 11. OpenCode Adapter

- Plugin id `loomcode`; setup creates adapters/services, registers transforms synchronously (replay-safe), hooks (`tool.execute.before`, `shell.create.before`), event subscription for session idle if needed, and returns cleanup disposing registrations/subscriptions/timers.
- Commands: `/loom-init`, `/loom-requirements`, `/loom-architecture`, `/loom-plan`, `/loom-task`, `/loom-review`, `/loom-release`, `/loom-sync`, `/loom-change`, `/loom-bug`, `/loom-status`, `/loom-resume`, `/loom-approve`, `/loom-accept`. Command handlers obtain developer proof via `ctx.permission.assert` or `ctx.session.form` confirmation for approve/accept and reject tracked orchestrated sessions.
- Tools under namespace `loom`: `loom_status`, `loom_read_artifact`, `loom_write_artifact`, `loom_advance`, `loom_tdd_phase`, `loom_verify`, `loom_submit_review` with JSON schemas and structured results.
- Agents: `loom-requirements`, `loom-architecture`, `loom-planner`, `loom-change-analyst`, `loom-author`, `loom-reviewer` (descriptions/system prompts, mode subagent, reviewer read-only instructions).
- Skills: four skills loaded from `skills/*/SKILL.md` and registered via `ctx.skill.transform`.
- Session creation uses `ctx.session.create({ title, agent, location: { directory }, permissions, metadata })`; wait via `ctx.session.wait` with timeout/abort and `ctx.session.interrupt` cleanup; context read via `ctx.session.context`.
- Storage cache keys: `sessions/<runId>`, `cache/state`; locks in local files. Integration adapter resolves `ctx.integration.connection.active/resolve("github")`.

## 12. Test Fixtures and Verification Commands

- `test/helpers/temp-repo.ts`: creates temporary git repo with initial commit, remote bare repo, branches.
- `test/helpers/fake-github.ts`: in-memory GitHubGateway with deterministic IDs, marker matching, failure injection.
- `test/helpers/fake-agent.ts`: deterministic AgentRuntime returning scripted role outputs and capturing prompts/locations/permissions.
- `test/helpers/keys.ts`: generated Ed25519 key pairs and local trust config writer.
- `test/helpers/fake-sandbox.ts` and real sandbox integration test (macOS `sandbox-exec`; Linux test runs when `bwrap` exists).
- `.loom/config.json` checks: `format` (prettier), `lint` (eslint), `typecheck` (tsc), `unit` (node --test test/unit), `e2e` (node --test test/e2e), `smoke` (node --test test/smoke + opencode --standalone isolated smoke), `changelog` (node scripts/changelog.mjs --check), coverage check integrated into unit/e2e run using Node coverage thresholds 90 line/90 branch for core modules.

## 13. Task Mapping

The backlog `.loom/releases/v0.1.0/backlog.md` maps user stories US-01..US-09 to tasks `task-001`..`task-009`; each task is implemented in order, with its own worktree/branch, TDD evidence, full verification, PR, and independent review.
