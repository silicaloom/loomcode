import {
  DOMAINS,
  validateAcceptancePayload,
  validateApprovalPayload,
  validateReviewPayload,
  validateTddGatePayload,
  validateTddRedPayload,
  validateTagPayload,
  validateVerificationPayload,
  validateVersionValidationPayload,
  validateSignedEnvelope,
  verifySignedEnvelope,
} from "../core/evidence.ts";
import { ReconcileError } from "../core/errors.ts";
import { verifyAuthoritativeReviewPost } from "../core/github.ts";
import {
  buildArtifactsStateProjection,
  compareProjection,
  computeNextAction,
  deriveDurableActiveTask,
  extractTaskIdFromBranch,
  parseArtifactSnapshot,
  parseBranchOwnershipProjection,
  evaluatePinnedBootstrapApproval,
  validateCleanupStateProjection,
  type ArtifactsStateProjection,
  type CleanupBlocker,
  type CleanupStateProjection,
  type CleanupTargetState,
  type DurableActiveTask,
  type ParsedArtifact,
  type ProjectionComparison,
} from "../core/status.ts";
import type { ClockPort } from "../ports/clock.ts";
import type { WorktreeInfo } from "../ports/git.ts";
import type { LockPort, LockRecord } from "../ports/lock.ts";
import type { WorkspaceStore } from "../ports/workspace.ts";

const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ARTIFACT_PATH_PATTERNS: RegExp[] = [
  /^\.loom\/requirements\/[^/]+\.md$/,
  /^\.loom\/architecture\/[^/]+\.md$/,
  /^\.loom\/design\/[^/]+\.md$/,
  /^\.loom\/changes\/[^/]+\.md$/,
  /^\.loom\/releases\/v\d+\.\d+\.\d+\/(?:plan|backlog)\.md$/,
  /^\.loom\/tasks\/[^/]+\/task\.md$/,
];

const STATE_ARTIFACTS_PATH = ".loom/evidence/state/artifacts.json";
const STATE_CLEANUP_PATH = ".loom/evidence/state/cleanup.json";
const STATE_BRANCHES_PATH = ".loom/evidence/state/branches.json";

