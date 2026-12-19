import assert from "node:assert/strict";
import { test } from "node:test";

import { assertTask006Error, loadTask006Modules } from "../helpers/task006.ts";

function artifactDoc(documentId: string, revision: number): string {
  return [
    "# Artifact",
    "",
    `- Document ID: \`${documentId}\``,
    `- Revision: \`${revision}\``,
    "- Target release: `v0.1.0`",
    "",
    "Body content.",
    "",
  ].join("\n");
}

function createWorkspace(
  initial: Record<string, string> = {},
  options: { failReads?: string[] } = {},
) {
  const files = new Map(Object.entries(initial));
  const failReads = new Set(options.failReads ?? []);
  const calls = { writeFile: [] as string[] };
  return {
    root: "/tmp/loomcode-reconciler-test",
    files,
    calls,
    async writeFile(path: string, content: string | Uint8Array): Promise<string> {
      calls.writeFile.push(path);
      files.set(
        path,
        typeof content === "string" ? content : Buffer.from(content).toString("utf8"),
      );
      return path;
    },
    async readFile(path: string): Promise<string> {
      if (failReads.has(path)) {
        throw new Error(`unable to read workspace file ${path}`);
      }
      const value = files.get(path);
      if (value === undefined) {
        throw new Error(`missing workspace file ${path}`);
      }
      return value;
    },
    async deleteFile(path: string): Promise<void> {
      files.delete(path);
    },
    async exists(path: string): Promise<boolean> {
      return files.has(path);
    },
    async ensureDir(path: string): Promise<string> {
      return path;
    },
    async listEvidence(): Promise<string[]> {
      return [...files.keys()].filter((path) => path.startsWith(".loom/evidence/")).sort();
    },
    async resolvePath(path: string): Promise<string> {
      return path;
    },
    async stage(): Promise<void> {},
  };
}

function createGit(overrides: Record<string, unknown> = {}) {
  const git = {
    run: async (args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
      if (args[0] === "ls-files") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (args[0] === "for-each-ref") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (args[0] === "diff") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      throw new Error(`unexpected git command ${args.join(" ")}`);
    },
    fetch: async () => ({ stdout: "", stderr: "" }),
    worktreeList: async () => [],
    revParse: async () => {
      throw new Error("ref not found");
    },
    lsRemote: async () => [],
    branchDelete: async () => false,
    remoteBranchDelete: async () => false,
    worktreeRemove: async () => undefined,
    isAncestor: async () => false,
    subjectTreeSha: async () => "a".repeat(40),
    tagList: async () => [],
    ...overrides,
  };
  return git;
}

function validReviewEnvelope(signature: string): string {
  return JSON.stringify({
    version: 1,
    domain: "loomcode/plugin-review/v1",
    signer: { kind: "plugin", fingerprint: "f".repeat(64) },
    payload: {
      prNumber: 12,
      round: 1,
      baseCommitSha: "1".repeat(40),
      headCommitSha: "2".repeat(40),
      subjectTreeSha: "3".repeat(40),
      verdict: "approved",
      findings: [],
      reviewerSessionId: "ses_reviewer",
      githubReviewId: "100",
      githubCommentId: "200",
      githubMarker: "<!-- loomcode:review:12:1:3333333333333333333333333333333333333333 -->",
      bodyDigest: "4".repeat(64),
      reviewedAt: "2026-12-19T10:00:00.000Z",
    },
    signature,
  });
}

test("Reconciler validates constructor options before use", async () => {
  const { reconciler } = await loadTask006Modules();
  const workspace = createWorkspace();
  const git = createGit();
  for (const options of [
    null,
    {},
    { repoDir: "", workspace, git },
    { repoDir: "/tmp/repo", workspace: {}, git },
    { repoDir: "/tmp/repo", workspace, git: {} },
    { repoDir: "/tmp/repo", workspace, git, github: {} },
    { repoDir: "/tmp/repo", workspace, git, keys: {} },
    { repoDir: "/tmp/repo", workspace, git, lock: {} },
    { repoDir: "/tmp/repo", workspace, git, remote: "" },
    { repoDir: "/tmp/repo", workspace, git, repository: "bad repo" },
    { repoDir: "/tmp/repo", workspace, git, writeState: "yes" },
    { repoDir: "/tmp/repo", workspace, git, fetchRemote: "no" },
    { repoDir: "/tmp/repo", workspace, git, artifactPaths: "nope" },
    { repoDir: "/tmp/repo", workspace, git, artifactPaths: [""] },
    { repoDir: "/tmp/repo", workspace, git, clock: {} },
    { repoDir: "/tmp/repo", workspace, git, now: "now" },
  ]) {
    assert.throws(
      () => new reconciler.Reconciler(options as Record<string, unknown>),
      (error: unknown) => assertTask006Error(error, "RECONCILE_INVALID"),
    );
  }
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace,
    git,
    github: {
      listPullRequests: async () => [],
      getPullRequestReviews: async () => [],
      getPullRequestComments: async () => [],
      getMergeState: async () => {
        throw new Error("unused");
      },
      listTags: async () => [],
    },
    keys: { verifyPlugin: () => true, verifyDeveloper: () => true },
    lock: { recoverStale: async () => null },
    repository: "silicaloom/loomcode",
    remote: "origin",
    clock: { now: () => new Date("2026-12-19T10:00:00.000Z") },
  });
  assert.equal(typeof instance.reconcile, "function");
  assert.equal(typeof instance.resume, "function");
  assert.equal(typeof instance.status, "function");
  assert.equal(typeof instance.deriveActiveTask, "function");
});

