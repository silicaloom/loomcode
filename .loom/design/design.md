# LoomCode Detailed Design

- Document ID: `design`
- Revision: `3`
- Status: `draft`
- Target release: `v0.1.0`
- Requirements: `.loom/requirements/requirements.md` revision 5
- Architecture: `.loom/architecture/architecture.md` revision 7

This document translates the approved architecture into concrete module interfaces, schemas, and implementation rules for `v0.1.0`.

## 1. Package and Repository Layout

- Runtime: Node.js ESM (`"type": "module"`), TypeScript source executed directly by Node 26 type stripping; `tsc --noEmit` for type checking.
- Package entrypoint: `src/index.ts` default-exports `Plugin.define({ id: "loomcode", setup })`.
- Dependencies: `@opencode/plugin` peer/dev (`>=2.6.4 <3`, dev `2.6.4`), `effect` peer/dev (`4.1.0`), `fs-ext` for advisory `flock` guard, `typescript`, `prettier`, `eslint` dev tooling. Tests use Node `node:test`.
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
    merge-matrix.ts    # PR type sets -> required gates/checks
    gates.ts           # pure gate evaluators
    tdd.ts             # TDD state machine + red/green/test-path validation
    changes.ts         # change/bug classification + routing
    evidence.ts        # evidence schemas, canonical JSON, domain payloads
    changelog.ts       # deterministic CHANGELOG renderer
    logging.ts         # structured redacted transition/status models
    status.ts          # status categories and next-action calculation
  ports/
    git.ts
    github.ts
    github-auth.ts
    agent.ts
    process.ts
    workspace.ts
    keys.ts
    credential-store.ts
    lock.ts
    logger.ts
    clock.ts
  adapters/
    git-cli.ts
    github-rest.ts
    github-gh.ts
    github-auth-resolver.ts
    opencode-agent.ts
    sandbox-process.ts
    fs-workspace.ts
    protected-keys.ts
    credential-store.ts
    file-lock.ts
    opencode-storage-cache.ts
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

- Defaults from local trust config/options only: worktree root `~/.local/share/opencode/loomcode/worktrees/<project-id>/<task-id>`; lock dir `~/.local/share/opencode/loomcode/locks/<project-id>.lock`; local trust config `~/.config/opencode/loomcode/trust.json`; credential-store service names `loomcode:<project-id>:developer` and `loomcode:<project-id>:plugin`.
- `GuardPort`/`FileLockManager` naming: port is `LockPort`; implementation `FileLockManager` uses `GuardPort` (fs-ext `flock`).

## 2. Config Schema (`.loom/config.json`)

`parseProjectConfig(raw)` returns `ProjectConfig` or `ConfigError` with path-specific messages. Unknown fields are rejected, especially `trust`, `keys`, `publicKeys`, `fingerprints`, `keyPaths`, `worktreeRoot`, `signaturePolicy`, `env`, `sandbox`.

```ts
type PrType = "approval" | "planning" | "analysis" | "task" | "release-prep" | "release" | "sync";
// A PR may carry multiple types; mergeMatrix unions requirements across all types.
type PrTypeSet = PrType[];

interface RedFailureParser {
  kind: "tap" | "json" | "pattern";
  pattern?: string;       // required for "pattern"; max length 500; compiled with safe linear handling, output scan capped
}

interface CheckConfig {
  name: string;           // unique, [a-z0-9-]+
  argv: string[];         // non-empty argv array, no shell-string mode
  requiredFor: PrType[];
  timeoutMs: number;      // 1_000..1_800_000
  redFailure?: RedFailureParser; // required only for TDD test checks unit/e2e
}

interface ProjectConfig {
  repository: string;     // owner/name
  baseBranch: string;     // default "main", non-empty valid ref
  releaseBranchPattern: "release/vX.Y.Z";
  taskBranchPattern: "task/<id>-<slug>";
  developerLabel: string; // display-only, never authoritative identity
  coverage: { lines: number; branches: number }; // both >= 90
  testPaths: {
    unit: string[];       // glob-like prefixes, e.g. ["test/unit/"]
    e2e: string[];        // e.g. ["test/e2e/"]
    shared: string[];     // shared test helpers allowed in test commits, e.g. ["test/helpers/"]
  };
  checks: CheckConfig[];
}
```

Defaults: branch patterns are fixed constants validated literally; `baseBranch` defaults `main`; initialization writes defaults and rejects any attempt to override trust/sandbox/env/worktree settings. Required check names and `requiredFor` matrix:

