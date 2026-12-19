import assert from "node:assert/strict";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { repoRoot } from "../helpers/fixtures.ts";
import { FakeGitHubGateway } from "../helpers/fake-github.ts";
import {
  approvalPayloadFor,
  defaultInteractiveCallbacks,
  initializeTestProvider,
  loadEvidenceModule,
  loadKeyModules,
  makeApprovalProof,
  makeTempDir,
} from "../helpers/keys.ts";
import { hasRealSandbox, loadSandboxModules } from "../helpers/sandbox.ts";
import {
  createInitialCommit,
  loadWorkspaceModules,
  setUpRepo,
  writeRepoFile,
} from "../helpers/workspace.ts";
import {
  assertTask006Error,
  loadTask006Modules,
  makeManualClock,
  type LockLease,
} from "../helpers/task006.ts";

const REPOSITORY = "silicaloom/loomcode";

function artifactDoc(documentId: string, revision: number, status?: string): string {
  return [
    "# Artifact",
    "",
    `- Document ID: \`${documentId}\``,
    `- Revision: \`${revision}\``,
    ...(status !== undefined ? [`- Status: \`${status}\``] : []),
    "- Target release: `v0.1.0`",
    "",
    "Body content.",
    "",
  ].join("\n");
}

function taskDoc(taskId: string, branch: string): string {
  return [
    `# Task: ${taskId}`,
    "",
    `- Task ID: \`${taskId}\``,
    `- Branch: \`${branch}\``,
    "- Release: `v0.1.0`",
    "",
    "## Scope",
    "",
    "Task scope.",
    "",
  ].join("\n");
}

async function commitFiles(
  adapter: {
    add(repoDir: string, paths: string[]): Promise<void>;
    commit(repoDir: string, message: string): Promise<string>;
  },
  repoDir: string,
  files: Record<string, string>,
  message: string,
): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await writeRepoFile(repoDir, path, content);
  }
  await adapter.add(repoDir, Object.keys(files));
  return adapter.commit(repoDir, message);
}

async function makeOwnershipProjection(
  root: string,
  branches: Array<Record<string, unknown>>,
): Promise<void> {
  await writeRepoFile(
    root,
    ".loom/evidence/state/branches.json",
    `${JSON.stringify({ version: 1, branches }, null, 2)}\n`,
  );
}

