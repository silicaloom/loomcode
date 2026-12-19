# LoomCode Detailed Design

- Document ID: `design`
- Revision: `10`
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
- Evidence: `.loom/evidence/{approvals,reviews,verification,tdd,acceptance,versions,tags,sessions,state}/...json` for signed evidence and derived state projections, plus permitted Markdown bootstrap/review/approval records under `.loom/evidence/{tdd,verification,reviews,approvals}/...md` (e.g., `.loom/evidence/tdd/<task>-bootstrap.md`, `.loom/evidence/verification/<task>-bootstrap.md`, `.loom/evidence/reviews/pr-<n>-r<round>.md`).
- Task IDs/slugs: `[a-z0-9][a-z0-9-]{0,63}`. Version: `vMAJOR.MINOR.PATCH`.
- All path checks resolve real paths and reject `..`, absolute escapes, symlink escapes, and writes outside assigned worktree/artifact policy.
- `contentSha256(content)` is SHA-256 hex of UTF-8 bytes. `isEvidencePath(path)` checks `.loom/evidence/` prefix; `isReleaseNotesPath(path, version)` checks `.loom/releases/<version>/release-notes.md`.
- `docs/idea.md` is the vision source; `.loom/` is workflow/AI source of truth; `docs/` links to it.

### Artifact status semantics and derived state

- Artifact files are immutable revision snapshots: file content (including any `Status:` line) is not edited to track workflow progress after commit. `Document ID` and `Revision` identify a snapshot; legacy or creation-time `Status:` lines are snapshot metadata/display-only and are never authoritative gate inputs.
- Each artifact has an associated JSON state projection under `.loom/evidence/state/` (for example `.loom/evidence/state/artifacts.json`) keyed by `{ documentId, revision, path, contentSha256 }`. Each entry records effective lifecycle/status (`draft`, `in_review`, `changes_requested`, `approved`, `reviewed`, `merged`, `superseded`, `accepted`, `released`, or `blocked`), the reported status category (`completed`, `pending`, `blocked`, `stale`, `failed`), `supersededBy` for older revisions, and provenance references to signed approval/review/verification/acceptance evidence, commits, PRs, and tags. The artifact file plus its keyed state record constitutes the artifact's identifier/revision/status record for FR-2.3.
- Authoritative facts remain signed evidence, Git commits/trees/tags, and GitHub merged/PR state. JSON state records are derived projections/cache, not trust roots: `Reconciler` recomputes them, rebuilds missing state, detects drift or tampering against evidence, and reports blocked/stale status. Missing or untrusted state JSON never grants a gate and cannot override approvals; valid evidence can rebuild it. Status derivation and `Reconciler` honor the same validation rules as gates, including the pinned historical bootstrap approvals for requirements r5 and architecture r7 and the unsigned bootstrap task records for tasks 001-009 in v0.1.0 (with no new unsigned allowlist entries), so those historical artifacts can project `approved`/`merged`/`released` under the same policy. `ctx.storage` may cache the same projection.
- State files live under `.loom/evidence/state/**` (an evidence path). They are Git-tracked derived evidence/cache records written only through evidence-only commits or PRs on the relevant branch (or in an isolated worktree); status/cleanup operations never write directly into a clean canonical checkout. Updating derived status does not change the subject tree or invalidate review/verification/approval/acceptance records. `Reconciler` may rebuild projections in memory or an isolated worktree for status reporting.
- When a newer revision supersedes an older revision, the older artifact file remains byte-for-byte unchanged; its JSON state entry is projected as `superseded` with `supersededBy` pointing to the new revision/content hash, and only the current revision can satisfy gates. Existing requirements r5 and architecture r7 files retain their approved content and hashes; historical `Status:` lines are not rewritten.
- Editing any artifact `Status:` line changes the artifact content SHA-256 and therefore invalidates its content-bound approval/review; it is treated as new artifact content requiring the normal revision/review/approval flow. For future target projects generated by LoomCode, artifact templates omit the mutable `Status:` field by default: artifact files record `Document ID` and `Revision`, while status is recorded in the associated JSON state record (satisfying FR-2.3 together with the artifact snapshot). Imported or legacy artifact files may retain a snapshot `Status:` line for display compatibility, but it is non-authoritative and is never updated by the workflow; existing LoomCode artifacts retain their snapshot `Status:` lines unchanged.
- Tests must cover: header/legacy `Status` ignored by gates; editing a status line changes content hash and invalidates approval; state JSON missing/drift/tamper rebuild and detection; a historical revision becomes `superseded` without editing its file; state-only updates do not change the subject tree; status output reports derived effective status; derived status honors pinned historical requirements r5/architecture r7 approvals and tasks 001-009 bootstrap records without adding new unsigned allowlist entries.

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