| Check | Required for PR types |
| --- | --- |
| `format` | `approval`, `planning`, `analysis`, `task`, `release-prep`, `release`, `sync` |
| `lint` | `task`, `release-prep`, `release`, `sync` |
| `typecheck` | `task`, `release`, `sync` |
| `unit` (TDD test check with `redFailure`) | `task`, `release`, `sync` |
| `e2e` (TDD test check with `redFailure`) | `task`, `release`, `sync` |
| `coverage` (90% line/90% branch enforcement) | `task`, `release`, `sync` |
| `smoke` | `task`, `release`, `sync` |
| `changelog` | `release-prep`, `release` |

`coverage` is a separate named check from TDD red/green test execution; red/green phases run only `unit`/`e2e`, while full verification runs `coverage` (and `smoke`, etc.). `unit`/`e2e` `redFailure` parsers are validated by config schema; missing/invalid parser blocks TDD red.

## 3. Artifacts and Paths

Artifact root `.loom/`. Path policy:

- Workflow content: `.loom/config.json`, `.loom/requirements/requirements.md`, `.loom/architecture/architecture.md`, `.loom/design/design.md`, `.loom/releases/<version>/{plan,backlog,release-notes}.md`, `.loom/tasks/<task-id>/{task,implementation-notes}.md`, `.loom/changes/<id>.md`.
- Evidence: `.loom/evidence/{approvals,reviews,verification,tdd,acceptance,versions,tags,sessions}/...json`.
- Task IDs/slugs: `[a-z0-9][a-z0-9-]{0,63}`. Version: `vMAJOR.MINOR.PATCH`.
- All path checks resolve real paths and reject `..`, absolute escapes, symlink escapes, and writes outside assigned worktree/artifact policy.
- `contentSha256(content)` is SHA-256 hex of UTF-8 bytes. `isEvidencePath(path)` checks `.loom/evidence/` prefix; `isReleaseNotesPath(path, version)` checks `.loom/releases/<version>/release-notes.md`.
- `docs/idea.md` is the vision source; `.loom/` is workflow/AI source of truth; `docs/` links to it.

## 4. Evidence and Signing

Evidence records are JSON with canonical serialization (recursively sorted object keys, no whitespace) and fields:

```ts
interface SignedEnvelope<T> {
  version: 1;
  domain: string;
  signer: { kind: "developer" | "plugin"; fingerprint: string };
  payload: T;
  signature: string;      // base64 Ed25519 over `${domain}\n${canonicalJson({ signer: envelope.signer, payload: envelope.payload })}`
}
```

Signer fingerprint/kind are included in the signed preimage so `signer` metadata cannot be swapped. Domains are exactly the eight architecture-approved prefixes: `loomcode/developer-approval/v1`, `loomcode/developer-acceptance/v1`, `loomcode/plugin-review/v1`, `loomcode/plugin-verification/v1`, `loomcode/plugin-tdd-red/v1`, `loomcode/plugin-tdd-gate/v1`, `loomcode/plugin-version-validation/v1`, `loomcode/plugin-tag/v1`. No new domains are introduced: TDD green evidence and merged-tree verification evidence use `loomcode/plugin-verification/v1`; developer authorization proof signatures use the decision-purpose domain (`loomcode/developer-approval/v1` or `loomcode/developer-acceptance/v1`) with the plugin signer kind, and verification checks the signer kind/key and purpose.

### Trust config and key lifecycle

Local trust config (`~/.config/opencode/loomcode/trust.json`, or OS credential store) schema:

```ts
interface TrustConfig {
  version: 1;
  developerIdentity: { id: string; keyFingerprint: string }; // authoritative, bound to developer key
  keys: Record<string, {
    kind: "developer" | "plugin";
    algorithm: "ed25519";
    publicKeyPem: string;
    createdAt: string;
    rotatedFrom?: string;
    retiredAt?: string;
    revokedAt?: string;
  }>; // keyed by fingerprint
  activeKeys: { developer: string; plugin: string };
  interactiveDeveloperAgents: string[]; // explicit allowlist of trusted interactive OpenCode agents (e.g. ["build","plan"]); loom-* roles never included
  keyStorage: {
    developer: { provider: "keychain" | "credential-store" | "in-process-broker"; reference: string };
    plugin: { provider: "keychain" | "credential-store" | "in-process-broker"; reference: string };
  };
  worktreeRoot: string;
}
```

