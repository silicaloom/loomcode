import { isDeepStrictEqual } from "node:util";

import { contentSha256 } from "./artifacts.ts";
import { StateError } from "./errors.ts";

export const STATUS_CATEGORIES = ["completed", "pending", "blocked", "stale", "failed"] as const;
export const ARTIFACT_LIFECYCLES = [
  "draft",
  "in_review",
  "changes_requested",
  "approved",
  "reviewed",
  "merged",
  "superseded",
  "accepted",
  "released",
  "blocked",
] as const;

export interface ArtifactIdentity {
  documentId: string;
  revision: number;
  path: string;
  contentSha256: string;
}

export interface ParsedArtifact extends ArtifactIdentity {
  targetRelease?: string;
  taskId?: string;
  branch?: string;
}

export interface BootstrapApprovalRecord {
  path: string;
  artifact: string;
  documentId: string;
  revision: number;
  contentSha256: string;
  artifactCommit: string;
  prNumber: number;
  approver: string;
  timestamp: string;
  decision: string;
}

export const PINNED_BOOTSTRAP_APPROVALS: BootstrapApprovalRecord[] = [
  {
    path: ".loom/evidence/approvals/requirements-r5.md",
    artifact: ".loom/requirements/requirements.md",
    documentId: "requirements",
    revision: 5,
    contentSha256: "21e6487d7541159f0789698f94a35a3ecaa2b8a1aeb542dde6f4aa4b7a373597",
    artifactCommit: "9dc9b8c",
    prNumber: 1,
    approver: "codingpotato",
    timestamp: "2026-12-19T07:29:45Z",
    decision: "APPROVED",
  },
  {
    path: ".loom/evidence/approvals/architecture-r7.md",
    artifact: ".loom/architecture/architecture.md",
    documentId: "architecture",
    revision: 7,
    contentSha256: "b19a573eca3d02eb75e5047c1cefabd7e137fc6727acf2687f15e9929047f1b6",
    artifactCommit: "4f2810d",
    prNumber: 2,
    approver: "codingpotato",
    timestamp: "2026-12-19T08:36:10Z",
    decision: "APPROVED",
  },
];

export interface ArtifactProvenance {
  approvals: string[];
  reviews: string[];
  verification: string[];
  acceptance: string[];
  tdd: string[];
  commits: string[];
  pullRequests: number[];
  tags: string[];
}

export interface ArtifactStateEntry {
  key: ArtifactIdentity;
  lifecycle: string;
  category: string;
  supersededBy?: ArtifactIdentity;
  provenance: ArtifactProvenance;
}

export interface ArtifactsStateProjection {
  version: 1;
  artifacts: ArtifactStateEntry[];
}

export interface CleanupBlocker {
  code: string;
  message: string;
  path?: string;
  nextAction: string;
}

export interface CleanupTargetState {
  repository: string;
  branch: string;
  remote: string;
  mergedPrNumber: number;
  reviewedHeadCommit: string;
  worktreePaths: string[];
  cleanupStatus: "completed" | "pending" | "blocked";
  blockers: CleanupBlocker[];
  taskId?: string;
  ownerRole?: string;
}

export interface CleanupStateProjection {
  version: 1;
  pending: boolean;
  targets: CleanupTargetState[];
}

export interface ProjectionComparison {
  status: "current" | "missing" | "drifted" | "tampered";
  reason?: string;
}

export interface DurableActiveTask {
  taskId: string;
  state: "active" | "cleanup-pending";
  stale: boolean;
  branch?: string;
  worktreePath?: string;
  prNumber?: number;
  reason?: string;
}

export interface NextActionInput {
  blockers: Array<{ code: string; message: string; nextAction?: string }>;
  cleanupPending: boolean;
  activeTask: DurableActiveTask | null;
  projections?: Array<{ status: string }>;
}

export interface NextActionResult {
  category: string;
  nextAction: string;
}

const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const SHORT_SHA_PATTERN = /^[0-9a-f]{7,40}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const RELEASE_PATTERN = /^v\d+\.\d+\.\d+$/;

function stateError(path: string, message: string, nextAction?: string): StateError {
  return new StateError(message, {
    path,
    nextAction:
      nextAction ??
      "Fix artifact metadata or rebuild the derived state projection from authoritative evidence.",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw stateError(path, `${path} must be an object`);
  }
  return value;
}

function expectExactKeys(
  value: Record<string, unknown>,
  path: string,
  required: string[],
  optional: string[] = [],
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw stateError(`${path}.${key}`, `${path} has unsupported field ${key}`);
    }
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw stateError(`${path}.${key}`, `${path} is missing required field ${key}`);
    }
  }
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw stateError(path, `${path} must be a non-empty string`);
  }
  return value;
}