export interface ReconcilerGit {
  run(
    args: string[],
    options?: { cwd?: string },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  fetch(
    repoDir: string,
    options?: { remote?: string },
  ): Promise<{ stdout: string; stderr: string }>;
  worktreeList(repoDir: string): Promise<WorktreeInfo[]>;
  worktreeRemove(
    repoDir: string,
    worktreePath: string,
    options?: { force?: boolean },
  ): Promise<void>;
  revParse(repoDir: string, ref: string): Promise<string>;
  lsRemote(
    repoDir: string,
    pattern?: string,
    options?: { remote?: string; headsOnly?: boolean; tagsOnly?: boolean },
  ): Promise<Array<{ sha: string; ref: string }>>;
  branchDelete(
    repoDir: string,
    name: string,
    options?: { force?: boolean; missingOk?: boolean },
  ): Promise<boolean>;
  remoteBranchDelete(
    repoDir: string,
    branch: string,
    options?: { remote?: string; missingOk?: boolean },
  ): Promise<boolean>;
  isAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean>;
  status?(repoDir: string, options?: { porcelain?: boolean }): Promise<string>;
}

export interface ReconcilerGitHub {
  listPullRequests(filters?: {
    state?: "open" | "closed" | "all";
    base?: string;
    head?: string;
  }): Promise<GitHubPullRequestLike[]>;
  getPullRequestReviews(number: number): Promise<GitHubReviewLike[]>;
  getPullRequestComments(number: number): Promise<GitHubCommentLike[]>;
  getMergeState(number: number): Promise<Record<string, unknown>>;
  listTags(): Promise<GitHubTagLike[]>;
}

interface GitHubPullRequestLike {
  number: number;
  title?: string;
  body?: string;
  state: string;
  draft?: boolean;
  merged: boolean;
  mergedAt?: string | null;
  mergeCommitSha?: string | null;
  baseBranch: string;
  baseSha?: string;
  headBranch: string;
  headSha: string;
  authorLogin?: string;
  htmlUrl?: string;
  mergeable?: boolean;
  mergeableState?: string;
}

interface GitHubReviewLike {
  id: string;
  body: string;
  state?: string;
  commitSha?: string | null;
  authorLogin?: string | null;
  submittedAt?: string | null;
}

interface GitHubCommentLike {
  id: string;
  body: string;
  authorLogin?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

interface GitHubTagLike {
  name: string;
  commitSha: string;
  annotated?: boolean;
  message?: string | null;
  tagObjectSha?: string | null;
}

export interface ReconcilerKeys {
  verifyPlugin(domain: string, payload: unknown, signature: string, fingerprint: string): boolean;
  verifyDeveloper(
    domain: string,
    payload: unknown,
    signature: string,
    fingerprint: string,
  ): boolean;
}

export interface ReconcilerOptions {
  repoDir: string;
  workspace: WorkspaceStore;
  git: ReconcilerGit;
  github?: ReconcilerGitHub;
  keys?: ReconcilerKeys;
  lock?: Pick<LockPort, "recoverStale">;
  repository?: string;
  remote?: string;
  writeState?: boolean;
  fetchRemote?: boolean;
  artifactPaths?: string[];
  clock?: ClockPort;
}

export interface ReconcileBlocker {
  code: string;
  message: string;
  path: string;
  nextAction: string;
  context?: Record<string, unknown>;
}

export interface ReconciledReview {
  path: string;
  prNumber: number;
  round: number;
  matched: boolean;
  reason?: string;
  verdict?: string;
  headCommitSha?: string;
  subjectTreeSha?: string;
  githubReviewId?: string;
  githubCommentId?: string;
  githubMarker?: string;
  reviewedAt?: string;
}

export interface ReconcileReport {
  fetched: boolean;
  artifacts: ArtifactsStateProjection;
  cleanup: CleanupStateProjection;
  activeTask: DurableActiveTask | null;
  cleanupPending: boolean;
  projections: {
    artifacts: ProjectionComparison;
    cleanup: ProjectionComparison;
  };
  staleEvidence: Array<{ path: string; reason: string }>;
  verifiedEvidence: Record<string, string[]>;
  reconciled: {
    pullRequests: Array<Record<string, unknown>>;
    reviews: ReconciledReview[];
    tags: GitHubTagLike[];
  };
  recovered: {
    staleLock: LockRecord | null;
    cleanedTargets: string[];
    pendingCleanup: string[];
  };
  blockers: ReconcileBlocker[];
  resumed: {
    activeTask: DurableActiveTask | null;
    existingPullRequests: number[];
    existingReviews: string[];
    existingMerges: number[];
    existingTags: string[];
  };
  rebuilt: {
    artifacts: boolean;
    cleanup: boolean;
  };
}

export interface ReconcilerStatus {
  category: string;
  activeTask: DurableActiveTask | null;
  artifacts: ArtifactsStateProjection;
  cleanup: CleanupStateProjection;
  cleanupPending: boolean;
  blockers: ReconcileBlocker[];
  staleEvidence: Array<{ path: string; reason: string }>;
  nextAction: string;
}

function invalid(message: string, path: string): ReconcileError {
  return new ReconcileError(message, {
    code: "RECONCILE_INVALID",
    path,
    nextAction: "Provide valid reconciliation dependencies and retry status or resume.",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isGitSha(value: unknown): value is string {
  return typeof value === "string" && GIT_SHA_PATTERN.test(value);
}

function requireFunctions(value: unknown, path: string, names: string[]): void {
  if (!isRecord(value)) {
    throw invalid(`${path} must be an object`, path);
  }
  for (const name of names) {
    if (typeof value[name] !== "function") {
      throw invalid(`${path}.${name} must be a function`, `${path}.${name}`);
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function blocker(
  code: string,
  path: string,
  message: string,
  nextAction: string,
): ReconcileBlocker {
  return { code, path, message, nextAction };
}

function isArtifactPath(path: string): boolean {
  return ARTIFACT_PATH_PATTERNS.some((pattern) => pattern.test(path));
}

function bootstrapTaskNumber(taskId: string | null): number | null {
  if (taskId === null) {
    return null;
  }
  const match = /^(?:req|arch|plan|task)-(\d{3})$/.exec(taskId);
  if (!match) {
    return null;
  }
  const value = Number(match[1]);
  return value >= 1 && value <= 9 ? value : null;
}

const DOMAIN_VALIDATORS: Record<string, ((payload: unknown) => void) | undefined> = {
  [DOMAINS.developerApproval]: validateApprovalPayload,
  [DOMAINS.developerAcceptance]: validateAcceptancePayload,
  [DOMAINS.pluginReview]: validateReviewPayload,
  [DOMAINS.pluginVerification]: validateVerificationPayload,
  [DOMAINS.pluginTddRed]: validateTddRedPayload,
  [DOMAINS.pluginTddGate]: validateTddGatePayload,
  [DOMAINS.pluginVersionValidation]: validateVersionValidationPayload,
  [DOMAINS.pluginTag]: validateTagPayload,
};

interface ExpectedEvidenceDomain {
  domain: string;
  signerKind: "developer" | "plugin";
  kind: "approval" | "acceptance" | "review" | "verification" | "tdd" | "tag" | "other";
}

function expectedEvidence(path: string): ExpectedEvidenceDomain | null {
  if (path.startsWith(".loom/evidence/approvals/")) {
    return { domain: DOMAINS.developerApproval, signerKind: "developer", kind: "approval" };
  }
  if (path.startsWith(".loom/evidence/acceptance/")) {
    return { domain: DOMAINS.developerAcceptance, signerKind: "developer", kind: "acceptance" };
  }
  if (path.startsWith(".loom/evidence/reviews/")) {
    return { domain: DOMAINS.pluginReview, signerKind: "plugin", kind: "review" };
  }
  if (path.startsWith(".loom/evidence/verification/")) {
    return { domain: DOMAINS.pluginVerification, signerKind: "plugin", kind: "verification" };
  }
  if (path.startsWith(".loom/evidence/tdd/")) {
    return { domain: DOMAINS.pluginTddRed, signerKind: "plugin", kind: "tdd" };
  }
  if (path.startsWith(".loom/evidence/tags/")) {
    return { domain: DOMAINS.pluginTag, signerKind: "plugin", kind: "tag" };
  }
  if (path.startsWith(".loom/evidence/version/")) {
    return { domain: DOMAINS.pluginVersionValidation, signerKind: "plugin", kind: "other" };
  }
  return null;
}

interface VerifiedRecord {
  path: string;
  domain: string;
  payload: Record<string, unknown>;
}

export class Reconciler {
  readonly #repoDir: string;
  readonly #workspace: WorkspaceStore;
  readonly #git: ReconcilerGit;
  readonly #github?: ReconcilerGitHub;
  readonly #keys?: ReconcilerKeys;
  readonly #lock?: Pick<LockPort, "recoverStale">;
  readonly #repository: string;
  readonly #remote: string;
  readonly #writeState: boolean;
  readonly #fetchRemote: boolean;
  readonly #artifactPaths?: string[];

  constructor(options: ReconcilerOptions) {
    if (!isRecord(options)) {
      throw invalid("Reconciler options are required", "reconciler.options");
    }
    const allowed = new Set([
      "repoDir",
      "workspace",
      "git",
      "github",
      "keys",
      "lock",
      "repository",
      "remote",
      "writeState",
      "fetchRemote",
      "artifactPaths",
      "clock",
    ]);
    for (const key of Object.keys(options)) {
      if (!allowed.has(key)) {
        throw invalid(`Unsupported reconciler option ${key}`, `reconciler.${key}`);
      }
    }
    if (!isNonEmptyString(options.repoDir)) {
      throw invalid("repoDir must be a non-empty path", "reconciler.repoDir");
    }
    requireFunctions(options.workspace, "reconciler.workspace", [
      "readFile",
      "writeFile",
      "exists",
      "listEvidence",
    ]);
    requireFunctions(options.git, "reconciler.git", [
      "run",
      "fetch",
      "worktreeList",
      "revParse",
      "lsRemote",
      "branchDelete",
      "remoteBranchDelete",
      "worktreeRemove",
      "isAncestor",
    ]);
    if (options.github !== undefined) {
      requireFunctions(options.github, "reconciler.github", [
        "listPullRequests",
        "getPullRequestReviews",
        "getPullRequestComments",
        "getMergeState",
        "listTags",
      ]);
    }
    if (options.keys !== undefined) {
      requireFunctions(options.keys, "reconciler.keys", ["verifyPlugin", "verifyDeveloper"]);
    }
    if (options.lock !== undefined) {
      requireFunctions(options.lock, "reconciler.lock", ["recoverStale"]);
    }
    if (options.remote !== undefined && !isNonEmptyString(options.remote)) {
      throw invalid("remote must be a non-empty string", "reconciler.remote");
    }
    if (
      options.repository !== undefined &&
      (typeof options.repository !== "string" || !REPOSITORY_PATTERN.test(options.repository))
    ) {
      throw invalid("repository must match owner/name", "reconciler.repository");
    }
    if (options.writeState !== undefined && typeof options.writeState !== "boolean") {
      throw invalid("writeState must be a boolean", "reconciler.writeState");
    }
    if (options.fetchRemote !== undefined && typeof options.fetchRemote !== "boolean") {
      throw invalid("fetchRemote must be a boolean", "reconciler.fetchRemote");
    }
    if (options.artifactPaths !== undefined) {
      if (
        !Array.isArray(options.artifactPaths) ||
        options.artifactPaths.length === 0 ||
        options.artifactPaths.some((path) => !isNonEmptyString(path))
      ) {
        throw invalid(
          "artifactPaths must be a non-empty array of relative paths",
          "reconciler.artifactPaths",
        );
      }
    }
    if (options.clock !== undefined) {
      requireFunctions(options.clock, "reconciler.clock", ["now"]);
    }
    this.#repoDir = options.repoDir;
    this.#workspace = options.workspace;
    this.#git = options.git;
    this.#github = options.github;
    this.#keys = options.keys;
    this.#lock = options.lock;
    this.#repository = options.repository ?? "silicaloom/loomcode";
    this.#remote = options.remote ?? "origin";
    this.#writeState = options.writeState ?? false;
    this.#fetchRemote = options.fetchRemote ?? true;
    this.#artifactPaths = options.artifactPaths ? [...options.artifactPaths] : undefined;
  }

  async reconcile(_options?: Record<string, unknown>): Promise<ReconcileReport> {
    return this.#run(this.#writeState);
  }

  async resume(options?: Record<string, unknown>): Promise<ReconcileReport> {
    return this.reconcile(options);
  }

  async status(): Promise<ReconcilerStatus> {
    const report = await this.#run(false);
    const action = computeNextAction({
      blockers: report.blockers,
      cleanupPending: report.cleanupPending,
      activeTask: report.activeTask,
      projections: [report.projections.artifacts, report.projections.cleanup],
    });
    return {
      category: action.category,
      activeTask: report.activeTask,
      artifacts: report.artifacts,
      cleanup: report.cleanup,
      cleanupPending: report.cleanupPending,
      blockers: report.blockers,
      staleEvidence: report.staleEvidence,
      nextAction: action.nextAction,
    };
  }

  async deriveActiveTask(): Promise<DurableActiveTask | null> {
    const report = await this.#run(false);
    return report.activeTask;
  }

  async #run(writeState: boolean): Promise<ReconcileReport> {
    const blockers: ReconcileBlocker[] = [];
    const staleEvidence: Array<{ path: string; reason: string }> = [];
    const verifiedEvidence: Record<string, string[]> = {};
    for (const domain of Object.values(DOMAINS)) {
      verifiedEvidence[domain] = [];
    }
    const cleanedTargets: string[] = [];
    const pendingCleanup: string[] = [];
    const reconciled: ReconcileReport["reconciled"] = {
      pullRequests: [],
      reviews: [],
      tags: [],
    };

    let fetched = false;
    if (this.#fetchRemote) {
      try {
        await this.#git.fetch(this.#repoDir, { remote: this.#remote });
        fetched = true;
      } catch (error) {
        blockers.push(
          blocker(
            "REMOTE_FETCH_FAILED",
            "git.fetch",
            `Remote fetch failed: ${errorMessage(error)}`,
            "Check Git remote connectivity and fetch remote refs before reconciling.",
          ),
        );
      }
    }

    let staleLock: LockRecord | null = null;
    if (this.#lock) {
      try {
        staleLock = await this.#lock.recoverStale();
      } catch (error) {
        blockers.push(
          blocker(
            "LOCK_RECOVERY_FAILED",
            "lock.recoverStale",
            `Stale lock recovery failed: ${errorMessage(error)}`,
            "Inspect the project lock directory and retry resume.",
          ),
        );
      }
    }

    let pullRequests: GitHubPullRequestLike[] = [];
    let tags: GitHubTagLike[] = [];
    if (this.#github) {
      try {
        pullRequests = await this.#github.listPullRequests({ state: "all" });
        tags = await this.#github.listTags();
      } catch (error) {
        blockers.push(
          blocker(
            "GITHUB_STATE_UNAVAILABLE",
            "github.state",
            `Unable to read authoritative GitHub state: ${errorMessage(error)}`,
            "Check GitHub authentication and repository access, then retry resume.",
          ),
        );
      }
    }
    pullRequests = [...pullRequests].sort((left, right) => left.number - right.number);
    tags = [...tags].sort((left, right) => left.name.localeCompare(right.name));
    reconciled.pullRequests = pullRequests.map((pull) => ({
      number: pull.number,
      title: pull.title ?? "",
      state: pull.state,
      draft: pull.draft === true,
      merged: pull.merged === true,
      mergedAt: pull.mergedAt ?? null,
      mergeCommitSha: pull.mergeCommitSha ?? null,
      baseBranch: pull.baseBranch,
      baseSha: pull.baseSha ?? "",
      headBranch: pull.headBranch,
      headSha: pull.headSha,
      htmlUrl: pull.htmlUrl ?? "",
    }));
    reconciled.tags = tags.map((tag) => ({ ...tag }));

    // Artifact discovery and parsing.
    const artifactContents = new Map<string, string>();
    const artifacts: ParsedArtifact[] = [];
    let discoveredPaths: string[] = [];
    if (this.#artifactPaths) {
      discoveredPaths = [...this.#artifactPaths];
    } else {
      try {
        const result = await this.#git.run(["ls-files", "-z"], { cwd: this.#repoDir });
        discoveredPaths = result.stdout
          .split("\u0000")
          .filter((path) => path.length > 0 && isArtifactPath(path));
      } catch (error) {
        blockers.push(
          blocker(
            "ARTIFACT_DISCOVERY_FAILED",
            "git.ls-files",
            `Unable to list tracked artifacts: ${errorMessage(error)}`,
            "Verify the Git repository and retry resume.",
          ),
        );
      }
    }
    for (const path of discoveredPaths) {
      let content: string;
      try {
        content = await this.#workspace.readFile(path);
      } catch (error) {
        blockers.push(
          blocker(
            "ARTIFACT_INVALID",
            path,
            `Unable to read artifact: ${errorMessage(error)}`,
            "Restore the artifact file and retry resume.",
          ),
        );
        continue;
      }
      try {
        artifacts.push(parseArtifactSnapshot(path, content));
        artifactContents.set(path, content);
      } catch (error) {
        blockers.push(
          blocker(
            "ARTIFACT_INVALID",
            path,
            `Invalid artifact snapshot: ${errorMessage(error)}`,
            "Fix the artifact headers and retry resume.",
          ),
        );
      }
    }
    const artifactByPath = new Map(artifacts.map((artifact) => [artifact.path, artifact]));

    // Branch ownership projection.
    let ownershipRecords: Array<Record<string, unknown>> = [];
    if (await this.#workspace.exists(STATE_BRANCHES_PATH)) {
      try {
        const text = await this.#workspace.readFile(STATE_BRANCHES_PATH);
        const parsed = JSON.parse(text) as unknown;
        const projection = parseBranchOwnershipProjection(parsed);
        ownershipRecords = projection.branches as Array<Record<string, unknown>>;
      } catch (error) {
        blockers.push(
          blocker(
            "BRANCH_STATE_INVALID",
            STATE_BRANCHES_PATH,
            `Invalid branch ownership projection: ${errorMessage(error)}`,
            "Repair or rebuild the branch ownership projection and retry resume.",
          ),
        );
      }
    }

    const evidencePaths = await this.#workspace.listEvidence();
    const bootstrapApprovals: Array<{ path: string; content: string }> = [];
    const approvals: VerifiedRecord[] = [];
    const acceptances: VerifiedRecord[] = [];
    const verifications: Array<VerifiedRecord & { artifactPaths: string[] }> = [];
    const signedReviews: Array<VerifiedRecord & { artifactPaths: string[] }> = [];
    const bootstrapTdd = new Map<string, string>();
    const bootstrapVerification = new Map<string, string>();
    const bootstrapReviews = new Map<number, { path: string; round: number; verdict: string }>();

    for (const path of evidencePaths) {
      if (path.startsWith(".loom/evidence/state/")) {
        continue;
      }
      let content: string;
      try {
        content = await this.#workspace.readFile(path);
      } catch (error) {
        const reason = `Unable to read evidence file: ${errorMessage(error)}`;
        staleEvidence.push({ path, reason });
        blockers.push(
          blocker(
            "EVIDENCE_INVALID",
            path,
            reason,
            "Restore or regenerate the evidence record and retry resume.",
          ),
        );
        continue;
      }

      if (path.startsWith(".loom/evidence/approvals/") && path.endsWith(".md")) {
        const parsed = evaluatePinnedBootstrapApproval(path, content, null);
        const recordPath = parsed.record?.artifact;
        const artifact = recordPath ? (artifactByPath.get(recordPath) ?? null) : null;
        const evaluated = evaluatePinnedBootstrapApproval(path, content, artifact);
        if (evaluated.accepted) {
          bootstrapApprovals.push({ path, content });
        } else {
          const reason = evaluated.reason ?? `Unsigned or invalid bootstrap approval: ${path}`;
          staleEvidence.push({ path, reason });
          blockers.push(
            blocker(
              "EVIDENCE_INVALID",
              path,
              reason,
              "Replace unsigned bootstrap approval evidence with a pinned record or signed developer approval.",
            ),
          );
        }
        continue;
      }

      if (path.endsWith(".md")) {
        const tddMatch = /^\.loom\/evidence\/(tdd|verification)\/(task-\d{3})-bootstrap\.md$/.exec(
          path,
        );
        if (tddMatch) {
          const taskId = tddMatch[2];
          if (bootstrapTaskNumber(taskId) === null) {
            const reason = `Unsigned bootstrap evidence is not allowed beyond task-009: ${path}`;
            staleEvidence.push({ path, reason });
            blockers.push(
              blocker(
                "BOOTSTRAP_NOT_ALLOWED",
                path,
                reason,
                "Use signed plugin evidence for tasks after task-009.",
              ),
            );
            blockers.push(
              blocker(
                "EVIDENCE_INVALID",
                path,
                reason,
                "Replace unsigned late bootstrap evidence with signed plugin evidence.",
              ),
            );
          } else if (tddMatch[1] === "tdd") {
            bootstrapTdd.set(taskId, path);
          } else {
            bootstrapVerification.set(taskId, path);
          }
          continue;
        }
        const reviewMatch = /^\.loom\/evidence\/reviews\/pr-(\d+)-r(\d+)\.md$/.exec(path);
        if (reviewMatch) {
          const prNumber = Number(reviewMatch[1]);
          const round = Number(reviewMatch[2]);
          const pull = pullRequests.find((candidate) => candidate.number === prNumber);
          const taskId = pull ? extractTaskIdFromBranch(pull.headBranch) : null;
          const allowed = pull !== undefined && bootstrapTaskNumber(taskId) !== null;
          if (!allowed) {
            const reason = `Unsigned bootstrap review evidence is not allowed for PR #${prNumber} beyond task-009: ${path}`;
            staleEvidence.push({ path, reason });
            blockers.push(
              blocker(
                "BOOTSTRAP_NOT_ALLOWED",
                path,
                reason,
                "Use signed plugin review evidence for PRs after task-009.",
              ),
            );
            blockers.push(
              blocker(
                "EVIDENCE_INVALID",
                path,
                reason,
                "Replace unsigned late bootstrap review evidence with signed plugin evidence.",
              ),
            );
            continue;
          }
          const verdictMatch = /^- Verdict: `([A-Z_]+)`/m.exec(content);
          const verdict = verdictMatch?.[1] === "APPROVED" ? "approved" : "changes_requested";
          const existing = bootstrapReviews.get(prNumber);
          if (!existing || round > existing.round) {
            bootstrapReviews.set(prNumber, { path, round, verdict });
          }
          continue;
        }
        const reason = `Unsupported unsigned bootstrap evidence file: ${path}`;
        staleEvidence.push({ path, reason });
        blockers.push(
          blocker(
            "EVIDENCE_INVALID",
            path,
            reason,
            "Use signed plugin or developer evidence for this record.",
          ),
        );
        continue;
      }

      if (!path.endsWith(".json")) {
        continue;
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(content) as unknown;
      } catch (error) {
        const reason = `Invalid JSON evidence: ${errorMessage(error)}`;
        staleEvidence.push({ path, reason });
        blockers.push(
          blocker(
            "EVIDENCE_INVALID",
            path,
            reason,
            "Regenerate the evidence record with valid JSON and a valid signature.",
          ),
        );
        continue;
      }

      const expected = expectedEvidence(path);
      if (!expected) {
        const reason = `Unsupported evidence path: ${path}`;
        staleEvidence.push({ path, reason });
        blockers.push(
          blocker(
            "EVIDENCE_INVALID",
            path,
            reason,
            "Move evidence to a supported .loom/evidence directory and re-sign it.",
          ),
        );
        continue;
      }

      let domain = expected.domain;
      const signerKind = expected.signerKind;
      if (
        expected.kind === "tdd" &&
        isRecord(parsedJson) &&
        typeof parsedJson.domain === "string"
      ) {
        if (parsedJson.domain === DOMAINS.pluginTddRed) {
          domain = DOMAINS.pluginTddRed;
        } else if (parsedJson.domain === DOMAINS.pluginTddGate) {
          domain = DOMAINS.pluginTddGate;
        } else if (parsedJson.domain === DOMAINS.pluginVerification) {
          domain = DOMAINS.pluginVerification;
        }
      }
      const validator = DOMAIN_VALIDATORS[domain];
      try {
        validateSignedEnvelope(parsedJson, {
          domain,
          signerKind,
          validatePayload: validator,
        });
      } catch (error) {
        const reason = `Invalid signed evidence envelope: ${errorMessage(error)}`;
        staleEvidence.push({ path, reason });
        blockers.push(
          blocker(
            "EVIDENCE_INVALID",
            path,
            reason,
            "Regenerate the evidence record with valid payload and signature.",
          ),
        );
        continue;
      }

      if (!this.#keys) {
        const reason = `No key provider is configured to verify the signature for ${path}`;
        staleEvidence.push({ path, reason });
        blockers.push(
          blocker(
            "EVIDENCE_INVALID",
            path,
            reason,
            "Configure trusted plugin and developer keys before reconciling signed evidence.",
          ),
        );
        continue;
      }

      let verified;
      try {
        const keys = this.#keys;
        verified = verifySignedEnvelope(
          parsedJson,
          (candidateDomain, payload, signature, fingerprint) =>
            signerKind === "developer"
              ? keys.verifyDeveloper(candidateDomain, payload, signature, fingerprint)
              : keys.verifyPlugin(candidateDomain, payload, signature, fingerprint),
          { domain, signerKind, validatePayload: validator },
        );
      } catch (error) {
        const reason = `Signature verification failed: ${errorMessage(error)}`;
        staleEvidence.push({ path, reason });
        blockers.push(
          blocker(
            "EVIDENCE_INVALID",
            path,
            reason,
            "Restore the signed evidence or regenerate it with trusted keys.",
          ),
        );
        continue;
      }
      const payload = verified.payload as Record<string, unknown>;
      verifiedEvidence[domain] = verifiedEvidence[domain] ?? [];
      verifiedEvidence[domain].push(path);

      if (domain === DOMAINS.developerApproval) {
        approvals.push({ path, domain, payload });
      } else if (domain === DOMAINS.developerAcceptance) {
        acceptances.push({ path, domain, payload });
      } else if (domain === DOMAINS.pluginReview) {
        const base = typeof payload.baseCommitSha === "string" ? payload.baseCommitSha : "";
        const head = typeof payload.headCommitSha === "string" ? payload.headCommitSha : "";
        const artifactPaths = await this.#diffPaths(base, head);
        signedReviews.push({ path, domain, payload, artifactPaths });
      } else if (domain === DOMAINS.pluginVerification) {
        const base = typeof payload.baseCommitSha === "string" ? payload.baseCommitSha : "";
        const head = typeof payload.commitSha === "string" ? payload.commitSha : "";
        const artifactPaths = await this.#diffPaths(base, head);
        verifications.push({ path, domain, payload, artifactPaths });
      }
    }

    // Authoritative GitHub review reconciliation for verified signed reviews.
    const existingReviews: string[] = [];
    for (const review of signedReviews) {
      const payload = review.payload;
      const prNumber = typeof payload.prNumber === "number" ? payload.prNumber : 0;
      const round = typeof payload.round === "number" ? payload.round : 0;
      const marker = typeof payload.githubMarker === "string" ? payload.githubMarker : "";
      const headCommitSha = typeof payload.headCommitSha === "string" ? payload.headCommitSha : "";
      const bodyDigest = typeof payload.bodyDigest === "string" ? payload.bodyDigest : "";
      const githubReviewId =
        typeof payload.githubReviewId === "string" ? payload.githubReviewId : "";
      const githubCommentId =
        typeof payload.githubCommentId === "string" ? payload.githubCommentId : "";
      if (!this.#github) {
        const reason = "GitHub authoritative review state is unavailable for reconciliation";
        staleEvidence.push({ path: review.path, reason });
        blockers.push(
          blocker(
            "REVIEW_RECONCILIATION_FAILED",
            review.path,
            reason,
            "Provide an authenticated GitHub gateway and retry resume.",
          ),
        );
        reconciled.reviews.push({
          path: review.path,
          prNumber,
          round,
          matched: false,
          reason,
        });
        continue;
      }
      try {
        const [reviews, comments] = await Promise.all([
          this.#github.getPullRequestReviews(prNumber),
          this.#github.getPullRequestComments(prNumber),
        ]);
        verifyAuthoritativeReviewPost(
          {
            marker,
            commitSha: headCommitSha,
            bodyDigest,
            reviewId: githubReviewId,
            commentId: githubCommentId,
          },
          {
            reviews: reviews.map((entry) => ({
              id: entry.id,
              body: entry.body,
              commitSha: entry.commitSha ?? null,
            })),
            comments: comments.map((entry) => ({ id: entry.id, body: entry.body })),
          },
        );
        reconciled.reviews.push({
          path: review.path,
          prNumber,
          round,
          matched: true,
          verdict: typeof payload.verdict === "string" ? payload.verdict : "",
          headCommitSha,
          subjectTreeSha: typeof payload.subjectTreeSha === "string" ? payload.subjectTreeSha : "",
          githubReviewId,
          githubCommentId,
          githubMarker: marker,
          reviewedAt: typeof payload.reviewedAt === "string" ? payload.reviewedAt : "",
        });
        existingReviews.push(review.path);
      } catch (error) {
        const reason = `Authoritative GitHub review reconciliation failed: ${errorMessage(error)}`;
        staleEvidence.push({ path: review.path, reason });
        blockers.push(
          blocker(
            "REVIEW_RECONCILIATION_FAILED",
            review.path,
            reason,
            "Inspect the GitHub review and comment records, resolve the mismatch, and retry resume.",
          ),
        );
        reconciled.reviews.push({
          path: review.path,
          prNumber,
          round,
          matched: false,
          reason,
        });
      }
    }

    // Local branches and worktrees.
    let localBranches: string[] = [];
    try {
      const result = await this.#git.run(
        ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        { cwd: this.#repoDir },
      );
      localBranches = result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    } catch (error) {
      blockers.push(
        blocker(
          "BRANCH_STATE_INVALID",
          "git.for-each-ref",
          `Unable to list local branches: ${errorMessage(error)}`,
          "Verify the Git repository and retry resume.",
        ),
      );
    }
    let worktrees: WorktreeInfo[] = [];
    try {
      worktrees = await this.#git.worktreeList(this.#repoDir);
    } catch (error) {
      blockers.push(
        blocker(
          "WORKTREE_STATE_INVALID",
          "git.worktree-list",
          `Unable to list worktrees: ${errorMessage(error)}`,
          "Verify the Git repository worktrees and retry resume.",
        ),
      );
    }
    const worktreesByBranch = new Map<string, WorktreeInfo[]>();
    for (const worktree of worktrees) {
      if (!worktree.branch) {
        continue;
      }
      const list = worktreesByBranch.get(worktree.branch) ?? [];
      list.push(worktree);
      worktreesByBranch.set(worktree.branch, list);
    }

    // Cleanup targets for merged task and release branches.
    const cleanupTargets: CleanupTargetState[] = [];
    for (const pull of pullRequests) {
      if (pull.merged !== true) {
        continue;
      }
      const branch = pull.headBranch;
      const isTaskBranch = branch.startsWith("task/");
      const isReleaseBranch = branch.startsWith("release/");
      if (!isTaskBranch && !isReleaseBranch) {
        continue;
      }
      const branchWorktrees = worktreesByBranch.get(branch) ?? [];
      const localExists = localBranches.includes(branch);
      let remoteEntries: Array<{ sha: string; ref: string }> = [];
      try {
        remoteEntries = await this.#git.lsRemote(this.#repoDir, `refs/heads/${branch}`, {
          remote: this.#remote,
          headsOnly: true,
        });
      } catch (error) {
        blockers.push(
          blocker(
            "BRANCH_STATE_INVALID",
            branch,
            `Unable to inspect remote branch ${branch}: ${errorMessage(error)}`,
            "Check remote connectivity and retry resume.",
          ),
        );
      }
      const remoteEntry = remoteEntries.find((entry) => entry.ref === `refs/heads/${branch}`);
      const remoteExists = remoteEntry !== undefined;
      if (!localExists && !remoteExists && branchWorktrees.length === 0) {
        continue;
      }
      const ownership = ownershipRecords.find(
        (record) =>
          record.repository === this.#repository &&
          record.branch === branch &&
          record.remote === this.#remote,
      );
      const reviewedHeadCommit =
        ownership && isGitSha(ownership.reviewedHeadCommit)
          ? ownership.reviewedHeadCommit
          : isGitSha(pull.headSha)
            ? pull.headSha
            : "0".repeat(40);
      const targetBlockers: CleanupBlocker[] = [];
      const pushBlocker = (entry: CleanupBlocker): void => {
        targetBlockers.push(entry);
      };

      if (!ownership) {
        pushBlocker({
          code: "BRANCH_UNOWNED",
          message: `Branch ${branch} has no matching branch ownership record for ${this.#repository}.`,
          path: branch,
          nextAction:
            "Verify branch ownership, record the ownership projection, and retry resume cleanup.",
        });
      } else {
        if (localExists) {
          let localHead: string | null;
          try {
            localHead = await this.#git.revParse(this.#repoDir, `refs/heads/${branch}`);
          } catch {
            localHead = null;
          }
          if (localHead !== null && localHead !== reviewedHeadCommit) {
            pushBlocker({
              code: "BRANCH_ADVANCED",
              message: `Branch ${branch} advanced to ${localHead} after reviewed head ${reviewedHeadCommit}.`,
              path: branch,
              nextAction:
                "Inspect commits added after review, reconcile or preserve them, then retry resume cleanup.",
            });
          }
        }
        if (remoteExists && remoteEntry && remoteEntry.sha !== reviewedHeadCommit) {
          if (!targetBlockers.some((entry) => entry.code === "BRANCH_ADVANCED")) {
            pushBlocker({
              code: "BRANCH_ADVANCED",
              message: `Remote branch ${branch} advanced to ${remoteEntry.sha} after reviewed head ${reviewedHeadCommit}.`,
              path: branch,
              nextAction:
                "Inspect remote commits added after review, reconcile or preserve them, then retry resume cleanup.",
            });
          }
        }
        if (isReleaseBranch) {
          const version = branch.slice("release/".length);
          const tag = tags.find((entry) => entry.name === version);
          if (!tag) {
            pushBlocker({
              code: "RELEASE_TAG_MISSING",
              message: `Release branch ${branch} cannot be deleted before tag ${version} exists.`,
              path: branch,
              nextAction: "Complete release tagging and retry resume cleanup.",
            });
          } else if (
            typeof pull.mergeCommitSha === "string" &&
            tag.commitSha !== pull.mergeCommitSha
          ) {
            pushBlocker({
              code: "RELEASE_TAG_MISMATCH",
              message: `Tag ${version} points to ${tag.commitSha}, not merged release commit ${pull.mergeCommitSha}.`,
              path: branch,
              nextAction: "Resolve the release tag mismatch and retry resume cleanup.",
            });
          }
        }
        for (const worktree of branchWorktrees) {
          if (worktree.path === this.#repoDir) {
            pushBlocker({
              code: "BRANCH_CHECKED_OUT",
              message: `Branch ${branch} is checked out in the canonical repository checkout ${worktree.path}.`,
              path: worktree.path,
              nextAction:
                "Check out another branch in the canonical checkout and retry resume cleanup.",
            });
            continue;
          }
          let dirty = false;
          if (this.#git.status) {
            try {
              dirty = (await this.#git.status(worktree.path)).trim().length > 0;
            } catch {
              dirty = false;
            }
          }
          if (dirty) {
            pushBlocker({
              code: "WORKTREE_DIRTY",
              message: `Worktree ${worktree.path} for ${branch} has uncommitted changes.`,
              path: worktree.path,
              nextAction:
                "Commit, stash, or discard the dirty worktree changes, then retry resume cleanup.",
            });
          }
        }
      }

      const target: CleanupTargetState = {
        repository: this.#repository,
        branch,
        remote: this.#remote,
        mergedPrNumber: pull.number,
        reviewedHeadCommit,
        worktreePaths: branchWorktrees.map((worktree) => worktree.path),
        cleanupStatus: "blocked",
        blockers: targetBlockers,
      };
      if (ownership && typeof ownership.taskId === "string") {
        target.taskId = ownership.taskId;
      } else {
        const extracted = extractTaskIdFromBranch(branch);
        if (extracted !== null) {
          target.taskId = extracted;
        }
      }
      if (ownership && typeof ownership.ownerRole === "string") {
        target.ownerRole = ownership.ownerRole;
      }

      if (targetBlockers.length > 0) {
        target.cleanupStatus = "blocked";
        pendingCleanup.push(branch);
        cleanupTargets.push(target);
        continue;
      }

      let cleaned = false;
      for (const worktree of branchWorktrees) {
        if (worktree.path === this.#repoDir) {
          continue;
        }
        try {
          await this.#git.worktreeRemove(this.#repoDir, worktree.path);
          cleaned = true;
        } catch (error) {
          targetBlockers.push({
            code: "WORKTREE_REMOVE_FAILED",
            message: `Unable to remove worktree ${worktree.path}: ${errorMessage(error)}`,
            path: worktree.path,
            nextAction: "Resolve the worktree issue and retry resume cleanup.",
          });
        }
      }
      if (targetBlockers.length === 0 && localExists) {
        try {
          const removed = await this.#git.branchDelete(this.#repoDir, branch, {
            force: true,
            missingOk: true,
          });
          cleaned = cleaned || removed;
        } catch (error) {
          targetBlockers.push({
            code: "BRANCH_DELETE_FAILED",
            message: `Unable to delete local branch ${branch}: ${errorMessage(error)}`,
            path: branch,
            nextAction: "Resolve the local branch cleanup failure and retry resume.",
          });
        }
      }
      if (targetBlockers.length === 0 && remoteExists) {
        try {
          const removed = await this.#git.remoteBranchDelete(this.#repoDir, branch, {
            remote: this.#remote,
            missingOk: true,
          });
          cleaned = cleaned || removed;
        } catch (error) {
          targetBlockers.push({
            code: "REMOTE_BRANCH_DELETE_FAILED",
            message: `Unable to delete remote branch ${branch}: ${errorMessage(error)}`,
            path: branch,
            nextAction: "Resolve the remote branch cleanup failure and retry resume.",
          });
        }
      }
      if (targetBlockers.length > 0) {
        target.cleanupStatus = "blocked";
        target.blockers = targetBlockers;
        pendingCleanup.push(branch);
      } else {
        target.cleanupStatus = "completed";
        target.blockers = [];
        if (cleaned) {
          cleanedTargets.push(branch);
        }
      }
      cleanupTargets.push(target);
    }
    const cleanup: CleanupStateProjection = {
      version: 1,
      pending: cleanupTargets.some((target) => target.cleanupStatus !== "completed"),
      targets: cleanupTargets,
    };

    // Durable active task derivation from evidence, branches, PRs, and cleanup state.
    const taskBranches = localBranches
      .map((branch) => {
        const entry: Record<string, unknown> = { branch };
        const branchWorktrees = worktreesByBranch.get(branch) ?? [];
        if (branchWorktrees.length > 0) {
          entry.worktreePath = branchWorktrees[0].path;
        }
        return entry;
      })
      .filter((entry) => typeof entry.branch === "string" && entry.branch.startsWith("task/"));
    const taskEvidencePaths = evidencePaths.filter(
      (path) =>
        /^\.loom\/evidence\/(?:tdd|verification)\/task-\d{3}-bootstrap\.md$/.test(path) ||
        /^\.loom\/evidence\/verification\/[0-9a-f]{40}-[A-Za-z0-9_-]+\.json$/.test(path),
    );
    const activeTask = deriveDurableActiveTask({
      taskEvidencePaths,
      taskBranches,
      pullRequests: pullRequests.map((pull) => ({
        number: pull.number,
        state: pull.state,
        merged: pull.merged === true,
        headBranch: pull.headBranch,
      })),
      cleanupPending: cleanup.pending,
      cleanupTargets,
    });

    // Build task bootstrap projection records from allowlisted bootstrap markdown.
    const taskBootstrap: Array<Record<string, unknown>> = [];
    const taskIds = new Set<string>([...bootstrapTdd.keys(), ...bootstrapVerification.keys()]);
    for (const taskId of [...taskIds].sort()) {
      const taskArtifact = artifacts.find((artifact) => artifact.taskId === taskId);
      const matchingPulls = pullRequests.filter(
        (pull) =>
          extractTaskIdFromBranch(pull.headBranch) === taskId ||
          (taskArtifact?.branch !== undefined && pull.headBranch === taskArtifact.branch),
      );
      const pull = matchingPulls.find((candidate) => candidate.merged === true) ?? matchingPulls[0];
      const review = pull ? bootstrapReviews.get(pull.number) : undefined;
      const record: Record<string, unknown> = { taskId };
      const tddPath = bootstrapTdd.get(taskId);
      if (tddPath) {
        record.tddPath = tddPath;
      }
      const verificationPath = bootstrapVerification.get(taskId);
      if (verificationPath) {
        record.verificationPath = verificationPath;
      }
      if (review) {
        record.reviewPath = review.path;
        record.reviewVerdict = review.verdict;
      }
      if (pull) {
        record.prNumber = pull.number;
        record.merged = pull.merged === true;
        if (pull.merged === true && typeof pull.mergeCommitSha === "string") {
          record.mergeCommitSha = pull.mergeCommitSha;
        }
      }
      taskBootstrap.push(record);
    }

    const artifactsProjection = buildArtifactsStateProjection({
      artifacts: artifacts.map((artifact) => ({
        path: artifact.path,
        content: artifactContents.get(artifact.path) ?? "",
      })),
      bootstrapApprovals,
      approvals: approvals.map((entry) => ({ path: entry.path, payload: entry.payload })),
      reviews: signedReviews.map((entry) => ({
        path: entry.path,
        authoritative: reconciled.reviews.some(
          (review) => review.path === entry.path && review.matched,
        ),
        artifactPaths: entry.artifactPaths,
        payload: entry.payload,
      })),
      acceptances: acceptances.map((entry) => ({ path: entry.path, payload: entry.payload })),
      verification: verifications.map((entry) => ({
        path: entry.path,
        artifactPaths: entry.artifactPaths,
        payload: entry.payload,
      })),
      taskBootstrap,
      tags: tags.map((tag) => tag.name),
    });

    let storedArtifactsText: string | null = null;
    if (await this.#workspace.exists(STATE_ARTIFACTS_PATH)) {
      try {
        storedArtifactsText = await this.#workspace.readFile(STATE_ARTIFACTS_PATH);
      } catch {
        storedArtifactsText = null;
      }
    }
    let storedCleanupText: string | null = null;
    if (await this.#workspace.exists(STATE_CLEANUP_PATH)) {
      try {
        storedCleanupText = await this.#workspace.readFile(STATE_CLEANUP_PATH);
      } catch {
        storedCleanupText = null;
      }
    }
    const artifactsComparison = compareProjection(artifactsProjection, storedArtifactsText);
    const cleanupComparison = compareProjection(
      cleanup,
      storedCleanupText,
      validateCleanupStateProjection,
    );
    const rebuilt = {
      artifacts: artifactsComparison.status !== "current",
      cleanup: cleanupComparison.status !== "current",
    };
    if (writeState) {
      if (rebuilt.artifacts) {
        await this.#workspace.writeFile(
          STATE_ARTIFACTS_PATH,
          `${JSON.stringify(artifactsProjection, null, 2)}\n`,
        );
      }
      if (rebuilt.cleanup) {
        await this.#workspace.writeFile(
          STATE_CLEANUP_PATH,
          `${JSON.stringify(cleanup, null, 2)}\n`,
        );
      }
    }

    const report: ReconcileReport = {
      fetched,
      artifacts: artifactsProjection,
      cleanup,
      activeTask,
      cleanupPending: cleanup.pending,
      projections: {
        artifacts: artifactsComparison,
        cleanup: cleanupComparison,
      },
      staleEvidence,
      verifiedEvidence,
      reconciled,
      recovered: {
        staleLock,
        cleanedTargets,
        pendingCleanup,
      },
      blockers,
      resumed: {
        activeTask,
        existingPullRequests: pullRequests.map((pull) => pull.number),
        existingReviews,
        existingMerges: pullRequests
          .filter((pull) => pull.merged === true)
          .map((pull) => pull.number),
        existingTags: tags.map((tag) => tag.name),
      },
      rebuilt,
    };
    return report;
  }

  async #diffPaths(baseCommitSha: string, headCommitSha: string): Promise<string[]> {
    if (!isGitSha(baseCommitSha) || !isGitSha(headCommitSha)) {
      return [];
    }
    try {
      const result = await this.#git.run(
        ["diff", "--name-only", `${baseCommitSha}..${headCommitSha}`],
        { cwd: this.#repoDir },
      );
      return result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    } catch {
      return [];
    }
  }
}