Provisioning/lifecycle:

- First initialization: plugin generates Ed25519 plugin evidence key pair through `CredentialStorePort.generateKeyPair` (OS keychain/credential store or in-process broker; never a repo/same-user-readable plaintext file), stores private key under credential reference, pins public key/fingerprint in `trust.json` under `activeKeys.plugin`/`keys`.
- Developer key provisioning: setup helper/command generates or imports Ed25519 developer key pair via `CredentialStorePort`, stores private key in keychain/credential store, pins public key/fingerprint + `developerIdentity.id` in `trust.json`. Repository `.loom/config.json` developer label is display-only.
- Rotation: generate new key pair, add new entry, update `activeKeys`, mark old key `retiredAt`; retired keys remain valid for verifying historical evidence. Revocation: set `revokedAt`; any evidence signed by a revoked key fails gates and requires re-approval/re-verification per policy.
- `ProtectedKeyProvider` loads trust config/public keys only from local trust config/OS credential store; private keys loaded only from credential store into plugin-process memory/broker and never exported. Missing/invalid/mismatched/revoked keys throw `KeyError` with actionable `nextAction`.
- Persistence tests: new `ProtectedKeyProvider` instance after plugin reload/process restart/cache deletion reads the same credential store/trust config and verifies previously signed evidence; missing/invalid/mismatched plugin key fails closed.
- Tests use `InMemoryKeyProvider`/`InMemoryCredentialStore` with generated Ed25519 key pairs.

### KeyProvider and developer authorization

```ts
interface DeveloperAuthorizationProof {
  proofId: string;
  purpose: "approval" | "acceptance";
  nonce: string;                 // single-use, >= 128-bit random
  issuedAt: string;              // ISO timestamp
  expiresAt: string;             // issuedAt + <= 5 minutes
  session: {
    sessionID: string;
    agent: string;               // must be in local trust interactiveDeveloperAgents allowlist and match session metadata
    origin: "interactive-tui" | "interactive-cli";
    metadataInteractive: true;   // adapter-verified OpenCode session metadata marking an interactive developer session
  };
  origin: "interactive-command";
  toolCallId?: never;            // must be absent (not a tool call)
  confirmation: {
    method: "permission-assert" | "form";
    confirmed: true;
    confirmedAt: string;
    nonce: string;               // must match proof.nonce
  };
  developerIdentity: { id: string; keyFingerprint: string }; // must equal trust config authoritative identity
  proofSignature: string;        // plugin-key signature, domain = purpose approval ? loomcode/developer-approval/v1 : loomcode/developer-acceptance/v1, over `${domain}\n${canonicalJson({ signer: { kind: "plugin", fingerprint }, proof: proofWithoutSignature })}`
}

interface KeyProvider {
  verifyDeveloper(domain: string, payload: unknown, signature: string, fingerprint: string): boolean;
  signDeveloper(domain: string, payload: unknown, proof: DeveloperAuthorizationProof): Promise<SignedEnvelope<unknown>>;
  signPlugin(domain: string, payload: unknown): Promise<SignedEnvelope<unknown>>;
  verifyPlugin(domain: string, payload: unknown, signature: string, fingerprint: string): boolean;
  authoritativeDeveloperIdentity(): { id: string; keyFingerprint: string };
  pluginKeyFingerprint(): string;
}
```

Proof validation rules (in `DeveloperDecisionService` and re-checked by `KeyProvider.signDeveloper` before signing):

1. `proofSignature` verifies with the active plugin key using the decision-purpose domain (`loomcode/developer-approval/v1` for `purpose: "approval"`, `loomcode/developer-acceptance/v1` for `purpose: "acceptance"`) and the proof preimage excluding `proofSignature`; `purpose` must match the called decision method; `origin === "interactive-command"`; `toolCallId` absent.
2. `session.sessionID` is not in the durable orchestration-session registry (`.loom/evidence/sessions/registry.json` plus cache), and `session.agent` must be in the explicit local trust allowlist `interactiveDeveloperAgents` with `session.origin` and `session.metadataInteractive === true` matching adapter-verified interactive session metadata; any agent not on the allowlist (including all `loom-*` roles and unknown agents) is rejected. Only the OpenCode adapter's verified interactive command handler creates proofs after `ctx.permission.assert` or form confirmation.
3. `nonce` is fresh, unexpired, and unused; used nonces are recorded atomically under guard in durable local file `~/.local/share/opencode/loomcode/nonces/<project-id>.json`; `proofId`, `nonce`, and `proofDigest` (SHA-256 of canonical proof fields) are bound into the signed approval/acceptance payload, and replay fails.
4. `developerIdentity` equals `KeyProvider.authoritativeDeveloperIdentity()` from local trust config, and approval/acceptance payloads bind `approver: { id, keyFingerprint }` equal to that authoritative identity; repository label is ignored.
5. Only `DeveloperDecisionService` calls `signDeveloper`; signing is unreachable from tools/agents/unverified callers. Self-approval (agent/orchestrated/tool session) fails before signing.