function expectPattern(value: unknown, path: string, pattern: RegExp, message: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw stateError(path, `${path} ${message}`);
  }
  return value;
}

function expectPositiveInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw stateError(path, `${path} must be a positive integer`);
  }
  return value;
}

function expectTimestamp(value: unknown, path: string): string {
  if (
    typeof value !== "string" ||
    !TIMESTAMP_PATTERN.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw stateError(path, `${path} must be an ISO-8601 UTC timestamp`);
  }
  return value;
}

function emptyProvenance(): ArtifactProvenance {
  return {
    approvals: [],
    reviews: [],
    verification: [],
    acceptance: [],
    tdd: [],
    commits: [],
    pullRequests: [],
    tags: [],
  };
}

function addUnique<T>(list: T[], value: T): void {
  if (!list.includes(value)) {
    list.push(value);
  }
}

function extractHeader(content: string, label: string): string | undefined {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp("^- " + escaped + ": `([^`]+)`(?:\\s.*)?$", "m").exec(content);
  return match?.[1];
}

export function parseArtifactSnapshot(path: string, content: string): ParsedArtifact {
  if (typeof path !== "string" || path.trim().length === 0) {
    throw stateError("artifact.path", "Artifact path must be a non-empty string");
  }
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((segment) => segment === "..")
  ) {
    throw stateError("artifact.path", "Artifact path must stay inside the repository");
  }
  if (typeof content !== "string") {
    throw stateError(path, "Artifact content must be a string");
  }
  const taskIdHeader = extractHeader(content, "Task ID");
  const taskPath = /^\.loom\/tasks\/([^/]+)\/task\.md$/.test(path);
  if (taskPath || taskIdHeader !== undefined) {
    if (typeof taskIdHeader !== "string" || !TASK_ID_PATTERN.test(taskIdHeader)) {
      throw stateError(`${path}: Task ID`, "Task artifact must have a valid Task ID header");
    }
    const revisionHeader = extractHeader(content, "Revision");
    let revision = 1;
    if (revisionHeader !== undefined) {
      if (!/^[1-9]\d*$/.test(revisionHeader)) {
        throw stateError(`${path}: Revision`, "Artifact revision must be a positive integer");
      }
      revision = Number(revisionHeader);
    }
    const targetRelease =
      extractHeader(content, "Release") ?? extractHeader(content, "Target release");
    const parsed: ParsedArtifact = {
      documentId: taskIdHeader,
      revision,
      path,
      contentSha256: contentSha256(content),
      taskId: taskIdHeader,
    };
    if (targetRelease !== undefined) {
      parsed.targetRelease = targetRelease;
    }
    const branch = extractHeader(content, "Branch");
    if (branch !== undefined) {
      parsed.branch = branch;
    }
    return parsed;
  }
  const documentId = extractHeader(content, "Document ID");
  if (typeof documentId !== "string" || documentId.trim().length === 0) {
    throw stateError(`${path}: Document ID`, "Artifact must have a non-empty Document ID header");
  }
  const revisionHeader = extractHeader(content, "Revision");
  if (
    typeof revisionHeader !== "string" ||
    !/^[1-9]\d*$/.test(revisionHeader) ||
    Number(revisionHeader) < 1
  ) {
    throw stateError(`${path}: Revision`, "Artifact revision must be a positive integer");
  }
  const parsed: ParsedArtifact = {
    documentId,
    revision: Number(revisionHeader),
    path,
    contentSha256: contentSha256(content),
  };
  const targetRelease =
    extractHeader(content, "Target release") ?? extractHeader(content, "Release");
  if (targetRelease !== undefined) {
    parsed.targetRelease = targetRelease;
  }
  return parsed;
}