test("Reconciler reports remote fetch failures and empty repositories without trusting state", async () => {
  const { reconciler } = await loadTask006Modules();
  const workspace = createWorkspace();
  const git = createGit({
    fetch: async () => {
      throw new Error("remote down");
    },
  });
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace,
    git,
    repository: "silicaloom/loomcode",
    remote: "origin",
  });
  const report = await instance.reconcile();
  assert.equal(report.fetched, false);
  assert.ok(report.blockers.some((blocker) => blocker.code === "REMOTE_FETCH_FAILED"));
  assert.deepEqual(report.artifacts, { version: 1, artifacts: [] });
  assert.deepEqual(report.cleanup, { version: 1, pending: false, targets: [] });
  assert.equal(report.activeTask, null);
  assert.equal(report.cleanupPending, false);
  assert.equal(report.projections.artifacts.status, "missing");
  assert.equal(report.projections.cleanup.status, "missing");
  assert.equal(report.rebuilt.artifacts, true);
  assert.equal(report.rebuilt.cleanup, true);
  assert.deepEqual(report.recovered, {
    staleLock: null,
    cleanedTargets: [],
    pendingCleanup: [],
  });
  assert.deepEqual(report.resumed, {
    activeTask: null,
    existingPullRequests: [],
    existingReviews: [],
    existingMerges: [],
    existingTags: [],
  });
  assert.deepEqual(workspace.calls.writeFile, []);
  const status = await instance.status();
  assert.equal(status.category, "blocked");
  assert.ok(status.blockers.some((blocker) => blocker.code === "REMOTE_FETCH_FAILED"));
  assert.match(status.nextAction, /remote|fetch|git/i);
  assert.deepEqual(workspace.calls.writeFile, []);
});

test("Reconciler rejects malformed state, invalid JSON evidence, missing key providers, and unsigned late bootstrap records", async () => {
  const { reconciler } = await loadTask006Modules();
  const designPath = ".loom/design/design.md";
  const workspace = createWorkspace({
    [designPath]: artifactDoc("design", 10),
    ".loom/evidence/state/branches.json": "{bad",
    ".loom/evidence/approvals/bad.json": "{not json",
    ".loom/evidence/reviews/unsigned.json": validReviewEnvelope("AAAA"),
    ".loom/evidence/tdd/task-010-bootstrap.md": "# Bootstrap TDD Evidence: task-010\n",
    ".loom/evidence/reviews/pr-30-r1.md":
      "# Independent Review: PR #30, Round 1\n\n- Verdict: `APPROVED`\n",
  });
  const git = createGit({
    run: async (args: string[]) => {
      if (args[0] === "ls-files") {
        return { stdout: `${designPath}\0`, stderr: "", exitCode: 0 };
      }
      if (args[0] === "for-each-ref") {
        return {
          stdout: "task/task-006-lock-resume\n",
          stderr: "",
          exitCode: 0,
        };
      }
      if (args[0] === "diff") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      throw new Error(`unexpected git command ${args.join(" ")}`);
    },
    worktreeList: async () => [
      {
        path: "/tmp/worktree-task-006",
        head: "1".repeat(40),
        branch: "task/task-006-lock-resume",
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      },
    ],
  });
  const github = {
    listPullRequests: async () => [
      {
        number: 30,
        title: "Later task",
        body: "body",
        state: "closed",
        draft: false,
        merged: true,
        mergedAt: "2026-12-19T09:00:00.000Z",
        mergeCommitSha: "5".repeat(40),
        baseBranch: "release/v0.1.0",
        baseSha: "6".repeat(40),
        headBranch: "task/task-010-later",
        headSha: "7".repeat(40),
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/30",
        mergeable: true,
        mergeableState: "clean",
      },
    ],
    getMergeState: async (number: number) => ({
      number,
      state: "closed",
      merged: true,
      mergedAt: "2026-12-19T09:00:00.000Z",
      mergeCommitSha: "5".repeat(40),
      mergeable: true,
      mergeableState: "clean",
      baseSha: "6".repeat(40),
      headSha: "7".repeat(40),
    }),
    getPullRequestReviews: async () => [],
    getPullRequestComments: async () => [],
    listTags: async () => [],
  };
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace,
    git,
    github,
    repository: "silicaloom/loomcode",
    remote: "origin",
    fetchRemote: false,
  });
  const report = await instance.reconcile();
  assert.equal(report.fetched, false);
  assert.ok(report.blockers.some((blocker) => blocker.code === "BRANCH_STATE_INVALID"));
  assert.ok(report.blockers.some((blocker) => blocker.code === "EVIDENCE_INVALID"));
  assert.ok(
    report.blockers.some(
      (blocker) =>
        blocker.code === "BOOTSTRAP_NOT_ALLOWED" &&
        blocker.path === ".loom/evidence/tdd/task-010-bootstrap.md",
    ),
  );
  assert.ok(
    report.blockers.some(
      (blocker) =>
        blocker.code === "BOOTSTRAP_NOT_ALLOWED" &&
        blocker.path === ".loom/evidence/reviews/pr-30-r1.md",
    ),
  );
  assert.ok(
    report.staleEvidence.some(
      (entry) => entry.path === ".loom/evidence/approvals/bad.json" && /json/i.test(entry.reason),
    ),
  );
  assert.ok(
    report.staleEvidence.some(
      (entry) =>
        entry.path === ".loom/evidence/reviews/unsigned.json" &&
        /key|signature/i.test(entry.reason),
    ),
  );
  assert.equal(report.artifacts.artifacts.length, 1);
  assert.equal(report.artifacts.artifacts[0].key.path, designPath);
  assert.equal(report.artifacts.artifacts[0].lifecycle, "draft");
  assert.equal(report.artifacts.artifacts[0].category, "pending");
  assert.equal(report.cleanup.pending, false);
  assert.deepEqual(report.reconciled.reviews, []);
  assert.equal(report.activeTask?.taskId, "task-006");
  assert.equal(report.activeTask?.worktreePath, "/tmp/worktree-task-006");
  assert.equal((await instance.deriveActiveTask())?.taskId, "task-006");
});