### Evidence payload shapes

- Approval: `{ artifact, documentId, revision, contentSha256, commitSha, baseCommitSha, prNumber, approver: { id, keyFingerprint }, proofId, proofNonce, proofDigest, approvedAt }`; currency uses artifact/document/revision/contentSha256 only; commit/base/pr/proof fields are context.
- Acceptance: `{ version, candidateTreeSha, releaseBranchHead, baseCommitSha, approver: { id, keyFingerprint }, proofId, proofNonce, proofDigest, acceptedAt, scenarios: [{ id, result }], prNumber }`.
- Review:
  ```ts
  interface ReviewFinding {
    severity: "blocking" | "non-blocking";
    file?: string;
    line?: number;
    issue: string;
    requiredFix?: string;
  }
  interface ReviewPayload {
    prNumber: number;
    round: number;
    baseCommitSha: string;
    headCommitSha: string;
    subjectTreeSha: string;
    verdict: "approved" | "changes_requested";
    findings: ReviewFinding[];
    reviewerSessionId: string;
    githubReviewId: string;
    githubCommentId: string;
    githubMarker: string;
    bodyDigest: string;
  }
  ```
  GitHub gateway returns review/comment IDs; currency reconciliation requires marker + `githubReviewId`/`githubCommentId` + commit SHA + body digest matching authoritative GitHub records. Missing/mismatched IDs are rejected.
- Verification: `{ checkName, command, exitCode, passed, startedAt, finishedAt, commitSha, baseCommitSha, treeKind: "subject" | "candidate", boundTreeSha, subjectTreeSha, candidateTreeSha?, outputSummary, runId }`.
- TDD red: `{ taskId, kind: "e2e" | "unit", testCommitSha, preImplementationSubjectTreeSha, subjectTreeSha, testPaths, command, exitCode, failureParser, failingTestCount, outputSummary, sessionId, runId }` under `loomcode/plugin-tdd-red/v1`.
- TDD green: `{ taskId, kind: "e2e" | "unit", commitSha, subjectTreeSha, command, exitCode, passed, outputSummary, sessionId, runId }` stored at `.loom/evidence/tdd/<task>-green-<kind>.json` under `loomcode/plugin-verification/v1` (signed by plugin key).
- TDD gate: `{ taskId, finalSubjectTreeSha, redAttestations: [{ id, domain, signerFingerprint, signature, payloadSha256 }], greenEvidence: [{ id, domain, signerFingerprint, signature, payloadSha256 }], docsOnlyRationale? }` under `loomcode/plugin-tdd-gate/v1`.
- Merged-tree verification: `{ prNumber, reviewedHeadCommit, reviewedSubjectTreeSha, mergeMethod, mergeCommitSha, mergedTreeSha, verified: boolean, checkedAt, runId }` stored at `.loom/evidence/verification/<subject>-merged-<run>.json` under `loomcode/plugin-verification/v1` (signed by plugin key).
- Version validation: `{ version, releaseType, planRevision, planContentSha256, previousTag, rule, valid }` under `loomcode/plugin-version-validation/v1`.
- Tag: annotation payload `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature }` under `loomcode/plugin-tag/v1`, where `signature` is the plugin-key Ed25519 signature over `${domain}\n${canonicalJson({ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint })}` (the signature field is excluded from the preimage, avoiding circularity). The annotated tag annotation is authoritative at release time; a local durable tag record is kept outside `ctx.storage`, and `.loom/evidence/tags/<version>.json` is written only through a follow-up PR (not required to complete tagging).

## 5. Binding and Gate Rules

Core functions:

- `computeSubjectTreeSha(git, commit)` excludes `.loom/evidence/**`.
- `computeCandidateTreeSha(git, commit, version)` excludes evidence and `.loom/releases/<version>/release-notes.md`.
- `isReviewCurrent(review, prState)`: approved verdict, subject tree/base head match, GitHub authoritative record matches marker + review/comment ID + commit SHA + body digest.
- `isVerificationCurrent(evidence, { treeKind, boundTreeSha, baseHeadSha, prTypes })`: all required checks for PR types passed, evidence `treeKind`/`boundTreeSha` match the subject tree (for subject gates) or candidate tree (for release gates), and evidence `baseCommitSha` equals current base branch head (a base advance invalidates verification even if the tree hash is unchanged, e.g., evidence-only base commits). Evidence-only PR commits do not change the bound tree and keep verification current. Release-notes-only commits keep candidate-tree verification current.
- `isApprovalCurrent(approval, artifactContent)`: developer signature valid over signer+payload, artifact/document/revision/contentSha256 match, key not revoked, `approver` equals authoritative identity and signed signer fingerprint matches, proof fields present/consistent. Base rebase/non-artifact changes do not invalidate; artifact content change does.
- `isAcceptanceCurrent(acceptance, candidateTreeSha, version)`: developer signature valid over signer+payload, version/tree match, `approver`/signer fingerprint equals authoritative identity, proof fields present/consistent; any non-release-notes release branch change invalidates.
- Historical merged-task evidence remains valid for its merged PR; TDD red attestations remain valid via ancestry.
- `evaluateMergeEligibility(state, prTypes: PrTypeSet)` unions requirements across all types:
  - `approval` only: approval required, no independent review, `format`.
  - `planning`: independent review + checks requiredFor planning.
  - `analysis`: independent review + checks requiredFor analysis (analysis-only always reviewed).
  - `task`: independent review + TDD gate + full task checks.
  - `release-prep`: independent review + checks requiredFor release-prep (`format`, `lint`, `changelog`), no developer approval/TDD.
  - `release`: developer acceptance + independent review + fresh candidate-tree full release verification + merged-task evidence.
  - `sync`: independent review + full task checks (task-like serialization), no TDD unless conflict resolution changes behavior (then TDD rules apply per task row).
  - Combined PRs require union of all applicable gates (e.g., `approval` + `analysis` requires approval AND independent review).
- Approval/acceptance records include commit/base SHA context, approver identity/key fingerprint, and proofId/nonce/proofDigest; approval currency remains artifact content; verification refresh is required on base advance for approval PRs too.

## 6. TDD State Machine

States: `tests_required -> red_recorded -> implementation -> green_recorded -> verified -> pr_open`.

- Author writes e2e and unit tests under configured `testPaths` (`testPaths.unit`, `testPaths.e2e`) and may update shared test helpers under `testPaths.shared`; plugin commits test files on task branch (`testCommitSha`).
- **Test commit rule**: diff between pre-test commit and `testCommitSha` must contain at least one path matching each required test path policy (e2e and unit) and must contain ONLY paths under the configured test path policies (unit, e2e, or shared helpers; plus optional task artifact notes if policy allows); any source/implementation file in the test commit is rejected as implementation-before-red. Tests verify shared helper paths are allowed while `src/` implementation paths are rejected.
- `loom_tdd_phase("red")`: active author session/worktree; requires clean tree at `testCommitSha` (no dirty/uncommitted changes); runs configured e2e and unit commands in sandbox; each check's `redFailure` parser must report `failingTestCount > 0` and exit code != 0; rejects infra/config/command-not-found/syntax/compile error patterns; records signed red attestations for both kinds (including `sessionId`/`runId`, test paths, pre-implementation subject tree = subject tree at testCommitSha); state -> `red_recorded`.
- Author implements; plugin commits implementation changes; commits descend from `testCommitSha`.
- `loom_tdd_phase("green")`: runs e2e and unit commands; both exit 0; records current green evidence (`loomcode/plugin-verification/v1`, path `.loom/evidence/tdd/<task>-green-<kind>.json`) for both kinds bound to current subject tree/commit; state -> `green_recorded`.
- `loom_verify`: runs full required checks for `task` including `coverage`; writes signed final TDD gate record; validation algorithm: verify each red/green signature + active/retired key fingerprint; verify red `testCommitSha` is ancestor of final head and `preImplementationSubjectTreeSha` equals subject tree at `testCommitSha`; verify test paths in test commit; verify green `subjectTreeSha`/`commitSha` match final head and exit 0; both kinds present; docs-only tasks declare `docsOnly: true` + rationale and reviewer validates; state -> `verified`.
- `openTaskPullRequest`: requires `verified` or docs-only rationale; state -> `pr_open`.
- Base advance: merge base branch into task branch via GitPort (never rebase), preserving ancestry; subject tree changes, so green evidence, full verification, and review refresh while red attestations stay valid.