test("FileLockManager uses real file guards across plugin reload, cache deletion, and concurrent starts", async (t) => {
  const taskModules = await loadTask006Modules();
  const baseDir = await makeTempDir(t, "loomcode-lock-e2e-");
  const lockDir = join(baseDir, "locks");
  const cacheDir = join(baseDir, "ctx-storage-cache");
  await mkdir(cacheDir, { recursive: true });
  await writeFile(join(cacheDir, "active-run.json"), '{"runId":"run-1"}\n', "utf8");
  const clock = makeManualClock("2026-12-19T10:00:00.000Z");
  const guardPath = join(lockDir, "loomcode-test.guard");
  const makeManager = () =>
    new taskModules.fileLock.FileLockManager({
      lockDir,
      projectId: "loomcode-test",
      guard: new taskModules.fileLock.FileGuard({ guardPath, retryDelayMs: 2 }),
      clock,
      leaseMs: 5_000,
      hostname: "test-host",
      ownerLiveness: () => true,
    });
  const first = makeManager();
  const lease = await first.acquire({
    owner: { pid: 4242, host: "test-host" },
    taskId: "task-006",
  });
  assert.equal(lease.token, 1);
  assert.equal(lease.record.taskId, "task-006");

  // Simulate deleting the plugin runtime cache and reloading the plugin.
  await rm(cacheDir, { recursive: true, force: true });
  const reloaded = makeManager();
  const inspected = await reloaded.inspect();
  assert.deepEqual(inspected.lock, lease.record);
  assert.equal(inspected.stale, false);
  await assert.rejects(
    () => reloaded.acquire({ owner: { pid: 777, host: "test-host" }, taskId: "task-007" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD"),
  );
  clock.advance(1000);
  const renewed = await reloaded.renew(lease.token);
  assert.equal(renewed.record.heartbeatAt, "2026-12-19T10:00:01.000Z");
  await assert.rejects(
    () => first.runFenced(2, () => "stale"),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );
  assert.equal(await reloaded.release(lease.token), true);
  assert.equal(await first.release(lease.token), false);

  // Concurrent starts across two manager instances sharing the persistent guard file.
  const racers = [makeManager(), makeManager()];
  const results = await Promise.allSettled(
    racers.map((manager) =>
      manager.acquire({ owner: { pid: 800, host: "test-host" }, taskId: "task-006" }),
    ),
  );
  const winners = results.filter(
    (result): result is PromiseFulfilledResult<LockLease> => result.status === "fulfilled",
  );
  const losers = results.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.equal(winners[0].value.token, 2);
  assertTask006Error(losers[0].reason, "LOCK_HELD");
  assert.equal(await racers[0].release(2), true);
  assert.equal(await readFile(join(lockDir, "loomcode-test.fencing"), "utf8"), "2");
});

test("Reconciler derives durable active task state and blocks concurrent task locks", async (t) => {
  const [taskModules, workspaceModules] = await Promise.all([
    loadTask006Modules(),
    loadWorkspaceModules(),
  ]);
  const { baseDir, repoDir, adapter } = await setUpRepo(t, workspaceModules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  await createInitialCommit(adapter, repoDir, {
    "README.md": "baseline\n",
    ".loom/config.json": "{}\n",
    ".loom/evidence/tdd/task-006-bootstrap.md": "# Bootstrap TDD Evidence: task-006\n",
  });
  await adapter.branch(repoDir, "task/task-006-lock-resume", { startPoint: "main" });
  const github = new FakeGitHubGateway({
    repository: REPOSITORY,
    branches: {
      main: { commitSha: "a".repeat(40) },
      "release/v0.1.0": { commitSha: "b".repeat(40) },
      "task/task-006-lock-resume": { commitSha: "c".repeat(40) },
    },
    pullRequests: [
      {
        number: 12,
        title: "Task 006",
        body: "body",
        state: "open",
        draft: false,
        merged: false,
        mergedAt: null,
        mergeCommitSha: null,
        baseBranch: "release/v0.1.0",
        baseSha: "b".repeat(40),
        headBranch: "task/task-006-lock-resume",
        headSha: "c".repeat(40),
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/12",
        mergeable: true,
        mergeableState: "clean",
      },
    ],
  });
  const reconciler = new taskModules.reconciler.Reconciler({
    repoDir,
    workspace: new workspaceModules.fsWorkspace.FsWorkspaceStore({ root: repoDir }),
    git: adapter,
    github,
    repository: REPOSITORY,
    remote: "origin",
    fetchRemote: false,
  });
  const activeTask = await reconciler.deriveActiveTask();
  assert.equal(activeTask?.taskId, "task-006");
  assert.equal(activeTask?.state, "active");
  assert.equal(activeTask?.prNumber, 12);

  const lockDir = join(baseDir, "locks");
  const manager = new taskModules.fileLock.FileLockManager({
    lockDir,
    projectId: "loomcode-test",
    guard: new taskModules.fileLock.FileGuard({
      guardPath: join(lockDir, "loomcode-test.guard"),
      retryDelayMs: 2,
    }),
    clock: makeManualClock(),
    leaseMs: 5_000,
    hostname: "test-host",
    ownerLiveness: () => true,
    deriveActiveTask: () => reconciler.deriveActiveTask(),
  });
  await assert.rejects(
    () => manager.acquire({ owner: { pid: 4242, host: "test-host" }, taskId: "task-007" }),
    (error: unknown) => {
      assertTask006Error(error, "LOCK_HELD", /task-006/);
      const context = (error as { context?: Record<string, unknown> }).context;
      assert.equal(
        (context?.activeTask as Record<string, unknown> | undefined)?.taskId,
        "task-006",
      );
      return true;
    },
  );
  assert.equal((await manager.inspect()).lock, null);
});

test("Reconciler rebuilds projections from signed evidence, reconciles GitHub state, and cleans up merged task branches idempotently", async (t) => {
  const [taskModules, workspaceModules, keyModules, evidenceModule] = await Promise.all([
    loadTask006Modules(),
    loadWorkspaceModules(),
    loadKeyModules(),
    loadEvidenceModule(),
  ]);
  const { baseDir, repoDir, adapter } = await setUpRepo(t, workspaceModules.gitCli.GitCliAdapter);
  const requirementsPath = ".loom/requirements/requirements.md";
  const architecturePath = ".loom/architecture/architecture.md";
  const requirementsApprovalPath = ".loom/evidence/approvals/requirements-r5.md";
  const architectureApprovalPath = ".loom/evidence/approvals/architecture-r7.md";
  const requirementsContent = await readFile(join(repoRoot, requirementsPath), "utf8");
  const architectureContent = await readFile(join(repoRoot, architecturePath), "utf8");
  const requirementsApproval = await readFile(join(repoRoot, requirementsApprovalPath), "utf8");
  const architectureApproval = await readFile(join(repoRoot, architectureApprovalPath), "utf8");
  const designPath = ".loom/design/design.md";
  const designContent = artifactDoc("design", 10, "draft");
  const planPath = ".loom/releases/v0.1.0/plan.md";
  const planContent = artifactDoc("release-plan", 10);
  const backlogPath = ".loom/releases/v0.1.0/backlog.md";
  const backlogContent = artifactDoc("backlog", 10);
  const changePath = ".loom/changes/change-1.md";
  const changeContent = artifactDoc("change-1", 1);

  const baseCommit = await createInitialCommit(adapter, repoDir, {
    "README.md": "baseline\n",
    ".loom/config.json": "{}\n",
    [requirementsPath]: requirementsContent,
    [architecturePath]: architectureContent,
    [requirementsApprovalPath]: requirementsApproval,
    [architectureApprovalPath]: architectureApproval,
    [designPath]: designContent,
    [planPath]: planContent,
    [backlogPath]: backlogContent,
    [changePath]: changeContent,
    ".loom/tasks/task-001/task.md": taskDoc("task-001", "task/task-001-baseline"),
    ".loom/tasks/task-002/task.md": taskDoc("task-002", "task/task-002-keys"),
    ".loom/tasks/task-010/task.md": taskDoc("task-010", "task/task-010-later"),
    ".loom/evidence/tdd/task-001-bootstrap.md": "# Bootstrap TDD Evidence: task-001\n",
    ".loom/evidence/verification/task-001-bootstrap.md":
      "# Bootstrap Verification Evidence: task-001\n",
    ".loom/evidence/reviews/pr-4-r1.md":
      "# Independent Review: PR #4, Round 1\n\n- Verdict: `APPROVED`\n",
    ".loom/evidence/tdd/task-002-bootstrap.md": "# Bootstrap TDD Evidence: task-002\n",
    ".loom/evidence/verification/task-002-bootstrap.md":
      "# Bootstrap Verification Evidence: task-002\n",
    ".loom/evidence/reviews/pr-5-r1.md":
      "# Independent Review: PR #5, Round 1\n\n- Verdict: `APPROVED`\n",
    ".loom/evidence/tdd/task-010-bootstrap.md": "# Bootstrap TDD Evidence: task-010\n",
    ".loom/evidence/verification/task-010-bootstrap.md":
      "# Bootstrap Verification Evidence: task-010\n",
    ".loom/evidence/reviews/pr-30-r1.md":
      "# Independent Review: PR #30, Round 1\n\n- Verdict: `APPROVED`\n",
  });
  await adapter.branch(repoDir, "release/v0.1.0", { startPoint: "main" });
  await adapter.checkout(repoDir, "release/v0.1.0");

  await adapter.branch(repoDir, "task/task-001-baseline", { startPoint: baseCommit });
  await adapter.checkout(repoDir, "task/task-001-baseline");
  const taskHead = await commitFiles(
    adapter,
    repoDir,
    { "src/task-001.txt": "task 001 work\n" },
    "feat: task-001 work",
  );
  await adapter.push(repoDir, "task/task-001-baseline");
  await adapter.checkout(repoDir, "release/v0.1.0");
  const mergeCommit = await adapter.merge(repoDir, "task/task-001-baseline", {
    message: "Merge task-001",
  });
  await adapter.push(repoDir, "release/v0.1.0");

  await adapter.branch(repoDir, "task/backlog-010-plan", { startPoint: mergeCommit });
  await adapter.checkout(repoDir, "task/backlog-010-plan");
  const reviewHead = await commitFiles(
    adapter,
    repoDir,
    { [backlogPath]: artifactDoc("backlog", 11) },
    "docs: revise backlog for review",
  );
  const reviewSubjectTree = await adapter.subjectTreeSha(repoDir, reviewHead);
  await adapter.push(repoDir, "task/backlog-010-plan");
  await adapter.checkout(repoDir, "release/v0.1.0");

  const worktreePath = join(baseDir, "worktrees/task-001");
  await mkdir(dirname(worktreePath), { recursive: true });
  await adapter.worktreeAdd(repoDir, worktreePath, { branch: "task/task-001-baseline" });
  assert.equal(await adapter.status(worktreePath), "");

  const github = new FakeGitHubGateway({
    repository: REPOSITORY,
    branches: {
      main: { commitSha: baseCommit },
      "release/v0.1.0": { commitSha: mergeCommit },
      "task/task-001-baseline": { commitSha: taskHead },
      "task/backlog-010-plan": { commitSha: reviewHead },
    },
    pullRequests: [
      {
        number: 4,
        title: "Task 001",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:00:00.000Z",
        mergeCommitSha: mergeCommit,
        baseBranch: "release/v0.1.0",
        baseSha: baseCommit,
        headBranch: "task/task-001-baseline",
        headSha: taskHead,
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/4",
        mergeable: true,
        mergeableState: "clean",
      },
      {
        number: 5,
        title: "Task 002",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:05:00.000Z",
        mergeCommitSha: "6".repeat(40),
        baseBranch: "release/v0.1.0",
        baseSha: baseCommit,
        headBranch: "task/task-002-keys",
        headSha: "2".repeat(40),
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/5",
        mergeable: true,
        mergeableState: "clean",
      },
      {
        number: 10,
        title: "Backlog revision",
        body: "body",
        state: "open",
        draft: false,
        merged: false,
        mergedAt: null,
        mergeCommitSha: null,
        baseBranch: "release/v0.1.0",
        baseSha: mergeCommit,
        headBranch: "task/backlog-010-plan",
        headSha: reviewHead,
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/10",
        mergeable: true,
        mergeableState: "clean",
      },
      {
        number: 30,
        title: "Later task",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:30:00.000Z",
        mergeCommitSha: "3".repeat(40),
        baseBranch: "release/v0.1.0",
        baseSha: baseCommit,
        headBranch: "task/task-010-later",
        headSha: "4".repeat(40),
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/30",
        mergeable: true,
        mergeableState: "clean",
      },
    ],
    tags: [
      {
        name: "v0.1.0",
        commitSha: mergeCommit,
        annotated: true,
        message: "v0.1.0",
        tagObjectSha: "5".repeat(40),
      },
    ],
  });
  const posted = await github.postReview(10, {
    round: 1,
    subjectTreeSha: reviewSubjectTree,
    commitSha: reviewHead,
    verdict: "approved",
    body: "Independent review approved.",
  });
  const githubCallsAfterSetup = github.calls.length;

  const keySetup = await initializeTestProvider(keyModules, baseDir, defaultInteractiveCallbacks());
  const reviewPayload = {
    prNumber: 10,
    round: 1,
    baseCommitSha: mergeCommit,
    headCommitSha: reviewHead,
    subjectTreeSha: reviewSubjectTree,
    verdict: "approved",
    findings: [],
    reviewerSessionId: "ses_reviewer",
    githubReviewId: posted.githubReviewId,
    githubCommentId: posted.githubCommentId,
    githubMarker: posted.marker,
    bodyDigest: posted.bodyDigest,
    reviewedAt: "2026-12-19T10:00:00.000Z",
  };
  const reviewEnvelope = await keySetup.provider.signPlugin(
    evidenceModule.DOMAINS.pluginReview,
    reviewPayload,
  );
  const verificationPayload = {
    checkName: "unit",
    command: ["node", "--test", "test/unit"],
    exitCode: 0,
    passed: true,
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:00:01.000Z",
    commitSha: reviewHead,
    baseCommitSha: mergeCommit,
    treeKind: "subject",
    boundTreeSha: reviewSubjectTree,
    subjectTreeSha: reviewSubjectTree,
    outputSummary: "ok",
    runId: "run-1",
  };
  const verificationEnvelope = await keySetup.provider.signPlugin(
    evidenceModule.DOMAINS.pluginVerification,
    verificationPayload,
  );
  const verificationPath = `.loom/evidence/verification/${reviewSubjectTree}-run-1.json`;
  const designSha = evidenceModule.sha256Hex(designContent);
  const proof = await makeApprovalProof(evidenceModule, keySetup.provider, {
    target: {
      kind: "approval",
      artifact: designPath,
      documentId: "design",
      revision: 10,
      contentSha256: designSha,
    },
  });
  const approvalPayload = approvalPayloadFor(proof.proof, proof.proofDigest, {
    artifact: designPath,
    documentId: "design",
    revision: 10,
    contentSha256: designSha,
    commitSha: baseCommit,
    baseCommitSha: baseCommit,
    prNumber: 10,
    approvedAt: "2026-12-19T10:00:01.000Z",
  });
  const approvalEnvelope = await keySetup.provider.signDeveloper(
    evidenceModule.DOMAINS.developerApproval,
    approvalPayload,
    proof.proof,
  );
  const tamperedReview = structuredClone(reviewEnvelope) as {
    payload: Record<string, unknown>;
  };
  tamperedReview.payload = { ...tamperedReview.payload, verdict: "changes_requested" };
  await makeOwnershipProjection(repoDir, [
    {
      repository: REPOSITORY,
      branch: "task/task-001-baseline",
      remote: "origin",
      ownerRole: "author",
      taskId: "task-001",
      prNumber: 4,
      createdFromCommitSha: baseCommit,
      reviewedHeadCommit: taskHead,
      mergedPrNumber: 4,
      recordedAt: "2026-12-19T10:00:00.000Z",
    },
  ]);
  const branchesContent = await readFile(
    join(repoDir, ".loom/evidence/state/branches.json"),
    "utf8",
  );
  const evidenceCommit = await commitFiles(
    adapter,
    repoDir,
    {
      ".loom/evidence/state/branches.json": branchesContent,
      ".loom/evidence/approvals/design-r10.json": `${JSON.stringify(approvalEnvelope, null, 2)}\n`,
      ".loom/evidence/reviews/pr-10-r1.json": `${JSON.stringify(reviewEnvelope, null, 2)}\n`,
      ".loom/evidence/reviews/pr-10-tampered.json": `${JSON.stringify(tamperedReview, null, 2)}\n`,
      [verificationPath]: `${JSON.stringify(verificationEnvelope, null, 2)}\n`,
    },
    "docs: add signed evidence",
  );
  await adapter.push(repoDir, "release/v0.1.0");

  const lockDir = join(baseDir, "locks");
  const lockClock = makeManualClock("2026-12-19T10:00:00.000Z");
  const lockManager = new taskModules.fileLock.FileLockManager({
    lockDir,
    projectId: "loomcode-test",
    guard: new taskModules.fileLock.FileGuard({
      guardPath: join(lockDir, "loomcode-test.guard"),
      retryDelayMs: 2,
    }),
    clock: lockClock,
    leaseMs: 1_000,
    hostname: "test-host",
    ownerLiveness: () => false,
    runIdGenerator: () => "run-stale",
  });
  const staleLease = await lockManager.acquire({
    owner: { pid: 4242, host: "test-host" },
    taskId: "task-009",
  });
  assert.equal(staleLease.token, 1);
  lockClock.advance(2_000);

  const workspace = new workspaceModules.fsWorkspace.FsWorkspaceStore({ root: repoDir });
  const reconciler = new taskModules.reconciler.Reconciler({
    repoDir,
    workspace,
    git: adapter,
    github,
    keys: keySetup.provider,
    lock: lockManager,
    repository: REPOSITORY,
    remote: "origin",
    writeState: false,
  });
  const report = await reconciler.reconcile();
  assert.equal(report.fetched, true);
  assert.equal(report.recovered.staleLock?.taskId, "task-009");
  assert.equal((await lockManager.inspect()).lock, null);
  assert.equal(report.cleanupPending, false);
  assert.equal(report.cleanup.pending, false);
  assert.equal(report.activeTask, null);
  assert.equal(report.recovered.cleanedTargets.includes("task/task-001-baseline"), true);
  assert.equal(report.recovered.pendingCleanup.length, 0);
  const cleanupTarget = report.cleanup.targets.find(
    (target) => target.branch === "task/task-001-baseline",
  );
  assert.equal(cleanupTarget?.cleanupStatus, "completed");
  assert.equal(cleanupTarget?.mergedPrNumber, 4);
  assert.equal(cleanupTarget?.reviewedHeadCommit, taskHead);
  await assert.rejects(() => stat(worktreePath), { code: "ENOENT" });
  await assert.rejects(
    () => adapter.revParse(repoDir, "refs/heads/task/task-001-baseline"),
    /Git command failed/,
  );
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/task/task-001-baseline", { headsOnly: true }),
    [],
  );

  const findArtifact = (path: string, revision?: number) =>
    report.artifacts.artifacts.find(
      (entry) =>
        entry.key.path === path && (revision === undefined || entry.key.revision === revision),
    );
  const requirements = findArtifact(requirementsPath);
  assert.equal(requirements?.lifecycle, "approved");
  assert.deepEqual(requirements?.provenance.approvals, [requirementsApprovalPath]);
  assert.deepEqual(requirements?.provenance.pullRequests, [1]);
  const architecture = findArtifact(architecturePath);
  assert.equal(architecture?.lifecycle, "approved");
  assert.deepEqual(architecture?.provenance.approvals, [architectureApprovalPath]);
  const design = findArtifact(designPath);
  assert.equal(design?.lifecycle, "approved");
  assert.equal(design?.category, "completed");
  assert.deepEqual(design?.provenance.approvals, [".loom/evidence/approvals/design-r10.json"]);
  assert.deepEqual(design?.provenance.pullRequests, [10]);
  const backlog = findArtifact(backlogPath);
  assert.equal(backlog?.lifecycle, "reviewed");
  assert.deepEqual(backlog?.provenance.reviews, [".loom/evidence/reviews/pr-10-r1.json"]);
  assert.ok(backlog?.provenance.verification.includes(verificationPath));
  const taskOne = findArtifact(".loom/tasks/task-001/task.md");
  assert.equal(taskOne?.lifecycle, "merged");
  assert.deepEqual(taskOne?.provenance.tdd, [".loom/evidence/tdd/task-001-bootstrap.md"]);
  assert.deepEqual(taskOne?.provenance.verification, [
    ".loom/evidence/verification/task-001-bootstrap.md",
  ]);
  assert.deepEqual(taskOne?.provenance.reviews, [".loom/evidence/reviews/pr-4-r1.md"]);
  assert.deepEqual(taskOne?.provenance.commits, [mergeCommit]);
  const taskTwo = findArtifact(".loom/tasks/task-002/task.md");
  assert.equal(taskTwo?.lifecycle, "merged");
  assert.equal(taskTwo?.category, "completed");
  const taskTen = findArtifact(".loom/tasks/task-010/task.md");
  assert.equal(taskTen?.lifecycle, "draft");
  assert.equal(taskTen?.category, "pending");

  assert.ok(
    report.verifiedEvidence[evidenceModule.DOMAINS.pluginReview]?.includes(
      ".loom/evidence/reviews/pr-10-r1.json",
    ),
  );
  assert.ok(
    report.verifiedEvidence[evidenceModule.DOMAINS.pluginVerification]?.includes(verificationPath),
  );
  assert.ok(
    report.verifiedEvidence[evidenceModule.DOMAINS.developerApproval]?.includes(
      ".loom/evidence/approvals/design-r10.json",
    ),
  );
  assert.ok(
    report.staleEvidence.some(
      (entry) =>
        entry.path === ".loom/evidence/reviews/pr-10-tampered.json" &&
        /signature|verification/i.test(entry.reason),
    ),
  );
  assert.ok(
    report.staleEvidence.some(
      (entry) =>
        entry.path === ".loom/evidence/tdd/task-010-bootstrap.md" &&
        /bootstrap|009|unsigned/i.test(entry.reason),
    ),
  );
  assert.ok(report.blockers.some((blocker) => blocker.code === "EVIDENCE_INVALID"));
  const reconciledReview = report.reconciled.reviews.find((review) => review.prNumber === 10);
  assert.equal(reconciledReview?.matched, true);
  assert.equal(reconciledReview?.githubReviewId, posted.githubReviewId);
  assert.equal(reconciledReview?.githubCommentId, posted.githubCommentId);
  assert.ok(report.reconciled.pullRequests.some((pull) => pull.number === 4 && pull.merged));
  assert.ok(report.reconciled.tags.some((tag) => tag.name === "v0.1.0"));
  assert.deepEqual(report.resumed.existingTags, ["v0.1.0"]);
  assert.ok(report.resumed.existingPullRequests.includes(4));
  assert.ok(report.resumed.existingMerges.includes(4));
  assert.ok(report.resumed.existingMerges.includes(30));
  assert.ok(report.resumed.existingReviews.includes(".loom/evidence/reviews/pr-10-r1.json"));
  assert.equal(report.projections.artifacts.status, "missing");
  assert.equal(report.projections.cleanup.status, "missing");
  assert.equal(report.rebuilt.artifacts, true);
  assert.equal(report.rebuilt.cleanup, true);
  await assert.rejects(() => stat(join(repoDir, ".loom/evidence/state/artifacts.json")), {
    code: "ENOENT",
  });
  await assert.rejects(() => stat(join(repoDir, ".loom/evidence/state/cleanup.json")), {
    code: "ENOENT",
  });

  const mutations = github.calls
    .slice(githubCallsAfterSetup)
    .map((call) => call.method)
    .filter((method) =>
      [
        "createPullRequest",
        "updatePullRequest",
        "postReview",
        "mergePullRequest",
        "createTag",
      ].includes(method),
    );
  assert.deepEqual(mutations, []);

  const second = await reconciler.reconcile();
  assert.equal(second.recovered.staleLock, null);
  assert.deepEqual(second.recovered.cleanedTargets, []);
  assert.deepEqual(second.resumed.existingTags, ["v0.1.0"]);
  assert.equal(second.activeTask, null);
  assert.equal(second.cleanupPending, false);
  const status = await reconciler.status();
  assert.equal(status.cleanupPending, false);
  assert.equal(status.activeTask, null);
  assert.ok(status.nextAction.length > 0);
  assert.equal(status.artifacts.artifacts.length, report.artifacts.artifacts.length);
  const resumed = await reconciler.resume();
  assert.equal(resumed.cleanupPending, false);
  assert.deepEqual(resumed.recovered.cleanedTargets, []);
  const mutationsAfterResume = github.calls
    .slice(githubCallsAfterSetup)
    .map((call) => call.method)
    .filter((method) =>
      [
        "createPullRequest",
        "updatePullRequest",
        "postReview",
        "mergePullRequest",
        "createTag",
      ].includes(method),
    );
  assert.deepEqual(mutationsAfterResume, []);

  // Rebuild in an isolated worktree, detect drift/tamper, and persist state there only.
  const stateWorktree = join(baseDir, "worktrees/state-rebuild");
  await mkdir(dirname(stateWorktree), { recursive: true });
  await adapter.worktreeAdd(repoDir, stateWorktree, { detach: true, startPoint: evidenceCommit });
  const stateWorkspace = new workspaceModules.fsWorkspace.FsWorkspaceStore({
    root: stateWorktree,
  });
  await stateWorkspace.writeFile(
    ".loom/evidence/state/artifacts.json",
    JSON.stringify({ version: 1, artifacts: [] }),
  );
  await stateWorkspace.writeFile(".loom/evidence/state/cleanup.json", "{bad json");
  const stateReconciler = new taskModules.reconciler.Reconciler({
    repoDir: stateWorktree,
    workspace: stateWorkspace,
    git: adapter,
    github,
    keys: keySetup.provider,
    repository: REPOSITORY,
    remote: "origin",
    writeState: false,
  });
  const drifted = await stateReconciler.reconcile();
  assert.equal(drifted.projections.artifacts.status, "drifted");
  assert.equal(drifted.projections.cleanup.status, "tampered");
  assert.equal(drifted.rebuilt.artifacts, true);
  assert.equal(drifted.rebuilt.cleanup, true);
  assert.equal(
    drifted.artifacts.artifacts.find((entry) => entry.key.path === designPath)?.lifecycle,
    "approved",
  );
  const persistingReconciler = new taskModules.reconciler.Reconciler({
    repoDir: stateWorktree,
    workspace: stateWorkspace,
    git: adapter,
    github,
    keys: keySetup.provider,
    repository: REPOSITORY,
    remote: "origin",
    writeState: true,
  });
  const persisted = await persistingReconciler.reconcile();
  assert.equal(persisted.projections.artifacts.status, "drifted");
  assert.equal(persisted.projections.cleanup.status, "tampered");
  assert.equal(persisted.rebuilt.artifacts, true);
  assert.equal(persisted.rebuilt.cleanup, true);
  const storedArtifacts = JSON.parse(
    await stateWorkspace.readFile(".loom/evidence/state/artifacts.json"),
  ) as Record<string, unknown>;
  assert.deepEqual(storedArtifacts, persisted.artifacts);
  const storedCleanup = JSON.parse(
    await stateWorkspace.readFile(".loom/evidence/state/cleanup.json"),
  ) as Record<string, unknown>;
  assert.deepEqual(storedCleanup, persisted.cleanup);
  await assert.rejects(() => stat(join(repoDir, ".loom/evidence/state/artifacts.json")), {
    code: "ENOENT",
  });
  const current = await stateReconciler.reconcile();
  assert.equal(current.projections.artifacts.status, "current");
  assert.equal(current.projections.cleanup.status, "current");
  assert.equal(current.rebuilt.artifacts, false);
  assert.equal(current.rebuilt.cleanup, false);
  assert.equal(await adapter.revParse(stateWorktree, "HEAD"), evidenceCommit);
});

test("Reconciler reports dirty worktree cleanup-pending and resumes cleanup idempotently after resolution", async (t) => {
  const [taskModules, workspaceModules] = await Promise.all([
    loadTask006Modules(),
    loadWorkspaceModules(),
  ]);
  const { baseDir, repoDir, adapter } = await setUpRepo(t, workspaceModules.gitCli.GitCliAdapter);
  const baseCommit = await createInitialCommit(adapter, repoDir, {
    "README.md": "baseline\n",
    ".loom/config.json": "{}\n",
    ".loom/tasks/task-002/task.md": taskDoc("task-002", "task/task-002-keys"),
    ".loom/evidence/tdd/task-002-bootstrap.md": "# Bootstrap TDD Evidence: task-002\n",
    ".loom/evidence/verification/task-002-bootstrap.md":
      "# Bootstrap Verification Evidence: task-002\n",
    ".loom/evidence/reviews/pr-5-r1.md":
      "# Independent Review: PR #5, Round 1\n\n- Verdict: `APPROVED`\n",
  });
  await adapter.branch(repoDir, "release/v0.1.0", { startPoint: "main" });
  await adapter.checkout(repoDir, "release/v0.1.0");
  await adapter.branch(repoDir, "task/task-002-keys", { startPoint: baseCommit });
  await adapter.checkout(repoDir, "task/task-002-keys");
  const taskHead = await commitFiles(
    adapter,
    repoDir,
    { "src/task-002.txt": "task 002 work\n" },
    "feat: task-002 work",
  );
  await adapter.push(repoDir, "task/task-002-keys");
  await adapter.checkout(repoDir, "release/v0.1.0");
  const mergeCommit = await adapter.merge(repoDir, "task/task-002-keys", {
    message: "Merge task-002",
  });
  await makeOwnershipProjection(repoDir, [
    {
      repository: REPOSITORY,
      branch: "task/task-002-keys",
      remote: "origin",
      ownerRole: "author",
      taskId: "task-002",
      prNumber: 5,
      createdFromCommitSha: baseCommit,
      reviewedHeadCommit: taskHead,
      mergedPrNumber: 5,
      recordedAt: "2026-12-19T10:00:00.000Z",
    },
  ]);
  await adapter.add(repoDir, [".loom/evidence/state/branches.json"]);
  await adapter.commit(repoDir, "docs: record branch ownership");
  await adapter.push(repoDir, "release/v0.1.0");
  const worktreePath = join(baseDir, "worktrees/task-002");
  await mkdir(dirname(worktreePath), { recursive: true });
  await adapter.worktreeAdd(repoDir, worktreePath, { branch: "task/task-002-keys" });
  await writeRepoFile(worktreePath, "dirty.txt", "uncommitted\n");

  const github = new FakeGitHubGateway({
    repository: REPOSITORY,
    branches: {
      main: { commitSha: baseCommit },
      "release/v0.1.0": { commitSha: mergeCommit },
      "task/task-002-keys": { commitSha: taskHead },
    },
    pullRequests: [
      {
        number: 5,
        title: "Task 002",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:00:00.000Z",
        mergeCommitSha: mergeCommit,
        baseBranch: "release/v0.1.0",
        baseSha: baseCommit,
        headBranch: "task/task-002-keys",
        headSha: taskHead,
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/5",
        mergeable: true,
        mergeableState: "clean",
      },
    ],
  });
  const workspace = new workspaceModules.fsWorkspace.FsWorkspaceStore({ root: repoDir });
  const reconciler = new taskModules.reconciler.Reconciler({
    repoDir,
    workspace,
    git: adapter,
    github,
    repository: REPOSITORY,
    remote: "origin",
    writeState: false,
  });
  const blocked = await reconciler.reconcile();
  assert.equal(blocked.cleanupPending, true);
  assert.equal(blocked.cleanup.pending, true);
  assert.equal(blocked.activeTask?.state, "cleanup-pending");
  assert.equal(blocked.activeTask?.taskId, "task-002");
  const blockedTarget = blocked.cleanup.targets.find(
    (target) => target.branch === "task/task-002-keys",
  );
  assert.equal(blockedTarget?.cleanupStatus, "blocked");
  assert.ok(blockedTarget?.blockers.some((blocker) => blocker.code === "WORKTREE_DIRTY"));
  assert.ok(blocked.recovered.pendingCleanup.includes("task/task-002-keys"));
  assert.deepEqual(blocked.recovered.cleanedTargets, []);
  assert.ok(await stat(worktreePath));
  assert.equal(await readFile(join(worktreePath, "dirty.txt"), "utf8"), "uncommitted\n");
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/task/task-002-keys", { headsOnly: true })).length,
    1,
  );
  const blockedStatus = await reconciler.status();
  assert.equal(blockedStatus.category, "blocked");
  assert.equal(blockedStatus.cleanupPending, true);
  assert.match(blockedStatus.nextAction, /cleanup|dirty|resume/i);

  const lockDir = join(baseDir, "locks");
  const lockManager = new taskModules.fileLock.FileLockManager({
    lockDir,
    projectId: "loomcode-test",
    guard: new taskModules.fileLock.FileGuard({
      guardPath: join(lockDir, "loomcode-test.guard"),
      retryDelayMs: 2,
    }),
    clock: makeManualClock(),
    leaseMs: 5_000,
    hostname: "test-host",
    ownerLiveness: () => true,
    deriveActiveTask: () => reconciler.deriveActiveTask(),
  });
  await assert.rejects(
    () => lockManager.acquire({ owner: { pid: 4242, host: "test-host" }, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD", /task-002|cleanup/i),
  );

  // Developer resolves the dirty worktree manually, then resume retries cleanup.
  await rm(join(worktreePath, "dirty.txt"));
  const resumed = await reconciler.resume();
  assert.equal(resumed.cleanupPending, false);
  assert.equal(resumed.cleanup.pending, false);
  assert.equal(resumed.activeTask, null);
  assert.deepEqual(resumed.recovered.cleanedTargets, ["task/task-002-keys"]);
  await assert.rejects(() => stat(worktreePath), { code: "ENOENT" });
  await assert.rejects(
    () => adapter.revParse(repoDir, "refs/heads/task/task-002-keys"),
    /Git command failed/,
  );
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/task/task-002-keys", { headsOnly: true }),
    [],
  );
  const again = await reconciler.resume();
  assert.equal(again.cleanupPending, false);
  assert.deepEqual(again.recovered.cleanedTargets, []);
  const lease = await lockManager.acquire({
    owner: { pid: 4242, host: "test-host" },
    taskId: "task-006",
  });
  assert.equal(lease.token, 1);
  assert.equal(await lockManager.release(lease.token), true);
});

test("Reconciler refuses advanced or unowned branches and safely retries release-branch cleanup", async (t) => {
  const [taskModules, workspaceModules] = await Promise.all([
    loadTask006Modules(),
    loadWorkspaceModules(),
  ]);
  const { repoDir, adapter } = await setUpRepo(t, workspaceModules.gitCli.GitCliAdapter);
  const baseCommit = await createInitialCommit(adapter, repoDir, {
    "README.md": "baseline\n",
    ".loom/config.json": "{}\n",
  });
  await adapter.branch(repoDir, "release/v0.1.0", { startPoint: "main" });
  await adapter.checkout(repoDir, "release/v0.1.0");

  await adapter.branch(repoDir, "task/task-002-keys", { startPoint: baseCommit });
  await adapter.checkout(repoDir, "task/task-002-keys");
  const taskHead = await commitFiles(
    adapter,
    repoDir,
    { "src/task-002.txt": "task 002 work\n" },
    "feat: task-002 work",
  );
  await adapter.push(repoDir, "task/task-002-keys");
  await adapter.checkout(repoDir, "release/v0.1.0");
  const taskMerge = await adapter.merge(repoDir, "task/task-002-keys", {
    message: "Merge task-002",
  });
  await adapter.checkout(repoDir, "task/task-002-keys");
  const advancedHead = await commitFiles(
    adapter,
    repoDir,
    { "src/task-002-extra.txt": "advanced after merge\n" },
    "feat: advance branch after merge",
  );
  await adapter.push(repoDir, "task/task-002-keys");
  await adapter.checkout(repoDir, "release/v0.1.0");

  await adapter.branch(repoDir, "task/task-003-git", { startPoint: taskMerge });
  await adapter.checkout(repoDir, "task/task-003-git");
  const unownedHead = await commitFiles(
    adapter,
    repoDir,
    { "src/task-003.txt": "task 003 work\n" },
    "feat: task-003 work",
  );
  await adapter.push(repoDir, "task/task-003-git");
  await adapter.checkout(repoDir, "release/v0.1.0");
  const unownedMerge = await adapter.merge(repoDir, "task/task-003-git", {
    message: "Merge task-003",
  });

  const releaseHead = await adapter.revParse(repoDir, "release/v0.1.0");
  await adapter.checkout(repoDir, "main");
  const releaseMerge = await adapter.merge(repoDir, "release/v0.1.0", {
    message: "Release v0.1.0",
  });
  await adapter.push(repoDir, "main");
  await adapter.push(repoDir, "release/v0.1.0");
  await adapter.push(repoDir, "task/task-003-git");
  await adapter.checkout(repoDir, "release/v0.1.0");
  await makeOwnershipProjection(repoDir, [
    {
      repository: REPOSITORY,
      branch: "task/task-002-keys",
      remote: "origin",
      ownerRole: "author",
      taskId: "task-002",
      prNumber: 5,
      createdFromCommitSha: baseCommit,
      reviewedHeadCommit: taskHead,
      mergedPrNumber: 5,
      recordedAt: "2026-12-19T10:00:00.000Z",
    },
    {
      repository: REPOSITORY,
      branch: "release/v0.1.0",
      remote: "origin",
      ownerRole: "release",
      prNumber: 20,
      createdFromCommitSha: baseCommit,
      reviewedHeadCommit: releaseHead,
      mergedPrNumber: 20,
      recordedAt: "2026-12-19T10:00:00.000Z",
    },
  ]);

  const github = new FakeGitHubGateway({
    repository: REPOSITORY,
    branches: {
      main: { commitSha: releaseMerge },
      "release/v0.1.0": { commitSha: releaseHead },
      "task/task-002-keys": { commitSha: advancedHead },
      "task/task-003-git": { commitSha: unownedHead },
    },
    pullRequests: [
      {
        number: 5,
        title: "Task 002",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:00:00.000Z",
        mergeCommitSha: taskMerge,
        baseBranch: "release/v0.1.0",
        baseSha: baseCommit,
        headBranch: "task/task-002-keys",
        headSha: taskHead,
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/5",
        mergeable: true,
        mergeableState: "clean",
      },
      {
        number: 6,
        title: "Task 003",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:10:00.000Z",
        mergeCommitSha: unownedMerge,
        baseBranch: "release/v0.1.0",
        baseSha: taskMerge,
        headBranch: "task/task-003-git",
        headSha: unownedHead,
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/6",
        mergeable: true,
        mergeableState: "clean",
      },
      {
        number: 20,
        title: "Release v0.1.0",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:30:00.000Z",
        mergeCommitSha: releaseMerge,
        baseBranch: "main",
        baseSha: baseCommit,
        headBranch: "release/v0.1.0",
        headSha: releaseHead,
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/20",
        mergeable: true,
        mergeableState: "clean",
      },
    ],
    tags: [
      {
        name: "v0.1.0",
        commitSha: releaseMerge,
        annotated: true,
        message: "v0.1.0",
        tagObjectSha: "7".repeat(40),
      },
    ],
  });
  const workspace = new workspaceModules.fsWorkspace.FsWorkspaceStore({ root: repoDir });
  const reconciler = new taskModules.reconciler.Reconciler({
    repoDir,
    workspace,
    git: adapter,
    github,
    repository: REPOSITORY,
    remote: "origin",
    writeState: false,
  });
  const report = await reconciler.reconcile();
  assert.equal(report.cleanupPending, true);
  const advancedTarget = report.cleanup.targets.find(
    (target) => target.branch === "task/task-002-keys",
  );
  assert.ok(advancedTarget?.blockers.some((blocker) => blocker.code === "BRANCH_ADVANCED"));
  const unownedTarget = report.cleanup.targets.find(
    (target) => target.branch === "task/task-003-git",
  );
  assert.ok(unownedTarget?.blockers.some((blocker) => blocker.code === "BRANCH_UNOWNED"));
  const releaseTarget = report.cleanup.targets.find((target) => target.branch === "release/v0.1.0");
  assert.ok(releaseTarget?.blockers.some((blocker) => blocker.code === "BRANCH_CHECKED_OUT"));
  assert.deepEqual(report.recovered.cleanedTargets, []);
  assert.equal(await adapter.revParse(repoDir, "refs/heads/task/task-002-keys"), advancedHead);
  assert.equal(await adapter.revParse(repoDir, "refs/heads/task/task-003-git"), unownedHead);
  assert.equal(await adapter.revParse(repoDir, "HEAD"), releaseHead);
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/task/task-002-keys", { headsOnly: true })).length,
    1,
  );
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/task/task-003-git", { headsOnly: true })).length,
    1,
  );

  // Advanced and unowned branches stay blocked; after resolving the release checkout, resume
  // deletes only the verified merged release branch and leaves the tag and main untouched.
  await adapter.checkout(repoDir, "main");
  const resumed = await reconciler.resume();
  assert.ok(resumed.recovered.cleanedTargets.includes("release/v0.1.0"));
  await assert.rejects(
    () => adapter.revParse(repoDir, "refs/heads/release/v0.1.0"),
    /Git command failed/,
  );
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/release/v0.1.0", { headsOnly: true }),
    [],
  );
  assert.equal((await github.readTag("v0.1.0"))?.commitSha, releaseMerge);
  assert.equal(await adapter.revParse(repoDir, "HEAD"), releaseMerge);
  assert.equal(resumed.cleanupPending, true);
  assert.equal(await adapter.revParse(repoDir, "refs/heads/task/task-002-keys"), advancedHead);
  assert.equal(await adapter.revParse(repoDir, "refs/heads/task/task-003-git"), unownedHead);
  const releaseAgain = await reconciler.resume();
  assert.equal(releaseAgain.recovered.cleanedTargets.includes("release/v0.1.0"), false);
});