test("Reconciler rejects tampered signatures and authoritative GitHub review mismatches", async () => {
  const { reconciler } = await loadTask006Modules();
  const workspace = createWorkspace({
    ".loom/evidence/reviews/pr-12-r1.json": validReviewEnvelope("CCCC"),
    ".loom/evidence/reviews/bad-signature.json": validReviewEnvelope("AAAA"),
  });
  const git = createGit({
    run: async (args: string[]) => {
      if (args[0] === "ls-files") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (args[0] === "for-each-ref") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (args[0] === "diff") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      throw new Error(`unexpected git command ${args.join(" ")}`);
    },
  });
  const github = {
    listPullRequests: async () => [
      {
        number: 12,
        title: "Review",
        body: "body",
        state: "open",
        draft: false,
        merged: false,
        mergedAt: null,
        mergeCommitSha: null,
        baseBranch: "release/v0.1.0",
        baseSha: "1".repeat(40),
        headBranch: "task/plan-012-review",
        headSha: "2".repeat(40),
        authorLogin: "codingpotato",
        htmlUrl: "https://github.com/silicaloom/loomcode/pull/12",
        mergeable: true,
        mergeableState: "clean",
      },
    ],
    getMergeState: async (number: number) => ({
      number,
      state: "open",
      merged: false,
      mergedAt: null,
      mergeCommitSha: null,
      mergeable: true,
      mergeableState: "clean",
      baseSha: "1".repeat(40),
      headSha: "2".repeat(40),
    }),
    getPullRequestReviews: async () => [],
    getPullRequestComments: async () => [],
    listTags: async () => [],
  };
  const keys = {
    verifyPlugin: (_domain: string, _payload: unknown, signature: string) => signature === "CCCC",
    verifyDeveloper: () => false,
  };
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace,
    git,
    github,
    keys,
    repository: "silicaloom/loomcode",
    remote: "origin",
    fetchRemote: false,
  });
  const report = await instance.reconcile();
  assert.ok(
    report.staleEvidence.some(
      (entry) =>
        entry.path === ".loom/evidence/reviews/bad-signature.json" &&
        /signature|verification/i.test(entry.reason),
    ),
  );
  assert.ok(
    report.staleEvidence.some(
      (entry) =>
        entry.path === ".loom/evidence/reviews/pr-12-r1.json" &&
        /authoritative|review|github/i.test(entry.reason),
    ),
  );
  assert.ok(
    report.blockers.some(
      (blocker) =>
        blocker.code === "REVIEW_RECONCILIATION_FAILED" &&
        blocker.path === ".loom/evidence/reviews/pr-12-r1.json",
    ),
  );
  const reconciled = report.reconciled.reviews.find(
    (entry) => entry.path === ".loom/evidence/reviews/pr-12-r1.json",
  );
  assert.equal(reconciled?.matched, false);
  assert.deepEqual(report.resumed.existingReviews, []);
  assert.equal(report.resumed.existingPullRequests.includes(12), true);
});