Signer fingerprint/kind are included in the signed preimage so `signer` metadata cannot be swapped. `KeyProvider.signPlugin(domain, payload)`/`verifyPlugin(domain, payload, signature, fingerprint)` implement this exact preimage; proof and tag signatures use the same standard envelope preimage by passing the payload-without-signature as `payload` (no raw signing or extra key-provider methods). Domains are exactly the eight architecture-approved prefixes: `loomcode/developer-approval/v1`, `loomcode/developer-acceptance/v1`, `loomcode/plugin-review/v1`, `loomcode/plugin-verification/v1`, `loomcode/plugin-tdd-red/v1`, `loomcode/plugin-tdd-gate/v1`, `loomcode/plugin-version-validation/v1`, `loomcode/plugin-tag/v1`. No new domains are introduced: TDD green evidence and merged-tree verification evidence use `loomcode/plugin-verification/v1`; developer authorization proof signatures use the decision-purpose domain (`loomcode/developer-approval/v1` or `loomcode/developer-acceptance/v1`) with the plugin signer kind, and verification checks the signer kind/key and purpose.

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
type DecisionTarget =
  | { kind: "approval"; artifact: string; documentId: string; revision: number; contentSha256: string }
  | { kind: "acceptance"; version: string; candidateTreeSha: string; releaseBranchHead: string };

interface DeveloperAuthorizationProof {
  proofId: string;
  purpose: "approval" | "acceptance";
  nonce: string;                 // single-use, >= 128-bit random; referenced as payload.nonce
  issuedAt: string;              // ISO timestamp
  expiresAt: string;             // issuedAt + <= 5 minutes
  target: DecisionTarget;        // must equal the decision input target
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
    confirmedAt: string;         // must satisfy issuedAt <= confirmedAt <= expiresAt
    nonce: string;               // must match proof.nonce
    targetDigest: string;        // SHA-256 hex of canonicalJson(proof.target)
  };
  developerIdentity: { id: string; keyFingerprint: string }; // must equal trust config authoritative identity
  proofSignature: string;        // standard envelope preimage via KeyProvider.signPlugin/verifyPlugin: domain = purpose approval ? loomcode/developer-approval/v1 : loomcode/developer-acceptance/v1, signer = { kind: "plugin", fingerprint }, payload = proofWithoutSignature (all fields above except proofSignature); proofDigest = SHA-256 hex of canonicalJson(proofWithoutSignature)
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

1. `proofSignature` verifies with the active plugin key using the standard envelope preimage via `KeyProvider.verifyPlugin(domain, proofWithoutSignature, proofSignature, pluginFingerprint)` where `domain` is `loomcode/developer-approval/v1` for `purpose: "approval"` or `loomcode/developer-acceptance/v1` for `purpose: "acceptance"` and `signer = { kind: "plugin", fingerprint: pluginFingerprint }`; `purpose` must match the called decision method; `origin === "interactive-command"`; `toolCallId` absent.
2. `session.sessionID` is not in the durable orchestration-session registry (`.loom/evidence/sessions/registry.json` plus cache), and `session.agent` must be in the explicit local trust allowlist `interactiveDeveloperAgents` with `session.origin` and `session.metadataInteractive === true` matching adapter-verified interactive session metadata; any agent not on the allowlist (including all `loom-*` roles and unknown agents) is rejected. Only the OpenCode adapter's verified interactive command handler creates proofs after `ctx.permission.assert` or form confirmation.
3. `nonce` is fresh, unexpired, and unused; `issuedAt <= confirmation.confirmedAt <= expiresAt`; `confirmation.nonce === proof.nonce`; `confirmation.targetDigest === SHA-256(canonicalJson(proof.target))`; `proof.target` equals the decision input target (prevents target substitution). Used nonces are recorded atomically under guard in durable local file `~/.local/share/opencode/loomcode/nonces/<project-id>.json`; `proofId`, `nonce`, and `proofDigest = SHA-256(canonicalJson(proofWithoutSignature))` are bound into the signed approval/acceptance payload, and replay fails.
4. `developerIdentity` equals `KeyProvider.authoritativeDeveloperIdentity()` from local trust config, and approval/acceptance payloads bind `approver: { id, keyFingerprint }` equal to that authoritative identity; repository label is ignored.
5. Only `DeveloperDecisionService` calls `signDeveloper`; signing is unreachable from tools/agents/unverified callers. Self-approval (agent/orchestrated/tool session) fails before signing.

### Evidence payload shapes