## 7. Lock and Fencing

`FileLockManager` implements `LockPort` using `GuardPort` (fs-ext `flock` on persistent `<locks>/<project-id>.guard`; OS releases on crash):

- Lock file `<locks>/<project-id>.lock` JSON: `{ runId, taskId, owner: { pid, host }, heartbeatAt, fencingToken }`. All lock file and counter writes are atomic temp+fsync+rename under guard.
- Counter file `<locks>/<project-id>.fencing` stores last token, updated atomically under guard.
- `acquire(owner, taskId)`: under guard: (1) derive durable active task state from `.loom` evidence/branches/worktrees/open PRs; if active task not stale -> `LockHeldError`; (2) if no lock -> increment token, write new lock; (3) if lock exists and stale (heartbeat older than lease and verified owner inactive) -> re-read/validate staleness under guard, increment token, write new lock; (4) otherwise fail.
- `renew(token)`, `release(token)` under guard re-read lock, verify token matches, update/remove atomically. `assertFencing(token)` under guard; state-mutating/local actions run under guard; external actions validate under guard and revalidate/reconcile after longer calls, discarding results on mismatch.
- Tests: concurrent acquire single winner; crash while guard held releases guard; stale takeover re-read/validate single winner; renewal/release racing takeover; stale owner delayed mutation rejected; plugin reload and cache deletion during active task; concurrent starts.

## 8. Git and GitHub Adapters

`GitPort` methods (all `execFile("git", args)`, no shell): `run`, `init`, `add`, `commit`, `revParse`, `branch`, `checkout`, `merge`, `mergeBase`, `isAncestor`, `log`, `diff`, `status`, `worktreeAdd/Remove/List`, `tagCreate/Read/List`, `fetch(refspecs)`, `push(ref, { force: false })`, `lsRemote(pattern)`.

- `subjectTreeSha(commit, { excludeEvidence: true, excludePaths? })` via temporary `GIT_INDEX_FILE`: `git ls-tree -r -z` filtered, `git update-index --index-info`, `git write-tree`.
- `candidateTreeSha(commit, version)` excludes evidence and release notes path.

`GitHubGateway` methods: `validateAuth()` returning identity+permissions; `getRepo()`, `getBranch(name)`, `getPullRequest(number)`, `createPullRequest(input)`, `updatePullRequest(number, input)`, `listPullRequests(filters)`, `getPullRequestReviews(number)`, `getPullRequestComments(number)`, `postReview(number, input)` returning `{ reviewId, commentId, marker, bodyDigest }`, `getCommitStatuses(sha)`, `getCheckRuns(sha)`, `getRequiredChecks(branch)`, `getBranchRules(branch)`, `getMergeability(number)`, `getMergeState(number)` returning merged/mergedCommitSha, `mergePullRequest(number, method)`, `createTag/readTag/listTags`. Errors normalized to `GitHubError` with status/code/redacted message.

Auth resolver precedence: valid `GITHUB_TOKEN` -> active OpenCode GitHub integration credential (non-external; `Credential.External` routes to CLI or fails closed) -> authenticated `gh` CLI. Invalid configured credential fails closed; identity/permissions validated before use. `FakeGitHubGateway` in tests implements full contract including IDs, markers, failures/races.

Merged-tree verification algorithm: after GitHub confirms merge, sign and persist merged-tree verification evidence at `.loom/evidence/verification/<subject>-merged-<run>.json` under domain `loomcode/plugin-verification/v1` with payload `{ prNumber, reviewedHeadCommit, reviewedSubjectTreeSha, mergeMethod, mergeCommitSha, mergedTreeSha, verified: boolean, checkedAt, runId }`. For merge commits, verify `isAncestor(reviewedHeadCommit, mergeCommitSha)` and subject tree equality; for squash/rebase, compute subject tree of merge commit and require equality with reviewed subject tree (and record equivalence). Evidence signature validation follows the standard plugin envelope rules. If unverifiable, `verified: false` blocks release readiness/tagging with blocker.

## 9. Sandboxed Process Runner

Fixed environment allowlist (no config-defined env extension): `PATH`, `HOME` (sandbox-safe temp home), `TMPDIR`, `LANG`, `LC_ALL`, `CI`, `NO_COLOR`. No other variables; secrets never inherited.

