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

function createWorkspace(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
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