test("Reconciler reports artifact, evidence, state, lock, and review reconciliation failures", async () => {
  const { reconciler } = await loadTask006Modules();
  const designPath = ".loom/design/design.md";
  const workspace = createWorkspace(
    {
      [designPath]: artifactDoc("design", 10),
      ".loom/design/bad.md": "# Broken artifact\n",
      ".loom/evidence/state/branches.json": "{bad",
      ".loom/evidence/state/artifacts.json": "{}",
      ".loom/evidence/state/cleanup.json": "{}",
      ".loom/evidence/approvals/not-pinned.md": "# Developer Approval\n",
      ".loom/evidence/approvals/unreadable.json": validReviewEnvelope("GOOD"),
      ".loom/evidence/notes/unrecognized.md": "# notes\n",
      ".loom/evidence/notes/unrecognized.json": "{}",
      ".loom/evidence/notes/notes.txt": "notes\n",
      ".loom/evidence/reviews/pr-12-r1.json": validReviewEnvelope("GOOD"),
    },
    {
      failReads: [
        ".loom/design/missing.md",
        ".loom/evidence/approvals/unreadable.json",
        ".loom/evidence/state/artifacts.json",
        ".loom/evidence/state/cleanup.json",
      ],
    },
  );
  const git = createGit({
    run: async (args: string[]) => {
      if (args[0] === "for-each-ref") {
        return { stdout: "task/task-006-lock-resume\n", stderr: "", exitCode: 0 };
      }
      if (args[0] === "diff") {
        throw new Error("diff failed");
      }
      throw new Error(`unexpected git command ${args.join(" ")}`);
    },
    worktreeList: async () => [],
  });
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace,
    git,
    keys: { verifyPlugin: () => true, verifyDeveloper: () => false },
    lock: {
      recoverStale: async () => {
        throw new Error("lock recovery failed");
      },
    },
    repository: "silicaloom/loomcode",
    remote: "origin",
    fetchRemote: false,
    artifactPaths: [designPath, ".loom/design/missing.md", ".loom/design/bad.md"],
  });
  const report = await instance.reconcile();
  assert.ok(report.blockers.some((entry) => entry.code === "BRANCH_STATE_INVALID"));
  assert.ok(report.blockers.some((entry) => entry.code === "LOCK_RECOVERY_FAILED"));
  assert.equal(
    report.blockers.filter(
      (entry) => entry.code === "ARTIFACT_INVALID" && entry.message.includes("Unable to read"),
    ).length,
    1,
  );
  assert.equal(
    report.blockers.filter(
      (entry) => entry.code === "ARTIFACT_INVALID" && entry.message.includes("Invalid artifact"),
    ).length,
    1,
  );
  assert.ok(
    report.blockers.some(
      (entry) =>
        entry.code === "EVIDENCE_INVALID" &&
        entry.path === ".loom/evidence/approvals/unreadable.json",
    ),
  );
  assert.ok(
    report.blockers.some(
      (entry) =>
        entry.code === "EVIDENCE_INVALID" && entry.path === ".loom/evidence/notes/unrecognized.md",
    ),
  );
  assert.ok(
    report.blockers.some(
      (entry) =>
        entry.code === "EVIDENCE_INVALID" &&
        entry.path === ".loom/evidence/notes/unrecognized.json",
    ),
  );
  assert.ok(
    report.staleEvidence.some((entry) => entry.path === ".loom/evidence/approvals/not-pinned.md"),
  );
  assert.equal(
    report.staleEvidence.some((entry) => entry.path.endsWith("notes.txt")),
    false,
  );
  assert.ok(
    report.blockers.some(
      (entry) =>
        entry.code === "REVIEW_RECONCILIATION_FAILED" &&
        entry.path === ".loom/evidence/reviews/pr-12-r1.json",
    ),
  );
  const reconciledReview = report.reconciled.reviews.find(
    (entry) => entry.path === ".loom/evidence/reviews/pr-12-r1.json",
  );
  assert.equal(reconciledReview?.matched, false);
  assert.match(String(reconciledReview?.reason), /GitHub authoritative review state/i);
  assert.equal(report.artifacts.artifacts.length, 1);
  assert.equal(report.artifacts.artifacts[0].lifecycle, "draft");
  assert.equal(report.projections.artifacts.status, "missing");
  assert.equal(report.projections.cleanup.status, "missing");
  assert.equal(report.activeTask?.taskId, "task-006");
});

test("Reconciler reports Git discovery and GitHub state failures", async () => {
  const { reconciler } = await loadTask006Modules();
  const workspace = createWorkspace();
  const git = createGit({
    run: async () => {
      throw new Error("git command failed");
    },
    worktreeList: async () => {
      throw new Error("worktree list failed");
    },
  });
  const github = {
    listPullRequests: async () => {
      throw new Error("github down");
    },
    getPullRequestReviews: async () => [],
    getPullRequestComments: async () => [],
    getMergeState: async () => ({ state: "closed", merged: false }),
    listTags: async () => [],
  };
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace,
    git,
    github,
    repository: "silicaloom/loomcode",
    remote: "origin",
    fetchRemote: false,
  });
  const report = await instance.reconcile();
  for (const code of [
    "GITHUB_STATE_UNAVAILABLE",
    "ARTIFACT_DISCOVERY_FAILED",
    "BRANCH_STATE_INVALID",
    "WORKTREE_STATE_INVALID",
  ]) {
    assert.ok(
      report.blockers.some((entry) => entry.code === code),
      `expected blocker ${code}`,
    );
  }
  assert.deepEqual(report.reconciled.pullRequests, []);
  assert.deepEqual(report.reconciled.tags, []);
  assert.equal(report.activeTask, null);
});