- macOS: `sandbox-exec -p <profile>` with `(version 1)`, `(allow default)`, deny `file-read*`/`file-write*` for trust/key/credential/config paths, deny `mach-lookup` credential-store/keychain services (securityd/SecurityServer), deny `process-exec` for `/usr/bin/security` and similar credential CLI tools, deny `network*`. Worktree under `/Users` remains accessible.
- Linux: `bwrap --die-with-parent --unshare-net --new-session --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --tmpfs /run/user/<uid> --tmpfs /run/dbus --dir <parent dirs> --bind <cwd> <cwd> --bind <sandboxHome> <sandboxHome> --ro-bind /dev/null <credential tool paths if present> --tmpfs <trust/key dirs if outside /home>`. Ordered mounts ensure default worktree root under `/home` is re-bound after `/home` tmpfs, trust/key paths and D-Bus sockets are hidden, credential CLI tools are blocked, and network is unshared.
- If sandbox unavailable/init fails -> `SandboxUnavailableError` fail closed; verification/TDD blocked. Linux integration tests run when `bwrap` exists; unit tests verify fail-closed behavior on missing sandbox and profile content.
- Redaction: built-in patterns (GitHub tokens `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `GITHUB_TOKEN`/`ARK_API_KEY`/provider keys, `Bearer ...`, `sk-...`) applied to output/errors/logs with tests for each GitHub token prefix; no config-provided secrets/patterns.
- Tests: subprocess attempts direct file reads, keychain IPC/CLI, symlink escapes, network; all fail/denied; default worktree root accessible; logs redacted.

## 10. Application Services

- `Loom` facade composes ports/core and exposes methods listed in architecture; each checks preconditions via gates and delegates.
- `WorkspaceManager`: isolated worktrees under local worktree root; document roles get `task/<id>-<slug>` branch from target release branch; author gets task branch; reviewer gets detached read-only checkout at reviewed head; plugin owns commits/pushes; canonical checkout untouched.
- `RoleOrchestrator`: `AgentRuntime.runRole({ role, directory, prompt, permissions, title })` creates session with `agent`, `model`, `location: { directory }`, permissions; records session ID in `.loom/evidence/sessions/registry.json`; waits with timeout, interrupts on cleanup; reviewer permissions deny shell/edit and only allow `loom_submit_review`.
- `WorkflowToolService`: `status`, `readArtifact`, `writeArtifact`, `advance`, `tddPhase`, `verify`, `submitReview`; validates caller session/role against active runs and role-to-path policy.
- `ReviewSubmissionService`: resolves reviewer session -> ReviewRun (PR, round, base, reviewed subject tree), validates structured findings/verdict, posts/reconciles the deterministic marker and body to GitHub first to obtain `githubReviewId`/`githubCommentId`, then signs and persists review evidence with those IDs, resolves orchestrator, and rejects duplicates. On partial failure, retry reconciles marker/body digest/IDs against authoritative GitHub records without duplicate posts before signing/persisting evidence.
- `DeveloperDecisionService`: validates `DeveloperAuthorizationProof` (including purpose, proof signature, interactive session allowlist, orchestration registry, nonce), resolves authoritative identity+key fingerprint from trust config, binds proofId/nonce/proofDigest and approver into the signed approval/acceptance payload, calls `DeveloperSigner`/`KeyProvider.signDeveloper`, writes signed evidence; not exposed on tool service.
- `TaskManager`, `ReleaseManager`, `Verifier`, `Reconciler`, `ChangeRouter` implement flows from architecture. Release order: release-prep PR (release notes + CHANGELOG generated by shared `core/changelog.ts`/`scripts/changelog.mjs`) merged -> fresh full release verification bound to updated candidate tree -> release readiness -> developer acceptance -> release PR review/merge -> tag. `CHANGELOG.md` aggregates all `.loom/releases/*/release-notes.md` present on the release branch in descending semver order (newest first: numeric major/minor/patch descending, tie-break full version string descending; release notes file is created only during release prep, so current release is included before tagging and future releases without notes are excluded). Unit tests cover multiple releases, ordering, inclusion/exclusion, and drift detection.
- Tag creation: annotated tag `vX.Y.Z` with annotation payload `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature }`; signature is computed over the payload excluding `signature` under domain `loomcode/plugin-tag/v1`. The annotated tag is authoritative at release time and a local durable record is kept outside `ctx.storage`; `.loom/evidence/tags/<version>.json` is added only via a follow-up PR and is not required to complete tagging. Existing tag on expected merge commit records idempotently; existing tag on different commit blocks.

## 11. OpenCode Adapter

- Plugin id `loomcode`; setup creates adapters/services, registers transforms synchronously (replay-safe), hooks via `ctx.tool.hook("execute.before")` and `ctx.shell.hook("create.before")`, optional event subscription via `ctx.event.subscribe`, returns cleanup disposing registrations/subscriptions/timers.
- Commands: `/loom-init`, `/loom-requirements`, `/loom-architecture`, `/loom-plan`, `/loom-task`, `/loom-review`, `/loom-release`, `/loom-sync`, `/loom-change`, `/loom-bug`, `/loom-status`, `/loom-resume`, `/loom-approve`, `/loom-accept`. Approve/accept obtain explicit confirmation via `ctx.permission.assert` or form, construct proof, reject orchestrated sessions.
- Tools under namespace `loom`: `loom_status`, `loom_read_artifact`, `loom_write_artifact`, `loom_advance`, `loom_tdd_phase`, `loom_verify`, `loom_submit_review` with JSON schemas/structured results.
- Agents: `loom-requirements`, `loom-architecture`, `loom-planner`, `loom-change-analyst`, `loom-author`, `loom-reviewer` (mode subagent, system prompts; reviewer read-only instructions).
- Skills: four skills loaded from `skills/*/SKILL.md` via `ctx.skill.transform`.
- Session creation: `ctx.session.create({ title, agent, model, location: { directory }, permissions, metadata })`; wait via `ctx.session.wait` with timeout/abort and `ctx.session.interrupt` cleanup; context via `ctx.session.context`.
- Storage cache: `sessions/<runId>`, `cache/state` via `OpenCodeStorageCache`; locks in local files. Integration adapter resolves `ctx.integration.connection.active/resolve("github")`.

## 12. Test Fixtures and Verification Commands

- Helpers: `temp-repo.ts`, `fake-github.ts`, `fake-agent.ts`, `keys.ts`, `fake-sandbox.ts`; real sandbox integration test (macOS `sandbox-exec`; Linux when `bwrap` exists).
- `.loom/config.json` checks:
  - `format`: `npx prettier --check .`
  - `lint`: `npx eslint .`
  - `typecheck`: `npx tsc --noEmit`
  - `unit`: `node --test test/unit` with `redFailure` TAP parser
  - `e2e`: `node --test test/e2e` with `redFailure` TAP parser
  - `coverage`: `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include=src/core/** --test-coverage-include=src/app/** test/unit test/e2e`
  - `smoke`: staged — task-001 uses baseline smoke test `node --test test/smoke/baseline.test.ts`; task-009 switches config to full `opencode --standalone` smoke with isolated temp `HOME`/XDG/`OPENCODE_DB` plus GitHub/Git adapter contract tests
  - `changelog`: owned by task-001 (`src/core/changelog.ts` deterministic renderer with descending semver ordering + thin `scripts/changelog.mjs --write|--check` CLI over it); task-008 reuses the same renderer for release-prep generation and adds release-flow tests without reimplementing it; check command is `node scripts/changelog.mjs --check`; tests cover multiple releases, ordering, inclusion/exclusion, and drift
- Coverage policy: >=90% line and branch coverage for core/app modules; all business rules/gates/error paths covered; residual uncovered defensive/unreachable/platform code justified in review.
- Redaction/pattern and sandbox fail-closed tests are unit/integration tests; agent/shell permission isolation tests run in task-009 where the OpenCode adapter/permissions exist.

## 13. Task Mapping

Backlog `.loom/releases/v0.1.0/backlog.md` maps vertical, end-to-end testable user stories US-01..US-09 one-to-one to tasks `task-001`..`task-009`; each behavioral task requires e2e + unit red/green TDD evidence, full verification, PR, and independent review. Docs-only tasks use a `docsOnly: true` rationale only when non-behavioral. Task ownership boundaries: task-002 owns evidence schemas/signing/key provider/credential store/proof validation primitives; task-007 owns `DeveloperDecisionService` and `ReviewSubmissionService` that consume them; task-001 owns the shared changelog renderer; task-004 owns process runner/sandbox with subprocess isolation tests; task-005 owns GitHub gateway/auth; task-008 owns task/release workflow services; task-009 owns the OpenCode adapter, agent/shell/symlink-tool isolation tests, and activation of the full `opencode --standalone` smoke check.