- Approval: `{ artifact, documentId, revision, contentSha256, commitSha, baseCommitSha, prNumber, approver: { id, keyFingerprint }, proofId, nonce, proofDigest, approvedAt }`; currency uses artifact/document/revision/contentSha256 only; commit/base/pr/proof fields are context.
- Acceptance: `{ version, candidateTreeSha, releaseBranchHead, baseCommitSha, approver: { id, keyFingerprint }, proofId, nonce, proofDigest, acceptedAt, scenarios: [{ id, result }], prNumber }`.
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
    reviewedAt: string;
  }
  ```
  GitHub gateway returns review/comment IDs; currency reconciliation requires marker + `githubReviewId`/`githubCommentId` + commit SHA + body digest matching authoritative GitHub records. Missing/mismatched IDs are rejected.
- Verification: `{ checkName, command, exitCode, passed, startedAt, finishedAt, commitSha, baseCommitSha, treeKind: "subject" | "candidate", boundTreeSha, subjectTreeSha, candidateTreeSha?, outputSummary, runId }`.
- TDD red: `{ taskId, kind: "e2e" | "unit", testCommitSha, preImplementationSubjectTreeSha, subjectTreeSha, baseCommitSha, testPaths, command, exitCode, failureParser, failingTestCount, outputSummary, sessionId, runId, recordedAt }` under `loomcode/plugin-tdd-red/v1` (baseCommitSha is the release base branch head at test commit).
- TDD green: `{ taskId, kind: "e2e" | "unit", commitSha, subjectTreeSha, baseCommitSha, command, exitCode, passed, outputSummary, sessionId, runId, recordedAt }` stored at `.loom/evidence/tdd/<task>-green-<kind>.json` under `loomcode/plugin-verification/v1` (signed by plugin key).
- TDD gate: `{ taskId, finalCommitSha, finalSubjectTreeSha, baseCommitSha, redAttestations: [{ id, domain, signerFingerprint, signature, payloadSha256 }], greenEvidence: [{ id, domain, signerFingerprint, signature, payloadSha256 }], docsOnlyRationale?, recordedAt }` under `loomcode/plugin-tdd-gate/v1`. Operational validation: `finalCommitSha` is an ancestor of the reviewed PR head; every commit after `finalCommitSha` to head changes only `.loom/evidence/**`; `finalSubjectTreeSha` equals the recomputed subject tree of head; green evidence `commitSha`/`subjectTreeSha` equal `finalCommitSha`/`finalSubjectTreeSha`; both green evidence and gate `baseCommitSha` equal the current expected release base head.
- Merged-tree verification: `{ prNumber, baseCommitSha, reviewedHeadCommit, reviewedSubjectTreeSha, mergeMethod, mergeCommitSha, mergedTreeSha, verified: boolean, checkedAt, runId }` stored at `.loom/evidence/verification/<reviewedSubjectTreeSha>-merged-<run>.json` under `loomcode/plugin-verification/v1` (signed by plugin key); `baseCommitSha` must equal the base commit recorded for the reviewed PR/merge, and mismatch rejects the evidence.
- Version validation: `{ version, releaseType, planRevision, planContentSha256, previousTag, rule, valid, commitSha, baseRef, baseCommitSha, recordedAt }` under `loomcode/plugin-version-validation/v1`. `previousTag` remains the latest release tag used for increment validation; `baseRef` is the authoritative release base branch ref (for example `refs/heads/main`) and `baseCommitSha` is the resolved commit of `baseRef` at release-branch creation.
- Tag: annotation payload `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature }` under `loomcode/plugin-tag/v1`. `signature` is the plugin-key Ed25519 signature using the standard envelope preimage via `KeyProvider.signPlugin("loomcode/plugin-tag/v1", tagPayloadWithoutSignature)`/`verifyPlugin(...)`, where `tagPayloadWithoutSignature = { version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint }` and `signer = { kind: "plugin", fingerprint: signerFingerprint }` (the signature field is excluded from payload, avoiding circularity). Local durable tag record lives outside `ctx.storage` at `~/.local/share/opencode/loomcode/tags/<project-id>/<version>.json` with `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature, recordedAt }`; the follow-up PR `.loom/evidence/tags/<version>.json` is a `SignedEnvelope` with domain `loomcode/plugin-tag/v1`, plugin signer, and payload `tagPayloadWithoutSignature` (plus envelope signature). The annotated tag annotation is authoritative at release time; `.loom/evidence/tags/<version>.json` is written only through a follow-up PR and is not required to complete tagging.

## 5. Binding and Gate Rules

Core functions:

- `computeSubjectTreeSha(git, commit)` excludes `.loom/evidence/**`.
- `computeCandidateTreeSha(git, commit, version)` excludes evidence and `.loom/releases/<version>/release-notes.md`.
- `isReviewCurrent(review, prState)`: approved verdict, subject tree/base head match, GitHub authoritative record matches marker + review/comment ID + commit SHA + body digest.
- `isVerificationCurrent(evidence, { treeKind, boundTreeSha, baseHeadSha, prTypes })`: all required checks for PR types passed, evidence `treeKind`/`boundTreeSha` match the subject tree (for subject gates) or candidate tree (for release gates), and evidence `baseCommitSha` equals current base branch head (a base advance invalidates verification even if the tree hash is unchanged, e.g., evidence-only base commits). Evidence-only PR commits do not change the bound tree and keep verification current. Release-notes-only commits keep candidate-tree verification current.
- `isApprovalCurrent(approval, artifactContent)`: developer signature valid over signer+payload, artifact/document/revision/contentSha256 match, key not revoked, `approver` equals authoritative identity and signed signer fingerprint matches, proof fields present/consistent. Base rebase/non-artifact changes do not invalidate; artifact content change does.
- `isBootstrapApprovalCurrent(record, artifactContent)`: unsigned Markdown bootstrap approval is accepted ONLY when it matches the pinned historical allowlist in §14 (exact artifact path, document ID, revision, content SHA-256, approver, decision, artifact commit, timestamp, PR number) AND the current artifact content hashes to the pinned content SHA-256 (and the historical commit content matches the pinned hash); unsigned Markdown approvals for any other revision/artifact or with mismatched fields are rejected. This is a narrow historical reconciliation exception grounded in `docs/idea.md`'s "Until a step is automated, carry it out with the available tools and record its evidence." practice for the two approvals already merged in PR #1/#2, NOT an exception in requirements revision 5: NFR-4 and FR-3.7 continue to require rejection of all other unsigned, tampered, or agent-created approval records. After signed automation adoption, new approvals/acceptance require signed evidence; the two pinned historical records remain valid inputs for requirements r5 and architecture r7 only.
- `isAcceptanceCurrent(acceptance, candidateTreeSha, version)`: developer signature valid over signer+payload, version/tree match, `approver`/signer fingerprint equals authoritative identity, proof fields present/consistent; any non-release-notes release branch change invalidates.
- Historical merged-task evidence remains valid for its merged PR; TDD red attestations remain valid via ancestry.
- **First-release bootstrap task readiness (v0.1.0 only)**: release readiness validates merged tasks 001-009 using their Git-tracked unsigned bootstrap records (final review verdict APPROVED with blocking findings resolved; `.loom/evidence/verification/<task>-bootstrap.md`; `.loom/evidence/tdd/<task>-bootstrap.md`) plus GitHub authoritative merged PR state (merged=true, merge commit SHA) and Git subject-tree equivalence between the reviewed PR head and merged commit (merge commits require reviewed head ancestry and subject-tree equality; squash/rebase require subject-tree equality; unverifiable merges block readiness). This bootstrap task allowance is a narrow manual-until-automated bootstrap/reconciliation exception grounded in `docs/idea.md`'s "Until a step is automated, carry it out with the available tools and record its evidence." practice, NOT an exception in requirements revision 5 (NFR-4/FR-6.5/FR-7.5/FR-12.2 otherwise require signed records); it applies only to tasks 001-009 in v0.1.0, all later tasks require signed evidence, and unsigned bootstrap task/review/verification records cannot satisfy release readiness or PR gates for tasks after 009 or for the v0.1.0 release PR. The v0.1.0 release PR merge requires signed release verification, signed developer acceptance, and approved independent review; its post-merge verification and tagging require signed merged-tree verification.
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
- `loom_verify`: runs full required checks for `task` including `coverage`; writes signed final TDD gate record with `finalCommitSha` = final implementation/subject-tree commit at gate creation; validation algorithm: verify each red/green signature + active/retired key fingerprint; verify red `testCommitSha` is ancestor of the reviewed PR head and `preImplementationSubjectTreeSha` equals subject tree at `testCommitSha`; verify test paths in test commit; verify `finalCommitSha` is an ancestor of the reviewed PR head and every commit after it to head changes only `.loom/evidence/**`; verify `finalSubjectTreeSha` equals the recomputed subject tree of head; verify green `commitSha`/`subjectTreeSha` equal `finalCommitSha`/`finalSubjectTreeSha`; verify both green and gate `baseCommitSha` equal the current expected release base head; verify exit 0; both kinds present; docs-only tasks declare `docsOnly: true` + rationale and reviewer validates; state -> `verified`.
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

`GitPort` methods (all `execFile("git", args)`, no shell): `run`, `init`, `add`, `commit`, `revParse`, `branch`, `branchDelete(name, { force?: boolean, missingOk?: boolean })`, `remoteBranchDelete(branch, { remote?, missingOk?: boolean })`, `checkout`, `merge`, `mergeBase`, `isAncestor`, `log`, `diff`, `status`, `worktreeAdd/Remove/List`, `tagCreate/Read/List`, `fetch(refspecs)`, `push(ref, { force: false })`, `lsRemote(pattern)`.

- `subjectTreeSha(commit, { excludeEvidence: true, excludePaths? })` via temporary `GIT_INDEX_FILE`: `git ls-tree -r -z` filtered, `git update-index --index-info`, `git write-tree`.
- `candidateTreeSha(commit, version)` excludes evidence and release notes path.
- Non-force push/fetch prohibit `force: true` and leading `+` force refspecs; push retries and reconciles partial failures. `branchDelete` uses safe `git branch -d` by default, permits explicit `force: true` (`-D`) only from verified post-merge cleanup satisfying the ownership/head-equivalence rules in §10, and supports idempotent `missingOk` while surfacing repository errors (including branch checked out in any worktree; it never switches or removes a canonical checkout). `remoteBranchDelete` deletes `refs/heads/<branch>` non-force, reconciles a verified partial deletion as success, and supports idempotent `missingOk`.

`GitHubGateway` methods: `validateAuth()` returning identity+permissions; `getRepo()`, `getBranch(name)`, `getPullRequest(number)`, `createPullRequest(input)`, `updatePullRequest(number, input)`, `listPullRequests(filters)`, `getPullRequestReviews(number)`, `getPullRequestComments(number)`, `postReview(number, input)` returning `{ reviewId, commentId, marker, bodyDigest }`, `getCommitStatuses(sha)`, `getCheckRuns(sha)`, `getRequiredChecks(branch)`, `getBranchRules(branch)`, `getMergeability(number)`, `getMergeState(number)` returning merged/mergedCommitSha, `mergePullRequest(number, method)`, `createTag/readTag/listTags`. Errors normalized to `GitHubError` with status/code/redacted message.

Auth resolver precedence: valid `GITHUB_TOKEN` -> active OpenCode GitHub integration credential (non-external; `Credential.External` routes to CLI or fails closed) -> authenticated `gh` CLI. Invalid configured credential fails closed; identity/permissions validated before use. `FakeGitHubGateway` in tests implements full contract including IDs, markers, failures/races.

Merged-tree verification algorithm: after GitHub confirms merge, sign and persist merged-tree verification evidence at `.loom/evidence/verification/<reviewedSubjectTreeSha>-merged-<run>.json` under domain `loomcode/plugin-verification/v1` with payload `{ prNumber, baseCommitSha, reviewedHeadCommit, reviewedSubjectTreeSha, mergeMethod, mergeCommitSha, mergedTreeSha, verified: boolean, checkedAt, runId }`; `baseCommitSha` must equal the base commit recorded for the reviewed PR/merge, otherwise the evidence is rejected. For merge commits, verify `isAncestor(reviewedHeadCommit, mergeCommitSha)` and subject tree equality; for squash/rebase, compute subject tree of merge commit and require equality with reviewed subject tree (and record equivalence). Evidence signature validation follows the standard plugin envelope rules. If unverifiable, `verified: false` blocks release readiness/tagging with blocker.

## 9. Sandboxed Process Runner

Fixed environment allowlist (no config-defined env extension): `PATH`, `HOME` (sandbox-safe temp home), `TMPDIR`, `LANG`, `LC_ALL`, `CI`, `NO_COLOR`. No other variables; secrets never inherited.

- macOS: `sandbox-exec -p <profile>` with `(version 1)`, `(allow default)`, deny `file-read*`/`file-write*` for trust/key/credential/config paths, deny `mach-lookup` credential-store/keychain services (securityd/SecurityServer), deny `process-exec` for `/usr/bin/security` and similar credential CLI tools, deny `network*`. Worktree under `/Users` remains accessible.
- Linux: `bwrap --die-with-parent --unshare-net --new-session --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --tmpfs /home --tmpfs /run/user/<uid> --tmpfs /run/dbus --dir <parent dirs> --bind <cwd> <cwd> --bind <sandboxHome> <sandboxHome> --ro-bind /dev/null <credential tool paths if present> --tmpfs <trust/key dirs if outside /home>`. Ordered mounts ensure default worktree root under `/home` is re-bound after `/home` tmpfs, trust/key paths and D-Bus sockets are hidden, credential CLI tools are blocked, and network is unshared.
- If sandbox unavailable/init fails -> `SandboxUnavailableError` fail closed; verification/TDD blocked. Linux integration tests run when `bwrap` exists; unit tests verify fail-closed behavior on missing sandbox and profile content.
- Redaction: built-in patterns (GitHub tokens `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `GITHUB_TOKEN`/`ARK_API_KEY`/provider keys, `Bearer ...`, `sk-...`) applied to output/errors/logs with tests for each GitHub token prefix; no config-provided secrets/patterns.
- Tests: subprocess attempts direct file reads, keychain IPC/CLI, symlink escapes, network; all fail/denied; default worktree root accessible; logs redacted.

## 10. Application Services

- `Loom` facade composes ports/core and exposes methods listed in architecture; each checks preconditions via gates and delegates.
- `WorkspaceManager`: isolated worktrees under local worktree root; document roles get `task/<id>-<slug>` branch from target release branch; author gets task branch; reviewer gets detached read-only checkout at reviewed head; plugin owns commits/pushes; canonical checkout untouched; provides post-merge worktree cleanup and branch-deletion coordination for merged LoomCode-created `task/*` branches. When LoomCode creates a branch it records ownership/association metadata in `.loom/evidence/state/branches.json` (`{ repository, branch, remote, ownerRole, taskId?, prNumber?, createdFromCommitSha, reviewedHeadCommit?, mergedPrNumber?, recordedAt }`) and updates PR association/reviewed head through evidence-only commits; `Reconciler` cross-checks ownership against task/session/PR evidence, and a branch-name pattern alone is never proof of ownership.
- `RoleOrchestrator`: `AgentRuntime.runRole({ role, directory, prompt, permissions, title })` creates session with `agent`, `model`, `location: { directory }`, permissions; records session ID in `.loom/evidence/sessions/registry.json`; waits with timeout, interrupts on cleanup; reviewer permissions deny shell/edit and only allow `loom_submit_review`.
- `WorkflowToolService`: `status`, `readArtifact`, `writeArtifact`, `advance`, `tddPhase`, `verify`, `submitReview`; validates caller session/role against active runs and role-to-path policy; `status` reports derived artifact status and cleanup-pending state rather than artifact header `Status`.
- `ReviewSubmissionService`: resolves reviewer session -> ReviewRun (PR, round, base, reviewed subject tree), validates structured findings/verdict, posts/reconciles the deterministic marker and body to GitHub first to obtain `githubReviewId`/`githubCommentId`, then signs and persists review evidence with those IDs, resolves orchestrator, and rejects duplicates. On partial failure, retry reconciles marker/body digest/IDs against authoritative GitHub records without duplicate posts before signing/persisting evidence.
- `DeveloperDecisionService`: validates `DeveloperAuthorizationProof` (including purpose, target, confirmation time/targetDigest, proof signature, interactive session allowlist, orchestration registry, nonce), resolves authoritative identity+key fingerprint from trust config, binds proofId/nonce/proofDigest and approver into the signed approval/acceptance payload, calls `DeveloperSigner`/`KeyProvider.signDeveloper`, writes signed evidence; not exposed on tool service.
- `TaskManager`, `ReleaseManager`, `Verifier`, `Reconciler`, `ChangeRouter` implement flows from architecture.
- **Post-merge task/PR cleanup gate**: applies to all LoomCode-created `task/*` PR branches (task, document-role/planning, release-prep, and sync PRs) after merge verification confirms GitHub merged state, reviewed/merged subject-tree equivalence, and required review/verification currency for that PR type (signed merged-tree verification evidence is required only where the flow requires it, such as the release PR, not for ordinary task/planning cleanup). Cleanup removes role/task worktrees and then deletes the local and remote branch idempotently using `branchDelete`/`remoteBranchDelete` with `missingOk`. Deletion requires a persisted ownership record matching repository, branch, remote, and merged PR number, a `task/*` branch name, and current local/remote refs equal to the recorded reviewed/merged PR head (or already missing); unowned or advanced branches are never deleted and are reported as blockers/manual warnings. Cleanup never deletes `main`, `release/*`, tags, or unowned branches. Safe local delete (`-d`) is the default; force delete (`-D`) is allowed only for a verified merged PR with squash/rebase tree equivalence matching the recorded reviewed head and merged-tree verification. Cleanup refuses dirty, unregistered, or unsafe worktrees without destructive removal; it records `cleanup-pending` with blocker details and an actionable resolution path (developer commits/stashes/removes dirty files or stale worktree registration, then runs `/loom-resume`, which re-derives state and retries). Cleanup failures persist/recompute `cleanup-pending` state (for example `.loom/evidence/state/cleanup.json`), are reported by status, and are retried idempotently by `Reconciler`/`/loom-resume`; `/loom-status` detects leftover worktrees/branches for merged PRs. Cleanup-pending blocks starting the next task until resolved. Cleanup rules are enforced by code gates and unit/e2e tests using real Git branches/remotes, with skills only reminders.
- **Release branch lifecycle**: new `release/vX.Y.Z` branches are created from the latest fetched authoritative remote `main` head (GitHub `main` SHA / fetched `origin/main`, never a stale local ref), matching approved requirements r5 FR-8.7..FR-8.9 and architecture r7; `baseRef: "refs/heads/main"` and the resolved `baseCommitSha` are recorded in version-validation evidence. Selecting a previous release tag as base is not permitted without an approved requirements/architecture revision. After the release PR merges, merged-tree verification passes, and the annotated tag `vX.Y.Z` is verified on the expected merge commit with the local durable tag record written (the follow-up `.loom/evidence/tags/<version>.json` PR is not a prerequisite), cleanup deletes the local and remote exact just-released `release/vX.Y.Z` branch idempotently (`missingOk`) because it is no longer needed. Deletion is forbidden before tag verification; it targets only that exact branch, never other active `release/*` branches, `main`, tags, or unowned refs. Safe `-d` is the default; force `-D` is allowed only for a verified merged release PR with squash/rebase equivalence matching the reviewed head and tag verification. If the local branch is checked out in the canonical checkout, cleanup does not switch or modify the canonical checkout; it records `cleanup-pending` with blocker/next action (developer switches the canonical checkout to another branch, then runs `/loom-resume`). Managed worktrees are removed before branch deletion. Failure leaves `cleanup-pending` reported/reconciled on resume, and status/`Reconciler` detect leftover exact release branches for verified tagged releases without flagging other active release branches. Task cleanup never deletes `release/*`.
- Release order: release-prep PR (release notes + CHANGELOG generated by shared `core/changelog.ts`/`scripts/changelog.mjs`) merged -> fresh full release verification bound to updated candidate tree -> release readiness (for v0.1.0 accepting pinned bootstrap task 001-009 evidence plus GitHub merged-state/subject-tree verification per §5/§14) -> developer acceptance -> release PR review/merge (requires signed release verification, signed developer acceptance, approved independent review) -> post-merge signed merged-tree verification, tag, and post-tag release branch cleanup. `CHANGELOG.md` aggregates all `.loom/releases/*/release-notes.md` present on the release branch in descending semver order (newest first: numeric major/minor/patch descending, tie-break full version string descending; release notes file is created only during release prep, so current release is included before tagging and future releases without notes are excluded). Task-001 owns unit tests for multiple releases, ordering, inclusion/exclusion, and drift detection; task-008 adds only release-flow/integration changelog tests using the same renderer without duplicating task-001 unit tests or reimplementing the renderer.
- Tag creation: annotated tag `vX.Y.Z` with annotation payload `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature }`; signature uses the standard envelope preimage via `KeyProvider.signPlugin("loomcode/plugin-tag/v1", tagPayloadWithoutSignature)` where `tagPayloadWithoutSignature = { version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint }`. The annotated tag is authoritative at release time; local durable record is stored outside `ctx.storage` at `~/.local/share/opencode/loomcode/tags/<project-id>/<version>.json` with `{ version, candidateTreeSha, releasePr, mergeCommit, verifiedAt, signerFingerprint, signature, recordedAt }`; `.loom/evidence/tags/<version>.json` is a follow-up-PR `SignedEnvelope` with domain `loomcode/plugin-tag/v1`, plugin signer, and payload `tagPayloadWithoutSignature`, and is not required to complete tagging. Existing tag on expected merge commit records idempotently; existing tag on different commit blocks.
- `Reconciler` also rebuilds `.loom/evidence/state/**` artifact-status, branch-ownership, and cleanup projections from evidence, Git state, and GitHub state using the same validation rules as gates (including pinned historical bootstrap approvals and tasks 001-009 bootstrap records, with no new unsigned allowlist entries); detects missing/drift/tampered projections; cross-checks branch ownership; retries cleanup-pending worktree/branch deletions idempotently; and reports derived artifact status plus cleanup-pending leftovers to status/resume without trusting state JSON alone.

## 11. OpenCode Adapter

- Plugin id `loomcode`; setup creates adapters/services, registers transforms synchronously (replay-safe), hooks via `ctx.tool.hook("execute.before")` and `ctx.shell.hook("create.before")`, optional event subscription via `ctx.event.subscribe`, returns cleanup disposing registrations/subscriptions/timers.
- Commands: `/loom-init`, `/loom-requirements`, `/loom-architecture`, `/loom-plan`, `/loom-task`, `/loom-review`, `/loom-release`, `/loom-sync`, `/loom-change`, `/loom-bug`, `/loom-status`, `/loom-resume`, `/loom-approve`, `/loom-accept`. Approve/accept obtain explicit confirmation via `ctx.permission.assert` or form, construct proof, reject orchestrated sessions.
- Tools under namespace `loom`: `loom_status`, `loom_read_artifact`, `loom_write_artifact`, `loom_advance`, `loom_tdd_phase`, `loom_verify`, `loom_submit_review` with JSON schemas/structured results.
- Agents: `loom-requirements`, `loom-architecture`, `loom-planner`, `loom-change-analyst`, `loom-author`, `loom-reviewer` (mode subagent, system prompts; reviewer read-only instructions).
- Skills: four skills loaded from `skills/*/SKILL.md` via `ctx.skill.transform`; skills provide guidance and reminders only (including cleanup/status reminders) and are never the sole enforcement mechanism; deterministic gates and tests enforce cleanup, branch-lifecycle, and status rules.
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
  - `changelog`: owned by task-001 (`src/core/changelog.ts` deterministic renderer with descending semver ordering + thin `scripts/changelog.mjs --write|--check` CLI over it); task-001 owns multi-release/ordering/inclusion/exclusion/drift unit tests; task-008 reuses the same renderer for release-prep generation and adds only release-flow/integration changelog tests without duplicating task-001 unit tests or reimplementing the renderer; check command is `node scripts/changelog.mjs --check`
- Coverage policy: >=90% line and branch coverage for core/app modules; all business rules/gates/error paths covered; residual uncovered defensive/unreachable/platform code justified in review.
- Redaction/pattern and sandbox fail-closed tests are unit/integration tests; agent/shell permission isolation tests run in task-009 where the OpenCode adapter/permissions exist.

## 13. Task Mapping

Backlog `.loom/releases/v0.1.0/backlog.md` maps vertical, end-to-end testable user stories US-01..US-09 one-to-one to tasks `task-001`..`task-009`; each behavioral task requires e2e + unit TDD red/green evidence, full verification, PR, and independent review. Docs-only tasks use a `docsOnly: true` rationale only when non-behavioral. Task ownership boundaries: task-002 owns all evidence schemas (including verification evidence schema), envelope/signing/key provider/credential store/proof validation primitives; task-003 owns Git adapter/worktrees/workspace store including local/remote branch deletion primitives; task-004 owns process runner/sandbox with subprocess isolation tests and production of bound verification evidence (no currency/required-check ownership); task-007 owns PR type sets/`requiredFor` matrix/binding/gates including `isVerificationCurrent`/required-check selection/currency tests, artifact status semantics/derived-state gates, plus `DeveloperDecisionService` and `ReviewSubmissionService` consuming task-002 primitives; task-001 owns the shared changelog renderer; task-005 owns GitHub gateway/auth; task-006 owns lock/fencing/resume, Verifier orchestration (delegating bound-evidence production to task-004's producer using task-002 schemas), artifact-status/cleanup projections, and cleanup-pending retry/status; task-008 owns task/release workflow services including post-merge cleanup gates and release branch creation/deletion lifecycle; task-009 owns the OpenCode adapter, agent/shell/symlink-tool isolation tests, and activation of the full `opencode --standalone` smoke check.

## 14. Bootstrap and Adoption Policy

LoomCode builds itself using the same substantive workflow while automation is being constructed (`docs/idea.md`: carry out steps manually and record evidence until automated; adopt each automated step as soon as ready):

- **Bootstrap mode for tasks 001-009**: because the plugin adapter/commands/tools do not exist until task-009 and signing/verification primitives arrive progressively in tasks 002/004, tasks 001-009 do not require plugin-signed TDD, verification, or review evidence gates; the unsigned Git-tracked bootstrap records below satisfy those evidence gates for tasks 001-009. This tasks 001-009 allowance is a narrow manual-until-automated bootstrap/reconciliation exception grounded in `docs/idea.md`'s "Until a step is automated, carry it out with the available tools and record its evidence." practice, NOT an exception in requirements revision 5: NFR-4, FR-6.5, FR-7.5, and FR-12.2 otherwise require signed records for all other tasks and releases. Each behavioral task must carry out and record: (a) e2e and unit tests written first on a test-only commit, with genuine red failures captured, then implementation and green results; (b) full local verification (format/lint/typecheck/unit/e2e/coverage/smoke/changelog as configured at that stage); (c) serial task branch/worktree and PR into `release/v0.1.0`; (d) fresh-context independent review with blocking findings resolved; (e) bootstrap evidence records in Git under `.loom/evidence/tdd/<task>-bootstrap.md` (test commit SHA, failing/passing output summaries, verification results), `.loom/evidence/verification/<task>-bootstrap.md`, and `.loom/evidence/reviews/pr-<n>-r<round>.md`. Task bootstrap TDD/verification/review records are unsigned but must include commit/tree SHAs, commands, exit codes, and reviewer verdict.
- **Bootstrap approval records (pinned historical allowlist)**: unsigned Markdown approval records at `.loom/evidence/approvals/<artifact>-r<revision>.md` are accepted by `isBootstrapApprovalCurrent` ONLY for these two pinned entries (and rejected for any other revision/artifact, preventing forged unsigned approvals such as requirements r6):
  - `.loom/evidence/approvals/requirements-r5.md`: artifact `.loom/requirements/requirements.md`, document ID `requirements`, revision `5`, content SHA-256 `21e6487d7541159f0789698f94a35a3ecaa2b8a1aeb542dde6f4aa4b7a373597`, artifact commit `9dc9b8c`, PR #1, approver `codingpotato`, timestamp `2026-12-19T07:29:45Z`, decision `APPROVED`.
  - `.loom/evidence/approvals/architecture-r7.md`: artifact `.loom/architecture/architecture.md`, document ID `architecture`, revision `7`, content SHA-256 `b19a573eca3d02eb75e5047c1cefabd7e137fc6727acf2687f15e9929047f1b6`, artifact commit `4f2810d`, PR #2, approver `codingpotato`, timestamp `2026-12-19T08:36:10Z`, decision `APPROVED`.
  Required fields for bootstrap approval records are limited to artifact, document ID, revision, content SHA-256, approver, timestamp, decision (plus pinned context fields artifact commit and PR number); extra informational lines such as the existing `Evidence:` line in the two pinned historical records are tolerated/ignored, while required pinned fields must match. Commands, exit codes, and reviewer verdict apply only to task TDD/verification/review bootstrap records, not approvals. After signed automation is adopted, new approvals/acceptance require signed evidence while the two pinned historical bootstrap approvals remain valid inputs for requirements r5 and architecture r7. This narrow historical reconciliation exception is grounded in `docs/idea.md`'s practice "Until a step is automated, carry it out with the available tools and record its evidence." for the approvals already merged in PR #1/#2; requirements revision 5 NFR-4/FR-3.7 contain no bootstrap exception and still require rejection of all other unsigned, tampered, or agent-created approval records. Gates validate the pinned entries and current artifact content hashes.
- **First-release bootstrap task readiness (v0.1.0)**: after task-009 merges, release readiness accepts merged tasks 001-009 via their Git-tracked bootstrap review/verification/TDD records plus GitHub merged PR state and Git subject-tree equivalence between reviewed PR head and merged commit (per §5); it does not require signed merged-tree evidence for those bootstrap tasks. Unsigned bootstrap task/review/verification records cannot satisfy release readiness or PR gates for tasks after 009 or for the v0.1.0 release PR. The v0.1.0 release PR merge requires signed release verification, signed developer acceptance, and approved independent review; its post-merge verification and tagging require signed merged-tree verification. All tasks after task-009 require signed evidence and signed merged-tree verification.
- **Adoption points**: task-002 provides signed evidence primitives, task-004 sandboxed verification, task-007 gates/decision/review services, task-008 task/release managers, and task-009 the OpenCode adapter/commands/tools/standalone smoke. After task-009 merges and the plugin smoke passes, automated plugin gates (signed TDD/verification/review/approval/acceptance evidence) are adopted for the v0.1.0 release preparation/acceptance/release/tag flow and all subsequent changes, tasks, and releases. If a specific plugin capability is not yet usable in the current environment after task-009, the workflow reports the unavailable capability as a blocker and does not satisfy gates for tasks after 009 or the v0.1.0 release PR with unsigned bootstrap evidence; signed evidence must be produced through an available path before proceeding.
- **Artifact status and historical approvals**: derived artifact status projections (§3) and `Reconciler` honor the same pinned historical bootstrap approvals (requirements r5, architecture r7) and tasks 001-009 bootstrap records as gates, with no new unsigned allowlist entries; they never rewrite historical artifact files; requirements r5 and architecture r7 remain byte-for-byte pinned with their approval hashes and historical `Status:` lines are ignored by gates. Planning revisions after r9 use the same immutable-heading plus derived-state rule.
- Task-001 bootstraps `.loom/config.json` with staged checks (baseline smoke until task-009), shared changelog renderer, test directories, and documentation; its own tests are committed before implementation and verified manually; its PR requires fresh-context independent review.