export function parseBootstrapApprovalRecord(
  path: string,
  content: string,
): BootstrapApprovalRecord {
  if (typeof path !== "string" || path.trim().length === 0) {
    throw stateError("approval.path", "Bootstrap approval path must be a non-empty string");
  }
  if (typeof content !== "string") {
    throw stateError(path, "Bootstrap approval content must be a string");
  }
  const artifact = extractHeader(content, "Artifact");
  if (artifact === undefined) {
    throw stateError(`${path}: Artifact`, "Bootstrap approval record is missing Artifact");
  }
  const documentId = extractHeader(content, "Document ID");
  if (documentId === undefined) {
    throw stateError(`${path}: Document ID`, "Bootstrap approval record is missing Document ID");
  }
  const revisionRaw = extractHeader(content, "Revision");
  if (revisionRaw === undefined || !/^[1-9]\d*$/.test(revisionRaw)) {
    throw stateError(`${path}: Revision`, "Bootstrap approval Revision must be a positive integer");
  }
  const hash = extractHeader(content, "Artifact content SHA-256");
  if (hash === undefined || !SHA256_PATTERN.test(hash)) {
    throw stateError(`${path}: Artifact content SHA-256`, "Bootstrap approval hash is invalid");
  }
  const artifactCommit = extractHeader(content, "Artifact commit");
  if (artifactCommit === undefined || !SHORT_SHA_PATTERN.test(artifactCommit)) {
    throw stateError(`${path}: Artifact commit`, "Bootstrap approval commit is invalid");
  }
  const prLine = /^- Pull request: #(\d+)\b/m.exec(content);
  if (!prLine || Number(prLine[1]) < 1) {
    throw stateError(`${path}: Pull request`, "Bootstrap approval PR reference is invalid");
  }
  const approver = extractHeader(content, "Approver");
  if (approver === undefined || /\s/.test(approver)) {
    throw stateError(`${path}: Approver`, "Bootstrap approval Approver is invalid");
  }
  const timestamp = extractHeader(content, "Timestamp");
  if (timestamp === undefined) {
    throw stateError(`${path}: Timestamp`, "Bootstrap approval Timestamp is missing");
  }
  expectTimestamp(timestamp, `${path}: Timestamp`);
  const decision = extractHeader(content, "Decision");
  if (decision !== "APPROVED") {
    throw stateError(`${path}: Decision`, "Bootstrap approval Decision must be APPROVED");
  }
  return {
    path,
    artifact,
    documentId,
    revision: Number(revisionRaw),
    contentSha256: hash,
    artifactCommit,
    prNumber: Number(prLine[1]),
    approver,
    timestamp,
    decision,
  };
}