test("Reconciler reports cleanup blockers and retryable branch and worktree cleanup failures", async () => {
  const { reconciler } = await loadTask006Modules();
  const reviewedA = "1".repeat(40);
  const remoteA = "2".repeat(40);
  const headB = "3".repeat(40);
  const headC = "4".repeat(40);
  const headD = "5".repeat(40);
  const headE = "6".repeat(40);
  const headF = "7".repeat(40);
  const headG = "8".repeat(40);
  const headH = "9".repeat(40);
  const headReleaseOne = "a".repeat(40);
  const headReleaseTwo = "b".repeat(40);
  const mergeReleaseTwo = "c".repeat(40);
  const ownershipBase = {
    repository: "silicaloom/loomcode",
    remote: "origin",
    ownerRole: "author",
    createdFromCommitSha: "0".repeat(40),
    recordedAt: "2026-12-19T10:00:00.000Z",
  };
  const ownershipRecords = [
    {
      ...ownershipBase,
      branch: "task/task-001-advanced",
      taskId: "task-001",
      mergedPrNumber: 2,
      reviewedHeadCommit: reviewedA,
    },
    {
      ...ownershipBase,
      branch: "task/task-002-lsremote-fail",
      taskId: "task-002",
      mergedPrNumber: 3,
      reviewedHeadCommit: headB,
    },
    {
      ...ownershipBase,
      branch: "task/task-003-worktree-fail",
      mergedPrNumber: 4,
      reviewedHeadCommit: headC,
    },
    {
      ...ownershipBase,
      branch: "task/task-004-branch-delete-fail",
      taskId: "task-004",
      mergedPrNumber: 5,
      reviewedHeadCommit: headD,
    },
    {
      ...ownershipBase,
      branch: "task/task-005-remote-delete-fail",
      taskId: "task-005",
      mergedPrNumber: 6,
      reviewedHeadCommit: headE,
    },
    {
      ...ownershipBase,
      branch: "task/task-006-status-throws",
      taskId: "task-006",
      mergedPrNumber: 7,
      reviewedHeadCommit: headF,
    },
    {
      ...ownershipBase,
      branch: "task/task-007-revparse-throws",
      taskId: "task-007",
      mergedPrNumber: 8,
      reviewedHeadCommit: headG,
    },
    {
      ...ownershipBase,
      branch: "task/task-008-checked-out",
      taskId: "task-008",
      mergedPrNumber: 9,
      reviewedHeadCommit: headH,
    },
    {
      ...ownershipBase,
      branch: "release/v0.1.0",
      ownerRole: "release",
      mergedPrNumber: 10,
      reviewedHeadCommit: headReleaseOne,
    },
    {
      ...ownershipBase,
      branch: "release/v0.2.0",
      ownerRole: "release",
      mergedPrNumber: 11,
      reviewedHeadCommit: headReleaseTwo,
    },
  ];
  const workspace = createWorkspace({
    ".loom/evidence/state/branches.json": JSON.stringify({
      version: 1,
      branches: ownershipRecords,
    }),
  });
  const pull = (
    number: number,
    headBranch: string,
    headSha: string,
    extra: Record<string, unknown> = {},
  ) => ({
    number,
    title: `PR ${number}`,
    body: "body",
    state: "closed",
    draft: false,
    merged: true,
    mergedAt: "2026-12-19T09:00:00.000Z",
    mergeCommitSha: "d".repeat(40),
    baseBranch: "release/v0.1.0",
    baseSha: "e".repeat(40),
    headBranch,
    headSha,
    ...extra,
  });
  const pulls = [
    pull(1, "docs/readme", "f".repeat(40)),
    pull(2, "task/task-001-advanced", reviewedA),
    pull(3, "task/task-002-lsremote-fail", headB),
    pull(4, "task/task-003-worktree-fail", headC),
    pull(5, "task/task-004-branch-delete-fail", headD),
    pull(6, "task/task-005-remote-delete-fail", headE),
    pull(7, "task/task-006-status-throws", headF),
    pull(8, "task/task-007-revparse-throws", headG),
    pull(9, "task/task-008-checked-out", headH),
    pull(10, "release/v0.1.0", headReleaseOne, { mergeCommitSha: "d".repeat(40) }),
    pull(11, "release/v0.2.0", headReleaseTwo, { mergeCommitSha: mergeReleaseTwo }),
  ];
  const localHeads = new Map<string, string>([
    ["task/task-002-lsremote-fail", headB],
    ["task/task-004-branch-delete-fail", headD],
    ["task/task-007-revparse-throws", headG],
    ["task/task-008-checked-out", headH],
    ["release/v0.1.0", headReleaseOne],
    ["release/v0.2.0", headReleaseTwo],
  ]);
  const remoteHeads = new Map<string, string>([
    ["task/task-001-advanced", remoteA],
    ["task/task-003-worktree-fail", headC],
    ["task/task-005-remote-delete-fail", headE],
    ["task/task-006-status-throws", headF],
  ]);
  const git = createGit({
    run: async (args: string[]) => {
      if (args[0] === "ls-files") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      if (args[0] === "for-each-ref") {
        return { stdout: `${[...localHeads.keys()].join("\n")}\n`, stderr: "", exitCode: 0 };
      }
      if (args[0] === "diff") {
        return { stdout: "", stderr: "", exitCode: 0 };
      }
      throw new Error(`unexpected git command ${args.join(" ")}`);
    },
    revParse: async (_repo: string, ref: string) => {
      const branch = ref.replace(/^refs\/heads\//, "");
      if (branch === "task/task-007-revparse-throws") {
        throw new Error("ref lookup failed");
      }
      const head = localHeads.get(branch);
      if (!head) {
        throw new Error("ref not found");
      }
      return head;
    },
    lsRemote: async (_repo: string, pattern?: string) => {
      const branch = String(pattern ?? "").replace(/^refs\/heads\//, "");
      if (branch === "task/task-002-lsremote-fail") {
        throw new Error("ls-remote failed");
      }
      const head = remoteHeads.get(branch);
      return head ? [{ sha: head, ref: `refs/heads/${branch}` }] : [];
    },
    worktreeList: async () => [
      {
        path: "/tmp/wt-fail",
        head: headC,
        branch: "task/task-003-worktree-fail",
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      },
      {
        path: "/tmp/wt-status-throw",
        head: headF,
        branch: "task/task-006-status-throws",
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      },
      {
        path: "/tmp/repo",
        head: headH,
        branch: "task/task-008-checked-out",
        detached: false,
        bare: false,
        locked: false,
        prunable: false,
      },
      {
        path: "/tmp/wt-detached",
        head: "f".repeat(40),
        branch: null,
        detached: true,
        bare: false,
        locked: false,
        prunable: false,
      },
    ],
    status: async () => {
      throw new Error("status failed");
    },
    worktreeRemove: async (_repo: string, worktreePath: string) => {
      if (worktreePath === "/tmp/wt-fail") {
        throw new Error("worktree remove failed");
      }
    },
    branchDelete: async (_repo: string, name: string) => {
      if (name === "task/task-004-branch-delete-fail") {
        throw new Error("branch delete failed");
      }
      return true;
    },
    remoteBranchDelete: async (_repo: string, branch: string) => {
      if (branch === "task/task-005-remote-delete-fail") {
        throw new Error("remote delete failed");
      }
      return true;
    },
  });
  const github = {
    listPullRequests: async () => pulls,
    getPullRequestReviews: async () => [],
    getPullRequestComments: async () => [],
    getMergeState: async () => ({ state: "closed", merged: true }),
    listTags: async () => [
      {
        name: "v0.2.0",
        commitSha: "f".repeat(40),
        annotated: true,
      },
    ],
  };
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace,
    git,
    github,
    repository: "silicaloom/loomcode",
    remote: "origin",
    fetchRemote: false,
  });
  const report = await instance.reconcile();
  const target = (branch: string) =>
    report.cleanup.targets.find((entry) => entry.branch === branch);
  const targetCodes = (branch: string) =>
    (target(branch)?.blockers ?? []).map((entry) => entry.code);

  assert.equal(target("task/task-001-advanced")?.cleanupStatus, "blocked");
  assert.deepEqual(targetCodes("task/task-001-advanced"), ["BRANCH_ADVANCED"]);
  assert.ok(
    report.blockers.some(
      (entry) =>
        entry.code === "BRANCH_STATE_INVALID" && entry.path === "task/task-002-lsremote-fail",
    ),
  );
  assert.equal(target("task/task-002-lsremote-fail")?.cleanupStatus, "completed");
  assert.equal(target("task/task-003-worktree-fail")?.taskId, "task-003");
  assert.equal(target("task/task-003-worktree-fail")?.ownerRole, "author");
  assert.deepEqual(targetCodes("task/task-003-worktree-fail"), ["WORKTREE_REMOVE_FAILED"]);
  assert.deepEqual(targetCodes("task/task-004-branch-delete-fail"), ["BRANCH_DELETE_FAILED"]);
  assert.deepEqual(targetCodes("task/task-005-remote-delete-fail"), [
    "REMOTE_BRANCH_DELETE_FAILED",
  ]);
  assert.equal(target("task/task-006-status-throws")?.cleanupStatus, "completed");
  assert.equal(target("task/task-007-revparse-throws")?.cleanupStatus, "completed");
  assert.deepEqual(targetCodes("task/task-008-checked-out"), ["BRANCH_CHECKED_OUT"]);
  assert.deepEqual(targetCodes("release/v0.1.0"), ["RELEASE_TAG_MISSING"]);
  assert.deepEqual(targetCodes("release/v0.2.0"), ["RELEASE_TAG_MISMATCH"]);
  assert.equal(report.cleanup.pending, true);
  assert.equal(report.cleanupPending, true);
  assert.ok(report.recovered.cleanedTargets.includes("task/task-002-lsremote-fail"));
  assert.ok(report.recovered.cleanedTargets.includes("task/task-006-status-throws"));
  assert.ok(report.recovered.cleanedTargets.includes("task/task-007-revparse-throws"));
  assert.ok(report.recovered.pendingCleanup.includes("task/task-001-advanced"));
  assert.ok(report.recovered.pendingCleanup.includes("release/v0.2.0"));
  assert.equal(report.activeTask?.state, "cleanup-pending");
  assert.equal(report.activeTask?.taskId, "task-001");
  const status = await instance.status();
  assert.equal(status.category, "blocked");
  assert.match(status.nextAction, /cleanup|blocker|resume/i);
});