test("Verifier runs configured checks through the sandbox and producer in a real worktree", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const [taskModules, workspaceModules, keyModules, evidenceModule, sandboxModules] =
    await Promise.all([
      loadTask006Modules(),
      loadWorkspaceModules(),
      loadKeyModules(),
      loadEvidenceModule(),
      loadSandboxModules(),
    ]);
  const { baseDir, repoDir, adapter } = await setUpRepo(t, workspaceModules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  const baseCommit = await createInitialCommit(adapter, repoDir, {
    "README.md": "baseline\n",
    ".loom/config.json": "{}\n",
  });
  const keySetup = await initializeTestProvider(keyModules, baseDir);
  const protectedPaths = [
    keySetup.trustConfigPath,
    join(baseDir, "home/.config/opencode/loomcode"),
  ];
  const runner = new sandboxModules.sandboxProcess.SandboxedProcessRunner({ protectedPaths });
  const workspace = new workspaceModules.fsWorkspace.FsWorkspaceStore({ root: repoDir });
  const producer = new sandboxModules.verificationProducer.VerificationEvidenceProducer({
    runner,
    keys: keySetup.provider,
    workspace,
  });
  const verifier = new taskModules.verifier.Verifier({
    config: {
      checks: [
        {
          name: "format",
          argv: [process.execPath, "-e", "console.log('format-ok')"],
          requiredFor: ["task"],
          timeoutMs: 5000,
        },
        {
          name: "unit",
          argv: [process.execPath, "-e", "console.log('unit-ok')"],
          requiredFor: ["task"],
          timeoutMs: 5000,
        },
        {
          name: "e2e",
          argv: [process.execPath, "-e", "process.exit(3)"],
          requiredFor: ["task"],
          timeoutMs: 5000,
        },
      ],
    },
    git: adapter,
    producer,
  });
  const result = await verifier.verify({
    worktreeDir: repoDir,
    commitSha: baseCommit,
    baseCommitSha: baseCommit,
    prTypes: ["task"],
    runId: "verify-run",
  });
  const subjectTree = await adapter.subjectTreeSha(repoDir, baseCommit);
  assert.equal(result.passed, false);
  assert.deepEqual(result.failedChecks, ["e2e"]);
  assert.equal(result.treeKind, "subject");
  assert.equal(result.subjectTreeSha, subjectTree);
  assert.equal("candidateTreeSha" in result, false);
  assert.equal(result.results.length, 3);
  assert.equal(result.evidencePaths.length, 3);
  for (const evidencePath of result.evidencePaths) {
    assert.ok(evidencePath.startsWith(`.loom/evidence/verification/${subjectTree}-verify-run-`));
    const stored = JSON.parse(await workspace.readFile(evidencePath)) as Record<string, unknown>;
    assert.equal(stored.domain, evidenceModule.DOMAINS.pluginVerification);
    evidenceModule.verifySignedEnvelope(
      stored,
      (domain, payload, signature, fingerprint) =>
        keySetup.provider.verifyPlugin(domain, payload, signature, fingerprint),
      {
        domain: evidenceModule.DOMAINS.pluginVerification,
        signerKind: "plugin",
        fingerprint: keySetup.provider.pluginKeyFingerprint(),
        validatePayload: evidenceModule.validateVerificationPayload,
      },
    );
  }
  assert.equal(await adapter.subjectTreeSha(repoDir, baseCommit), subjectTree);
  assert.match(await adapter.status(repoDir), /\.loom\/evidence\/verification\//);
});
