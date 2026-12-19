import assert from "node:assert/strict";

import { loadCoreModule } from "./fixtures.ts";

export interface CleanupContext {
  after(fn: () => unknown): void;
}

export interface LockOwner {
  pid: number;
  host: string;
}

export interface LockRecord {
  runId: string;
  taskId: string;
  owner: LockOwner;
  heartbeatAt: string;
  fencingToken: number;
}

export interface LockLease {
  record: LockRecord;
  token: number;
}

export interface LockInspection {
  lock: LockRecord | null;
  stale: boolean;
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

export interface GuardPort {
  withGuard<T>(operation: () => Promise<T> | T): Promise<T>;
}

export interface LockPort {
  acquire(input: { owner: LockOwner; taskId: string; runId?: string }): Promise<LockLease>;
  renew(token: number): Promise<LockLease>;
  release(token: number): Promise<boolean>;
  assertFencing(token: number): Promise<LockRecord>;
  runFenced<T>(token: number, operation: () => Promise<T> | T): Promise<T>;
  inspect(): Promise<LockInspection>;
  recoverStale(): Promise<LockRecord | null>;
}

export interface ClockPort {
  now(): Date;
}

export type FileGuardLike = GuardPort;

export type FileLockManagerLike = LockPort;

export interface FileLockAdapterModule {
  FileGuard: new (options: { guardPath: string; retryDelayMs?: number }) => FileGuardLike;
  FileLockManager: new (options: Record<string, unknown>) => FileLockManagerLike;
}

export interface SystemClockModule {
  SystemClock: new () => ClockPort;
}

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

export interface StatusModule {
  STATUS_CATEGORIES: string[];
  ARTIFACT_LIFECYCLES: string[];
  PINNED_BOOTSTRAP_APPROVALS: Array<Record<string, unknown>>;
  parseArtifactSnapshot(path: string, content: string): ParsedArtifact;
  parseBootstrapApprovalRecord(path: string, content: string): BootstrapApprovalRecord;
  evaluatePinnedBootstrapApproval(
    path: string,
    content: string,
    artifact: ParsedArtifact | null,
  ): { accepted: boolean; reason?: string; record?: BootstrapApprovalRecord };
  categoryForLifecycle(lifecycle: string): string;
  buildArtifactsStateProjection(input: Record<string, unknown>): ArtifactsStateProjection;
  validateArtifactsStateProjection(raw: unknown): ArtifactsStateProjection;
  validateCleanupStateProjection(raw: unknown): CleanupStateProjection;
  compareProjection<T>(
    expected: T,
    storedText: string | null,
    validate?: (raw: unknown) => unknown,
  ): ProjectionComparison;
  parseBranchOwnershipProjection(raw: unknown): Record<string, unknown>;
  deriveDurableActiveTask(input: Record<string, unknown>): DurableActiveTask | null;
  extractTaskIdFromBranch(branch: string): string | null;
  extractTaskIdFromPath(path: string): string | null;
  computeNextAction(input: NextActionInput): NextActionResult;
}

export interface VerifierCheckResultLike {
  checkName: string;
  passed: boolean;
  exitCode: number;
  evidencePath: string;
  envelope: Record<string, unknown>;
  payload: Record<string, unknown>;
  run: Record<string, unknown>;
}

export interface VerifierResultLike {
  commitSha: string;
  baseCommitSha: string;
  treeKind: string;
  subjectTreeSha: string;
  candidateTreeSha?: string;
  passed: boolean;
  failedChecks: string[];
  results: VerifierCheckResultLike[];
  evidencePaths: string[];
}

export interface VerifierLike {
  verify(request: Record<string, unknown>): Promise<VerifierResultLike>;
}

export interface VerifierModule {
  Verifier: new (options: Record<string, unknown>) => VerifierLike;
}

export interface ReconcileBlockerLike {
  code: string;
  message: string;
  path: string;
  nextAction: string;
  context?: Record<string, unknown>;
}

export interface ReconcileReportLike {
  fetched: boolean;
  artifacts: ArtifactsStateProjection;
  cleanup: CleanupStateProjection;
  activeTask: DurableActiveTask | null;
  projections: {
    artifacts: ProjectionComparison;
    cleanup: ProjectionComparison;
  };
  staleEvidence: Array<{ path: string; reason: string }>;
  verifiedEvidence: Record<string, string[]>;
  reconciled: {
    pullRequests: Array<Record<string, unknown>>;
    reviews: Array<Record<string, unknown>>;
    tags: Array<Record<string, unknown>>;
  };
  recovered: {
    staleLock: LockRecord | null;
    cleanedTargets: string[];
    pendingCleanup: string[];
  };
  blockers: ReconcileBlockerLike[];
  resumed: {
    activeTask: DurableActiveTask | null;
    existingPullRequests: number[];
    existingReviews: string[];
    existingMerges: number[];
    existingTags: string[];
  };
  cleanupPending: boolean;
  rebuilt: {
    artifacts: boolean;
    cleanup: boolean;
  };
}

export interface ReconcilerStatusLike {
  category: string;
  activeTask: DurableActiveTask | null;
  artifacts: ArtifactsStateProjection;
  cleanup: CleanupStateProjection;
  cleanupPending: boolean;
  blockers: ReconcileBlockerLike[];
  staleEvidence: Array<{ path: string; reason: string }>;
  nextAction: string;
}

export interface ReconcilerLike {
  reconcile(options?: Record<string, unknown>): Promise<ReconcileReportLike>;
  resume(options?: Record<string, unknown>): Promise<ReconcileReportLike>;
  status(): Promise<ReconcilerStatusLike>;
  deriveActiveTask(): Promise<DurableActiveTask | null>;
}

export interface ReconcilerModule {
  Reconciler: new (options: Record<string, unknown>) => ReconcilerLike;
}

export interface Task006Modules {
  lockPort: Record<string, unknown>;
  fileLock: FileLockAdapterModule;
  clockPort: Record<string, unknown>;
  systemClock: SystemClockModule;
  status: StatusModule;
  verifier: VerifierModule;
  reconciler: ReconcilerModule;
}

export async function loadTask006Modules(): Promise<Task006Modules> {
  const [lockPort, fileLock, clockPort, systemClock, status, verifier, reconciler] =
    await Promise.all([
      loadCoreModule<Record<string, unknown>>("src/ports/lock.ts"),
      loadCoreModule<FileLockAdapterModule>("src/adapters/file-lock.ts"),
      loadCoreModule<Record<string, unknown>>("src/ports/clock.ts"),
      loadCoreModule<SystemClockModule>("src/adapters/system-clock.ts"),
      loadCoreModule<StatusModule>("src/core/status.ts"),
      loadCoreModule<VerifierModule>("src/app/verifier.ts"),
      loadCoreModule<ReconcilerModule>("src/app/reconciler.ts"),
    ]);
  return { lockPort, fileLock, clockPort, systemClock, status, verifier, reconciler };
}

export function assertTask006Error(error: unknown, code: string, message?: RegExp): true {
  const failure = error as {
    code?: string;
    message: string;
    path?: string;
    nextAction?: string;
  };
  assert.equal(failure.code, code);
  assert.ok(failure.path && failure.path.length > 0);
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  if (message) {
    assert.match(failure.message, message);
  }
  return true;
}

export function makeManualClock(initialIso = "2026-12-19T10:00:00.000Z"): {
  now(): Date;
  advance(ms: number): void;
  set(iso: string): void;
} {
  let current = Date.parse(initialIso);
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
    set: (iso: string) => {
      current = Date.parse(iso);
    },
  };
}