test("Reconciler verifies signed approval, acceptance, TDD, tag, and version evidence and rejects malformed envelopes", async () => {
  const { reconciler } = await loadTask006Modules();
  const workspace = createWorkspace();
  const git = createGit();
  for (const options of [
    { repoDir: "/tmp/repo", workspace: null, git },
    { repoDir: "/tmp/repo", workspace, git: null },
    { repoDir: "/tmp/repo", workspace, git, github: null },
    { repoDir: "/tmp/repo", workspace, git, keys: null },
    { repoDir: "/tmp/repo", workspace, git, lock: null },
    { repoDir: "/tmp/repo", workspace, git, artifactPaths: [] },
  ]) {
    assert.throws(
      () => new reconciler.Reconciler(options as Record<string, unknown>),
      (error: unknown) => assertTask006Error(error, "RECONCILE_INVALID"),
    );
  }

  const shaA = "a".repeat(64);
  const gitA = "1".repeat(40);
  const gitB = "2".repeat(40);
  const gitC = "3".repeat(40);
  const gitD = "4".repeat(40);
  const fingerprint = "f".repeat(64);
  const envelope = (domain: string, signerKind: string, payload: unknown): string =>
    JSON.stringify({
      version: 1,
      domain,
      signer: { kind: signerKind, fingerprint },
      payload,
      signature: "AAAA",
    });
  const approvalPayload = {
    artifact: ".loom/design/design.md",
    documentId: "design",
    revision: 10,
    contentSha256: shaA,
    commitSha: gitA,
    baseCommitSha: gitB,
    prNumber: 5,
    approver: { id: "codingpotato", keyFingerprint: fingerprint },
    proofId: "proof-1",
    nonce: "0123456789abcdef0123456789abcdef",
    proofDigest: "b".repeat(64),
    approvedAt: "2026-12-19T10:00:01.000Z",
  };
  const acceptancePayload = {
    version: "v0.1.0",
    candidateTreeSha: gitC,
    releaseBranchHead: gitD,
    baseCommitSha: gitB,
    approver: { id: "codingpotato", keyFingerprint: fingerprint },
    proofId: "proof-2",
    nonce: "0123456789abcdef0123456789abcdef",
    proofDigest: "c".repeat(64),
    acceptedAt: "2026-12-19T10:05:01.000Z",
    scenarios: [{ id: "US-01", result: "passed" }],
    prNumber: 12,
  };
  const verificationPayload = {
    checkName: "unit",
    command: ["node", "--test", "test/unit"],
    exitCode: 0,
    passed: true,
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:00:10.000Z",
    commitSha: gitA,
    baseCommitSha: gitB,
    treeKind: "subject",
    boundTreeSha: gitC,
    subjectTreeSha: gitC,
    outputSummary: "ok",
    runId: "run-1",
  };
  const tddRedPayload = {
    taskId: "task-001",
    kind: "e2e",
    testCommitSha: gitA,
    preImplementationSubjectTreeSha: gitC,
    subjectTreeSha: gitC,
    baseCommitSha: gitB,
    testPaths: ["test/e2e/"],
    command: ["node", "--test", "test/e2e"],
    exitCode: 1,
    failureParser: { kind: "tap" },
    failingTestCount: 3,
    outputSummary: "not ok 1 - scenario",
    sessionId: "ses_author",
    runId: "run-red",
    recordedAt: "2026-12-19T10:16:00.000Z",
  };
  const tddGatePayload = {
    taskId: "task-002",
    finalCommitSha: gitA,
    finalSubjectTreeSha: gitC,
    baseCommitSha: gitB,
    redAttestations: [
      {
        id: "red-1",
        domain: "loomcode/plugin-tdd-red/v1",
        signerFingerprint: fingerprint,
        signature: "c2lnbmF0dXJl",
        payloadSha256: shaA,
      },
    ],
    greenEvidence: [
      {
        id: "green-1",
        domain: "loomcode/plugin-verification/v1",
        signerFingerprint: fingerprint,
        signature: "c2lnbmF0dXJl",
        payloadSha256: "b".repeat(64),
      },
    ],
    recordedAt: "2026-12-19T10:17:00.000Z",
  };
  const versionPayload = {
    version: "v0.1.0",
    releaseType: "initial",
    planRevision: 9,
    planContentSha256: shaA,
    previousTag: null,
    rule: "initial-bootstrap",
    valid: true,
    commitSha: gitA,
    baseCommitSha: gitB,
    recordedAt: "2026-12-19T10:21:00.000Z",
  };
  const tagPayload = {
    version: "v0.1.0",
    candidateTreeSha: gitC,
    releasePr: 15,
    mergeCommit: gitD,
    verifiedAt: "2026-12-19T10:22:00.000Z",
    signerFingerprint: fingerprint,
  };
  const evidence = createWorkspace({
    ".loom/evidence/approvals/design.json": envelope(
      "loomcode/developer-approval/v1",
      "developer",
      approvalPayload,
    ),
    ".loom/evidence/acceptance/v0.1.0.json": envelope(
      "loomcode/developer-acceptance/v1",
      "developer",
      acceptancePayload,
    ),
    ".loom/evidence/tdd/task-001-red.json": envelope(
      "loomcode/plugin-tdd-red/v1",
      "plugin",
      tddRedPayload,
    ),
    ".loom/evidence/tdd/task-002-gate.json": envelope(
      "loomcode/plugin-tdd-gate/v1",
      "plugin",
      tddGatePayload,
    ),
    ".loom/evidence/tdd/task-003-green.json": envelope(
      "loomcode/plugin-verification/v1",
      "plugin",
      verificationPayload,
    ),
    ".loom/evidence/tdd/task-004-array.json": "[]",
    ".loom/evidence/tdd/task-005-invalid.json": envelope("loomcode/plugin-tdd-red/v1", "plugin", {
      invalid: true,
    }),
    ".loom/evidence/tdd/task-006-wrong-domain.json": envelope(
      "loomcode/plugin-tag/v1",
      "plugin",
      tddRedPayload,
    ),
    ".loom/evidence/tags/v0.1.0.json": envelope("loomcode/plugin-tag/v1", "plugin", tagPayload),
    ".loom/evidence/version/v0.1.0.json": envelope(
      "loomcode/plugin-version-validation/v1",
      "plugin",
      versionPayload,
    ),
    ".loom/evidence/reviews/pr-98-r1.md": "# Review\n\n- Verdict: `APPROVED`\n",
    ".loom/evidence/reviews/pr-99-r1.md": "# Review\n\n- Verdict: `APPROVED`\n",
  });
  const github = {
    listPullRequests: async () => [
      {
        number: 98,
        title: "Docs PR",
        state: "open",
        merged: false,
        baseBranch: "release/v0.1.0",
        headBranch: "docs/readme",
        headSha: gitA,
      },
      {
        number: 99,
        title: "Feature PR",
        state: "open",
        merged: false,
        baseBranch: "release/v0.1.0",
        headBranch: "task/feature-1-slug",
        headSha: gitA,
      },
    ],
    getPullRequestReviews: async () => [],
    getPullRequestComments: async () => [],
    getMergeState: async () => ({ state: "open", merged: false }),
    listTags: async () => [],
  };
  const instance = new reconciler.Reconciler({
    repoDir: "/tmp/repo",
    workspace: evidence,
    git,
    github,
    keys: { verifyPlugin: () => true, verifyDeveloper: () => true },
    repository: "silicaloom/loomcode",
    remote: "origin",
    fetchRemote: false,
  });
  const report = await instance.reconcile();
  const verifiedPaths = Object.values(report.verifiedEvidence).flat();
  for (const path of [
    ".loom/evidence/approvals/design.json",
    ".loom/evidence/acceptance/v0.1.0.json",
    ".loom/evidence/tdd/task-001-red.json",
    ".loom/evidence/tdd/task-002-gate.json",
    ".loom/evidence/tdd/task-003-green.json",
    ".loom/evidence/tags/v0.1.0.json",
    ".loom/evidence/version/v0.1.0.json",
  ]) {
    assert.ok(verifiedPaths.includes(path), `expected verified evidence ${path}`);
  }
  assert.equal(
    report.staleEvidence.some((entry) => entry.path.includes("task-004-array")),
    true,
  );
  assert.equal(
    report.staleEvidence.some((entry) => entry.path.includes("task-005-invalid")),
    true,
  );
  assert.equal(
    report.staleEvidence.some((entry) => entry.path.includes("task-006-wrong-domain")),
    true,
  );
  assert.ok(
    report.blockers.some(
      (entry) =>
        entry.code === "BOOTSTRAP_NOT_ALLOWED" &&
        entry.path === ".loom/evidence/reviews/pr-98-r1.md",
    ),
  );
  assert.ok(
    report.blockers.some(
      (entry) =>
        entry.code === "BOOTSTRAP_NOT_ALLOWED" &&
        entry.path === ".loom/evidence/reviews/pr-99-r1.md",
    ),
  );
  assert.equal(report.artifacts.artifacts.length, 0);
  assert.equal(report.reconciled.pullRequests.length, 2);
});