export function evaluatePinnedBootstrapApproval(
  path: string,
  content: string,
  artifact: ParsedArtifact | null,
): { accepted: boolean; reason?: string; record?: BootstrapApprovalRecord } {
  const pinned = PINNED_BOOTSTRAP_APPROVALS.find((entry) => entry.path === path);
  if (!pinned) {
    return { accepted: false, reason: `Unpinned unsigned bootstrap approval record: ${path}` };
  }
  let record: BootstrapApprovalRecord;
  try {
    record = parseBootstrapApprovalRecord(path, content);
  } catch (error) {
    return {
      accepted: false,
      reason: `Malformed pinned bootstrap approval: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const fields: Array<keyof BootstrapApprovalRecord> = [
    "artifact",
    "documentId",
    "revision",
    "contentSha256",
    "artifactCommit",
    "prNumber",
    "approver",
    "timestamp",
    "decision",
  ];
  if (fields.some((field) => record[field] !== pinned[field])) {
    return {
      accepted: false,
      reason: `Pinned bootstrap approval ${path} mismatch or tampering detected`,
      record,
    };
  }
  if (!artifact) {
    return {
      accepted: false,
      reason: `Artifact content is missing for pinned bootstrap approval ${path}`,
      record,
    };
  }
  if (
    artifact.path !== record.artifact ||
    artifact.documentId !== record.documentId ||
    artifact.revision !== record.revision ||
    artifact.contentSha256 !== record.contentSha256
  ) {
    return {
      accepted: false,
      reason: `Artifact content stale or hash mismatch for pinned bootstrap approval ${path}`,
      record,
    };
  }
  return { accepted: true, record };
}

const LIFECYCLE_CATEGORIES: Record<string, string> = {
  draft: "pending",
  in_review: "pending",
  changes_requested: "blocked",
  approved: "completed",
  reviewed: "completed",
  merged: "completed",
  superseded: "stale",
  accepted: "completed",
  released: "completed",
  blocked: "blocked",
};

export function categoryForLifecycle(lifecycle: string): string {
  const category = LIFECYCLE_CATEGORIES[lifecycle];
  if (!category) {
    throw stateError("state.lifecycle", `Unknown artifact lifecycle: ${String(lifecycle)}`);
  }
  return category;
}

function isBootstrapTaskAllowed(taskId: string): boolean {
  const match = /^(?:task|req|arch)-(\d{3})$/.exec(taskId);
  return match !== null && Number(match[1]) >= 1 && Number(match[1]) <= 9;
}

export function buildArtifactsStateProjection(
  input: Record<string, unknown>,
): ArtifactsStateProjection {
  const rawArtifacts = Array.isArray(input.artifacts) ? input.artifacts : [];
  const entries: Array<{
    parsed: ParsedArtifact;
    lifecycle: string;
    supersededBy?: ArtifactIdentity;
    provenance: ArtifactProvenance;
  }> = [];
  for (const item of rawArtifacts) {
    const record = expectRecord(item, "state.artifacts");
    const path = expectString(record.path, "state.artifacts.path");
    const content = typeof record.content === "string" ? record.content : "";
    entries.push({
      parsed: parseArtifactSnapshot(path, content),
      lifecycle: "draft",
      provenance: emptyProvenance(),
    });
  }

  const setLifecycle = (entry: (typeof entries)[number], lifecycle: string): void => {
    entry.lifecycle = lifecycle;
  };

  const bootstrapApprovals = Array.isArray(input.bootstrapApprovals)
    ? input.bootstrapApprovals
    : [];
  for (const item of bootstrapApprovals) {
    const record = expectRecord(item, "state.bootstrapApprovals");
    const path = expectString(record.path, "state.bootstrapApprovals.path");
    const content = typeof record.content === "string" ? record.content : "";
    let parsedRecord: BootstrapApprovalRecord;
    try {
      parsedRecord = parseBootstrapApprovalRecord(path, content);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.parsed.path !== parsedRecord.artifact) {
        continue;
      }
      const evaluated = evaluatePinnedBootstrapApproval(path, content, entry.parsed);
      if (evaluated.accepted && evaluated.record) {
        addUnique(entry.provenance.approvals, path);
        addUnique(entry.provenance.pullRequests, evaluated.record.prNumber);
        addUnique(entry.provenance.commits, evaluated.record.artifactCommit);
        setLifecycle(entry, "approved");
      }
    }
  }

  const approvals = Array.isArray(input.approvals) ? input.approvals : [];
  for (const item of approvals) {
    const record = expectRecord(item, "state.approvals");
    const path = expectString(record.path, "state.approvals.path");
    const payload = expectRecord(record.payload, "state.approvals.payload");
    for (const entry of entries) {
      if (
        entry.parsed.path === payload.artifact &&
        entry.parsed.documentId === payload.documentId &&
        entry.parsed.revision === payload.revision &&
        entry.parsed.contentSha256 === payload.contentSha256
      ) {
        addUnique(entry.provenance.approvals, path);
        if (typeof payload.commitSha === "string") {
          addUnique(entry.provenance.commits, payload.commitSha);
        }
        if (typeof payload.prNumber === "number") {
          addUnique(entry.provenance.pullRequests, payload.prNumber);
        }
        setLifecycle(entry, "approved");
      }
    }
  }

  const reviews = Array.isArray(input.reviews) ? input.reviews : [];
  for (const item of reviews) {
    const record = expectRecord(item, "state.reviews");
    if (record.authoritative !== true) {
      continue;
    }
    const path = expectString(record.path, "state.reviews.path");
    const payload = expectRecord(record.payload, "state.reviews.payload");
    const artifactPaths = Array.isArray(record.artifactPaths) ? record.artifactPaths : [];
    for (const entry of entries) {
      if (!artifactPaths.includes(entry.parsed.path)) {
        continue;
      }
      addUnique(entry.provenance.reviews, path);
      if (typeof payload.prNumber === "number") {
        addUnique(entry.provenance.pullRequests, payload.prNumber);
      }
      if (payload.verdict === "changes_requested") {
        setLifecycle(entry, "changes_requested");
      } else if (payload.verdict === "approved" && entry.lifecycle === "draft") {
        setLifecycle(entry, "reviewed");
      }
    }
  }

  const acceptances = Array.isArray(input.acceptances) ? input.acceptances : [];
  for (const item of acceptances) {
    const record = expectRecord(item, "state.acceptances");
    const path = expectString(record.path, "state.acceptances.path");
    const payload = expectRecord(record.payload, "state.acceptances.payload");
    const version = typeof payload.version === "string" ? payload.version : "";
    for (const entry of entries) {
      if (entry.parsed.path !== `.loom/releases/${version}/plan.md`) {
        continue;
      }
      addUnique(entry.provenance.acceptance, path);
      if (typeof payload.prNumber === "number") {
        addUnique(entry.provenance.pullRequests, payload.prNumber);
      }
      setLifecycle(entry, "accepted");
    }
  }

  const verification = Array.isArray(input.verification) ? input.verification : [];
  for (const item of verification) {
    const record = expectRecord(item, "state.verification");
    const path = expectString(record.path, "state.verification.path");
    const artifactPaths = Array.isArray(record.artifactPaths) ? record.artifactPaths : [];
    for (const entry of entries) {
      if (artifactPaths.includes(entry.parsed.path)) {
        addUnique(entry.provenance.verification, path);
      }
    }
  }

  const taskBootstrap = Array.isArray(input.taskBootstrap) ? input.taskBootstrap : [];
  for (const item of taskBootstrap) {
    const record = expectRecord(item, "state.taskBootstrap");
    const taskId = expectString(record.taskId, "state.taskBootstrap.taskId");
    if (!isBootstrapTaskAllowed(taskId)) {
      continue;
    }
    const entry = entries.find((candidate) => candidate.parsed.taskId === taskId);
    if (!entry) {
      continue;
    }
    if (typeof record.tddPath === "string") {
      addUnique(entry.provenance.tdd, record.tddPath);
    }
    if (typeof record.verificationPath === "string") {
      addUnique(entry.provenance.verification, record.verificationPath);
    }
    if (typeof record.reviewPath === "string") {
      addUnique(entry.provenance.reviews, record.reviewPath);
    }
    if (typeof record.prNumber === "number") {
      addUnique(entry.provenance.pullRequests, record.prNumber);
    }
    if (typeof record.mergeCommitSha === "string") {
      addUnique(entry.provenance.commits, record.mergeCommitSha);
    }
    if (record.merged === true) {
      setLifecycle(entry, "merged");
    } else if (record.reviewVerdict === "changes_requested") {
      setLifecycle(entry, "changes_requested");
    } else if (record.reviewVerdict === "approved") {
      setLifecycle(entry, "reviewed");
    }
  }

  // Supersession is projected without editing historical revision files.
  const groups = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    const key = `${entry.parsed.documentId}\u0000${entry.parsed.path}`;
    const indices = groups.get(key) ?? [];
    indices.push(index);
    groups.set(key, indices);
  });
  for (const indices of groups.values()) {
    if (indices.length < 2) {
      continue;
    }
    let latestIndex = indices[0];
    for (const index of indices) {
      if (entries[index].parsed.revision > entries[latestIndex].parsed.revision) {
        latestIndex = index;
      }
    }
    for (const index of indices) {
      if (index === latestIndex) {
        continue;
      }
      const entry = entries[index];
      const latest = entries[latestIndex];
      if (latest.parsed.revision > entry.parsed.revision) {
        entry.lifecycle = "superseded";
        entry.supersededBy = {
          documentId: latest.parsed.documentId,
          revision: latest.parsed.revision,
          path: latest.parsed.path,
          contentSha256: latest.parsed.contentSha256,
        };
      }
    }
  }

  const projection: ArtifactsStateProjection = {
    version: 1,
    artifacts: entries.map((entry) => {
      const identity: ArtifactIdentity = {
        documentId: entry.parsed.documentId,
        revision: entry.parsed.revision,
        path: entry.parsed.path,
        contentSha256: entry.parsed.contentSha256,
      };
      const output: ArtifactStateEntry = {
        key: identity,
        lifecycle: entry.lifecycle,
        category: categoryForLifecycle(entry.lifecycle),
        provenance: entry.provenance,
      };
      if (entry.supersededBy !== undefined) {
        output.supersededBy = entry.supersededBy;
      }
      return output;
    }),
  };
  return projection;
}

function validateArtifactKey(raw: unknown, path: string): ArtifactIdentity {
  const key = expectRecord(raw, path);
  expectExactKeys(key, path, ["documentId", "revision", "path", "contentSha256"]);
  return {
    documentId: expectString(key.documentId, `${path}.documentId`),
    revision: expectPositiveInteger(key.revision, `${path}.revision`),
    path: expectString(key.path, `${path}.path`),
    contentSha256: expectPattern(
      key.contentSha256,
      `${path}.contentSha256`,
      SHA256_PATTERN,
      "must be a 64-character lowercase SHA-256 digest",
    ),
  };
}

function validateStringArray(value: unknown, path: string): void {
  if (!Array.isArray(value)) {
    throw stateError(path, `${path} must be an array`);
  }
  for (let index = 0; index < value.length; index += 1) {
    expectString(value[index], `${path}[${index}]`);
  }
}

function validateNumberArray(value: unknown, path: string): void {
  if (!Array.isArray(value)) {
    throw stateError(path, `${path} must be an array`);
  }
  for (let index = 0; index < value.length; index += 1) {
    expectPositiveInteger(value[index], `${path}[${index}]`);
  }
}

export function validateArtifactsStateProjection(raw: unknown): ArtifactsStateProjection {
  const projection = expectRecord(raw, "state.artifactsProjection");
  expectExactKeys(projection, "state.artifactsProjection", ["version", "artifacts"]);
  if (projection.version !== 1) {
    throw stateError("state.version", "state projection version must be 1");
  }
  if (!Array.isArray(projection.artifacts) || projection.artifacts.length === 0) {
    throw stateError("state.artifacts", "state artifacts must be a non-empty array");
  }
  for (let index = 0; index < projection.artifacts.length; index += 1) {
    const path = `state.artifacts[${index}]`;
    const entry = expectRecord(projection.artifacts[index], path);
    expectExactKeys(entry, path, ["key", "lifecycle", "category", "provenance"], ["supersededBy"]);
    validateArtifactKey(entry.key, `${path}.key`);
    if (
      typeof entry.lifecycle !== "string" ||
      !(ARTIFACT_LIFECYCLES as readonly string[]).includes(entry.lifecycle)
    ) {
      throw stateError(`${path}.lifecycle`, `${path}.lifecycle is not a valid lifecycle`);
    }
    if (
      typeof entry.category !== "string" ||
      !(STATUS_CATEGORIES as readonly string[]).includes(entry.category)
    ) {
      throw stateError(`${path}.category`, `${path}.category is not a valid category`);
    }
    if (entry.supersededBy !== undefined) {
      validateArtifactKey(entry.supersededBy, `${path}.supersededBy`);
    }
    const provenance = expectRecord(entry.provenance, `${path}.provenance`);
    expectExactKeys(provenance, `${path}.provenance`, [
      "approvals",
      "reviews",
      "verification",
      "acceptance",
      "tdd",
      "commits",
      "pullRequests",
      "tags",
    ]);
    for (const key of [
      "approvals",
      "reviews",
      "verification",
      "acceptance",
      "tdd",
      "commits",
      "tags",
    ] as const) {
      validateStringArray(provenance[key], `${path}.provenance.${key}`);
    }
    validateNumberArray(provenance.pullRequests, `${path}.provenance.pullRequests`);
  }
  return raw as ArtifactsStateProjection;
}

function validateBlocker(raw: unknown, path: string): void {
  const blocker = expectRecord(raw, path);
  expectExactKeys(blocker, path, ["code", "message", "nextAction"], ["path"]);
  expectString(blocker.code, `${path}.code`);
  expectString(blocker.message, `${path}.message`);
  expectString(blocker.nextAction, `${path}.nextAction`);
  if (blocker.path !== undefined) {
    expectString(blocker.path, `${path}.path`);
  }
}

export function validateCleanupStateProjection(raw: unknown): CleanupStateProjection {
  const projection = expectRecord(raw, "state.cleanupProjection");
  expectExactKeys(projection, "state.cleanupProjection", ["version", "pending", "targets"]);
  if (projection.version !== 1) {
    throw stateError("state.version", "cleanup projection version must be 1");
  }
  if (typeof projection.pending !== "boolean") {
    throw stateError("state.pending", "cleanup pending must be a boolean");
  }
  if (!Array.isArray(projection.targets)) {
    throw stateError("state.targets", "cleanup targets must be an array");
  }
  for (let index = 0; index < projection.targets.length; index += 1) {
    const path = `state.targets[${index}]`;
    const target = expectRecord(projection.targets[index], path);
    expectExactKeys(
      target,
      path,
      [
        "repository",
        "branch",
        "remote",
        "mergedPrNumber",
        "reviewedHeadCommit",
        "worktreePaths",
        "cleanupStatus",
        "blockers",
      ],
      ["taskId", "ownerRole"],
    );
    expectString(target.repository, `${path}.repository`);
    expectString(target.branch, `${path}.branch`);
    expectString(target.remote, `${path}.remote`);
    expectPositiveInteger(target.mergedPrNumber, `${path}.mergedPrNumber`);
    expectPattern(
      target.reviewedHeadCommit,
      `${path}.reviewedHeadCommit`,
      GIT_SHA_PATTERN,
      "must be a 40-character Git SHA",
    );
    validateStringArray(target.worktreePaths, `${path}.worktreePaths`);
    if (
      target.cleanupStatus !== "completed" &&
      target.cleanupStatus !== "pending" &&
      target.cleanupStatus !== "blocked"
    ) {
      throw stateError(`${path}.cleanupStatus`, `${path}.cleanupStatus is invalid`);
    }
    if (!Array.isArray(target.blockers)) {
      throw stateError(`${path}.blockers`, `${path}.blockers must be an array`);
    }
    for (let blockerIndex = 0; blockerIndex < target.blockers.length; blockerIndex += 1) {
      validateBlocker(target.blockers[blockerIndex], `${path}.blockers[${blockerIndex}]`);
    }
    if (target.taskId !== undefined) {
      expectPattern(target.taskId, `${path}.taskId`, TASK_ID_PATTERN, "must be a valid task ID");
    }
    if (target.ownerRole !== undefined) {
      expectString(target.ownerRole, `${path}.ownerRole`);
    }
  }
  return raw as CleanupStateProjection;
}

export function compareProjection<T>(
  expected: T,
  storedText: string | null,
  validate?: (raw: unknown) => unknown,
): ProjectionComparison {
  if (storedText === null) {
    return { status: "missing", reason: "Derived state projection is missing" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(storedText);
  } catch (error) {
    return {
      status: "tampered",
      reason: `Stored projection is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  let candidate: unknown = parsed;
  if (validate) {
    try {
      candidate = validate(parsed);
    } catch (error) {
      return {
        status: "tampered",
        reason: `Stored projection failed validation: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  if (!isDeepStrictEqual(candidate, expected)) {
    return { status: "drifted", reason: "Stored projection differs from derived projection" };
  }
  return { status: "current" };
}

export function parseBranchOwnershipProjection(raw: unknown): Record<string, unknown> {
  const projection = expectRecord(raw, "state.branchOwnership");
  expectExactKeys(projection, "state.branchOwnership", ["version", "branches"]);
  if (projection.version !== 1) {
    throw stateError("state.branchOwnership.version", "branch ownership version must be 1");
  }
  if (!Array.isArray(projection.branches)) {
    throw stateError("state.branchOwnership.branches", "branches must be an array");
  }
  for (let index = 0; index < projection.branches.length; index += 1) {
    const path = `state.branchOwnership.branches[${index}]`;
    const record = expectRecord(projection.branches[index], path);
    expectExactKeys(
      record,
      path,
      ["repository", "branch", "remote", "ownerRole", "createdFromCommitSha", "recordedAt"],
      ["taskId", "prNumber", "reviewedHeadCommit", "mergedPrNumber"],
    );
    expectString(record.repository, `${path}.repository`);
    const branch = expectString(record.branch, `${path}.branch`);
    if (branch.startsWith("refs/")) {
      throw stateError(`${path}.branch`, "branch must be a short branch name");
    }
    expectString(record.remote, `${path}.remote`);
    expectString(record.ownerRole, `${path}.ownerRole`);
    expectPattern(
      record.createdFromCommitSha,
      `${path}.createdFromCommitSha`,
      GIT_SHA_PATTERN,
      "must be a 40-character Git SHA",
    );
    expectTimestamp(record.recordedAt, `${path}.recordedAt`);
    if (record.taskId !== undefined) {
      expectPattern(record.taskId, `${path}.taskId`, TASK_ID_PATTERN, "must be a valid task ID");
    }
    if (record.prNumber !== undefined) {
      expectPositiveInteger(record.prNumber, `${path}.prNumber`);
    }
    if (record.reviewedHeadCommit !== undefined) {
      expectPattern(
        record.reviewedHeadCommit,
        `${path}.reviewedHeadCommit`,
        GIT_SHA_PATTERN,
        "must be a 40-character Git SHA",
      );
    }
    if (record.mergedPrNumber !== undefined) {
      expectPositiveInteger(record.mergedPrNumber, `${path}.mergedPrNumber`);
    }
  }
  return projection;
}

export function extractTaskIdFromBranch(branch: string): string | null {
  if (typeof branch !== "string") {
    return null;
  }
  const match = /^task\/([a-z0-9]+-\d+)(?:-[a-z0-9][a-z0-9.-]*)?$/.exec(branch);
  return match ? match[1] : null;
}

export function extractTaskIdFromPath(path: string): string | null {
  if (typeof path !== "string") {
    return null;
  }
  const taskMatch = /^\.loom\/tasks\/([a-z0-9][a-z0-9-]{0,63})\/task\.md$/.exec(path);
  if (taskMatch) {
    return taskMatch[1];
  }
  const evidenceMatch =
    /^\.loom\/evidence\/(?:tdd|verification)\/([a-z0-9][a-z0-9-]{0,63})-bootstrap\.md$/.exec(path);
  return evidenceMatch ? evidenceMatch[1] : null;
}

const isTaskId = (taskId: string | null): taskId is string =>
  taskId !== null && taskId.startsWith("task-");

export function deriveDurableActiveTask(input: Record<string, unknown>): DurableActiveTask | null {
  const cleanupPending = input.cleanupPending === true;
  const cleanupTargets = Array.isArray(input.cleanupTargets) ? input.cleanupTargets : [];
  if (cleanupPending) {
    const target = cleanupTargets.find(
      (candidate) => isRecord(candidate) && candidate.cleanupStatus !== "completed",
    ) as Record<string, unknown> | undefined;
    if (!target) {
      return { taskId: "cleanup", state: "cleanup-pending", stale: false };
    }
    const taskId =
      typeof target.taskId === "string"
        ? target.taskId
        : (extractTaskIdFromBranch(String(target.branch ?? "")) ?? "cleanup");
    const result: DurableActiveTask = {
      taskId,
      state: "cleanup-pending",
      stale: false,
    };
    if (typeof target.branch === "string") {
      result.branch = target.branch;
    }
    if (typeof target.mergedPrNumber === "number") {
      result.prNumber = target.mergedPrNumber;
    }
    return result;
  }

  const pullRequests = Array.isArray(input.pullRequests)
    ? (input.pullRequests as Array<Record<string, unknown>>)
    : [];
  const taskBranches = Array.isArray(input.taskBranches)
    ? (input.taskBranches as Array<Record<string, unknown>>)
    : [];
  const taskEvidencePaths = Array.isArray(input.taskEvidencePaths)
    ? (input.taskEvidencePaths as unknown[])
    : [];

  const completed = new Set<string>();
  for (const pull of pullRequests) {
    if (pull.merged === true && typeof pull.headBranch === "string") {
      const id = extractTaskIdFromBranch(pull.headBranch);
      if (isTaskId(id)) {
        completed.add(id);
      }
    }
  }

  const openPulls = pullRequests
    .filter((pull) => pull.state === "open" && pull.merged !== true)
    .filter((pull) => typeof pull.number === "number")
    .sort((left, right) => (left.number as number) - (right.number as number));
  for (const pull of openPulls) {
    if (typeof pull.headBranch !== "string") {
      continue;
    }
    const taskId = extractTaskIdFromBranch(pull.headBranch);
    if (!isTaskId(taskId) || completed.has(taskId)) {
      continue;
    }
    const result: DurableActiveTask = {
      taskId,
      state: "active",
      stale: false,
      branch: pull.headBranch,
      prNumber: pull.number as number,
    };
    const branchInfo = taskBranches.find((entry) => entry.branch === pull.headBranch);
    if (branchInfo && typeof branchInfo.worktreePath === "string") {
      result.worktreePath = branchInfo.worktreePath;
    }
    return result;
  }

  for (const branchInfo of taskBranches) {
    if (typeof branchInfo.branch !== "string") {
      continue;
    }
    const taskId = extractTaskIdFromBranch(branchInfo.branch);
    if (!isTaskId(taskId) || completed.has(taskId)) {
      continue;
    }
    const result: DurableActiveTask = {
      taskId,
      state: "active",
      stale: false,
      branch: branchInfo.branch,
    };
    if (typeof branchInfo.worktreePath === "string") {
      result.worktreePath = branchInfo.worktreePath;
    }
    return result;
  }

  for (const evidencePath of taskEvidencePaths) {
    if (typeof evidencePath !== "string") {
      continue;
    }
    const taskId = extractTaskIdFromPath(evidencePath);
    if (!isTaskId(taskId) || completed.has(taskId)) {
      continue;
    }
    return { taskId, state: "active", stale: false };
  }
  return null;
}

export function computeNextAction(input: NextActionInput): NextActionResult {
  if (input.blockers.length > 0) {
    const blocker = input.blockers[0];
    return { category: "blocked", nextAction: blocker.nextAction ?? blocker.message };
  }
  if (input.cleanupPending) {
    return {
      category: "blocked",
      nextAction:
        "Resolve cleanup-pending worktrees or branches, then run /loom-resume to retry cleanup.",
    };
  }
  if (input.activeTask) {
    const category = input.activeTask.state === "cleanup-pending" ? "blocked" : "pending";
    return {
      category,
      nextAction: `Resume active task ${input.activeTask.taskId} (${input.activeTask.state}) and finish or clean it up before starting another task.`,
    };
  }
  if ((input.projections ?? []).some((projection) => projection.status !== "current")) {
    return {
      category: "pending",
      nextAction:
        "Run /loom-resume to rebuild derived state projections from evidence, Git, and GitHub state.",
    };
  }
  return {
    category: "completed",
    nextAction: "No active task or stale derived state; ready for the next workflow action.",
  };
}

export const RELEASE_VERSION_PATTERN = RELEASE_PATTERN;
