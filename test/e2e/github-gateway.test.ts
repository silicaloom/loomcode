import assert from "node:assert/strict";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import {
  assertGitHubError,
  createGhShim,
  GIT_COMMIT_A,
  GIT_COMMIT_B,
  GIT_HEAD_SHA,
  GIT_MAIN_SHA,
  GIT_MERGE_SHA,
  GIT_RELEASE_SHA,
  GIT_SUBJECT_A,
  GIT_SUBJECT_B,
  GIT_TAG_ANNOTATED,
  GIT_TAG_LIGHTWEIGHT,
  ghEnvironment,
  loadGitHubModules,
  sha256,
  startFakeGitHubServer,
  type FakeGitHubServerHandle,
  type GitHubGatewayLike,
} from "../helpers/github.ts";
import { makeTempDir } from "../helpers/workspace.ts";

const REPOSITORY = "silicaloom/loomcode";
const REVIEW_BODY = "Independent review\nNo blocking findings.";
const MARKER_1 = `<!-- loomcode:review:1:1:${GIT_SUBJECT_A} -->`;
const COMMIT_MARKER_1 = `<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`;
const EXPECTED_BODY_1 = `${REVIEW_BODY}\n\n${MARKER_1}\n${COMMIT_MARKER_1}`;

async function serverOptions() {
  return {
    repository: REPOSITORY,
    branches: {
      main: { sha: GIT_MAIN_SHA },
      "release/v0.1.0": {
        sha: GIT_RELEASE_SHA,
        protected: true,
        requiredChecks: ["unit", "e2e"],
        strict: true,
        requiredApprovingReviewCount: 1,
        enforceAdmins: true,
      },
      "task/task-005-github-gateway": { sha: GIT_HEAD_SHA },
    },
    statuses: {
      [GIT_COMMIT_A]: [
        {
          context: "loomcode/unit",
          state: "success",
          description: "unit checks passed",
          target_url: "https://example.test/checks/unit",
          created_at: "2026-12-19T12:00:00.000Z",
          updated_at: "2026-12-19T12:01:00.000Z",
        },
      ],
    },
    checkRuns: {
      [GIT_COMMIT_A]: [
        {
          id: 9001,
          name: "e2e",
          status: "completed",
          conclusion: "success",
          head_sha: GIT_COMMIT_A,
          started_at: "2026-12-19T12:00:00.000Z",
          completed_at: "2026-12-19T12:02:00.000Z",
          details_url: "https://example.test/checks/e2e",
          output: { title: "E2E passed", summary: "33 tests" },
        },
      ],
    },
  };
}

async function runGatewayContract(
  t: { after(fn: () => unknown): void },
  gateway: GitHubGatewayLike,
  server: FakeGitHubServerHandle,
  expectedLogin: string,
): Promise<void> {
  const auth = await gateway.validateAuth();
  assert.equal(auth.identity.login, expectedLogin);
  assert.equal(auth.repository, REPOSITORY);
  assert.equal(auth.canWrite, true);
  assert.deepEqual(auth.permissions, {
    admin: false,
    maintain: false,
    push: true,
    triage: true,
    pull: true,
  });

  const repo = await gateway.getRepo();
  assert.deepEqual(repo, {
    owner: "silicaloom",
    name: "loomcode",
    fullName: REPOSITORY,
    defaultBranch: "main",
    private: false,
    htmlUrl: `https://github.com/${REPOSITORY}`,
  });

  assert.deepEqual(await gateway.getBranch("main"), {
    name: "main",
    commitSha: GIT_MAIN_SHA,
    protected: false,
  });
  assert.deepEqual(await gateway.getBranch("release/v0.1.0"), {
    name: "release/v0.1.0",
    commitSha: GIT_RELEASE_SHA,
    protected: true,
  });
  await assert.rejects(
    () => gateway.getBranch("missing"),
    (error: unknown) => assertGitHubError(error, "GITHUB_NOT_FOUND", 404),
  );

  const created = await gateway.createPullRequest({
    title: "Task 005",
    body: "Gateway work",
    head: "task/task-005-github-gateway",
    base: "release/v0.1.0",
    draft: true,
  });
  assert.equal(created.number, 1);
  assert.equal(created.title, "Task 005");
  assert.equal(created.body, "Gateway work");
  assert.equal(created.state, "open");
  assert.equal(created.draft, true);
  assert.equal(created.merged, false);
  assert.equal(created.mergedAt, null);
  assert.equal(created.mergeCommitSha, null);
  assert.equal(created.baseBranch, "release/v0.1.0");
  assert.equal(created.baseSha, GIT_RELEASE_SHA);
  assert.equal(created.headBranch, "task/task-005-github-gateway");
  assert.equal(created.headSha, GIT_HEAD_SHA);
  assert.equal(created.authorLogin, expectedLogin);
  assert.equal(created.htmlUrl, `https://github.com/${REPOSITORY}/pull/1`);
  assert.equal(created.mergeable, true);
  assert.equal(created.mergeableState, "clean");
  assert.deepEqual(await gateway.getPullRequest(1), created);

  const updated = await gateway.updatePullRequest(1, {
    title: "Task 005 updated",
    body: "Updated gateway work",
    base: "main",
  });
  assert.equal(updated.title, "Task 005 updated");
  assert.equal(updated.body, "Updated gateway work");
  assert.equal(updated.baseBranch, "main");
  assert.equal(updated.baseSha, GIT_MAIN_SHA);
  assert.equal(updated.draft, true);

  const second = await gateway.createPullRequest({
    title: "Second PR",
    head: "task/task-005-github-gateway",
    base: "release/v0.1.0",
  });
  assert.equal(second.number, 2);
  assert.equal(second.body, "");
  assert.equal(second.draft, false);

  const openMain = await gateway.listPullRequests({ state: "open", base: "main" });
  assert.deepEqual(
    openMain.map((pull) => pull.number),
    [1],
  );
  const openRelease = await gateway.listPullRequests({ base: "release/v0.1.0" });
  assert.deepEqual(
    openRelease.map((pull) => pull.number),
    [2],
  );
  const byHead = await gateway.listPullRequests({
    head: "task/task-005-github-gateway",
  });
  assert.deepEqual(
    byHead.map((pull) => pull.number),
    [1, 2],
  );
  const byQualifiedHead = await gateway.listPullRequests({
    head: `silicaloom:task/task-005-github-gateway`,
  });
  assert.deepEqual(
    byQualifiedHead.map((pull) => pull.number),
    [1, 2],
  );
  assert.deepEqual(await gateway.listPullRequests({ state: "closed" }), []);
  assert.deepEqual(
    (await gateway.listPullRequests({ state: "all" })).map((pull) => pull.number),
    [1, 2],
  );

  server.addReview(1, {
    id: 77,
    body: "existing review",
    state: "COMMENTED",
    commitSha: GIT_COMMIT_B,
    authorLogin: "reviewer",
  });
  server.addComment(1, { id: 88, body: "existing comment" });
  const reviewsBefore = await gateway.getPullRequestReviews(1);
  assert.deepEqual(reviewsBefore, [
    {
      id: "77",
      body: "existing review",
      state: "COMMENTED",
      commitSha: GIT_COMMIT_B,
      authorLogin: "reviewer",
      submittedAt: "2026-12-19T12:00:00.000Z",
    },
  ]);
  const commentsBefore = await gateway.getPullRequestComments(1);
  assert.deepEqual(commentsBefore, [
    {
      id: "88",
      body: "existing comment",
      authorLogin: "commenter",
      createdAt: "2026-12-19T12:00:00.000Z",
      updatedAt: "2026-12-19T12:00:00.000Z",
    },
  ]);

  const posted = await gateway.postReview(1, {
    round: 1,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    verdict: "approved",
    body: REVIEW_BODY,
  });
  assert.equal(posted.marker, MARKER_1);
  assert.equal(posted.bodyDigest, sha256(EXPECTED_BODY_1));
  assert.equal(posted.githubReviewId, posted.reviewId);
  assert.equal(posted.githubCommentId, posted.commentId);
  assert.match(posted.reviewId, /^\d+$/);
  assert.match(posted.commentId, /^\d+$/);
  const reviewsAfter = await gateway.getPullRequestReviews(1);
  assert.equal(reviewsAfter.length, 2);
  const postedReview = reviewsAfter.find((review) => review.id === posted.reviewId);
  assert.ok(postedReview);
  assert.equal(postedReview.state, "APPROVED");
  assert.equal(postedReview.commitSha, GIT_COMMIT_A);
  assert.equal(postedReview.body, EXPECTED_BODY_1);
  const commentsAfter = await gateway.getPullRequestComments(1);
  assert.equal(commentsAfter.length, 2);
  const postedComment = commentsAfter.find((comment) => comment.id === posted.commentId);
  assert.ok(postedComment);
  assert.equal(postedComment.body, EXPECTED_BODY_1);

  const retried = await gateway.postReview(1, {
    round: 1,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    verdict: "approved",
    body: REVIEW_BODY,
  });
  assert.deepEqual(retried, posted);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 2);
  assert.equal((await gateway.getPullRequestComments(1)).length, 2);

  await assert.rejects(
    () =>
      gateway.postReview(1, {
        round: 1,
        subjectTreeSha: GIT_SUBJECT_A,
        commitSha: GIT_COMMIT_A,
        verdict: "approved",
        body: "Changed body for same marker",
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );
  assert.equal((await gateway.getPullRequestReviews(1)).length, 2);
  assert.equal((await gateway.getPullRequestComments(1)).length, 2);

  const statuses = await gateway.getCommitStatuses(GIT_COMMIT_A);
  assert.deepEqual(statuses, [
    {
      context: "loomcode/unit",
      state: "success",
      description: "unit checks passed",
      targetUrl: "https://example.test/checks/unit",
      createdAt: "2026-12-19T12:00:00.000Z",
      updatedAt: "2026-12-19T12:01:00.000Z",
    },
  ]);
  assert.deepEqual(await gateway.getCommitStatuses(GIT_COMMIT_B), []);
  const checkRuns = await gateway.getCheckRuns(GIT_COMMIT_A);
  assert.deepEqual(checkRuns, [
    {
      id: "9001",
      name: "e2e",
      status: "completed",
      conclusion: "success",
      headSha: GIT_COMMIT_A,
      startedAt: "2026-12-19T12:00:00.000Z",
      completedAt: "2026-12-19T12:02:00.000Z",
      detailsUrl: "https://example.test/checks/e2e",
      outputTitle: "E2E passed",
      outputSummary: "33 tests",
    },
  ]);
  assert.deepEqual(await gateway.getCheckRuns(GIT_COMMIT_B), []);

  assert.deepEqual(await gateway.getRequiredChecks("release/v0.1.0"), {
    branch: "release/v0.1.0",
    checks: ["unit", "e2e"],
    strict: true,
  });
  assert.deepEqual(await gateway.getRequiredChecks("main"), {
    branch: "main",
    checks: [],
    strict: false,
  });
  assert.deepEqual(await gateway.getBranchRules("release/v0.1.0"), {
    branch: "release/v0.1.0",
    protected: true,
    requiredChecks: ["unit", "e2e"],
    strict: true,
    requiredApprovingReviewCount: 1,
    enforceAdmins: true,
  });
  assert.deepEqual(await gateway.getBranchRules("main"), {
    branch: "main",
    protected: false,
    requiredChecks: [],
    strict: false,
    requiredApprovingReviewCount: 0,
    enforceAdmins: false,
  });
  await assert.rejects(
    () => gateway.getBranchRules("missing"),
    (error: unknown) => assertGitHubError(error, "GITHUB_NOT_FOUND", 404),
  );

  const mergeability = await gateway.getMergeability(1);
  assert.deepEqual(mergeability, {
    number: 1,
    mergeable: true,
    mergeableState: "clean",
    draft: true,
    merged: false,
    baseSha: GIT_MAIN_SHA,
    headSha: GIT_HEAD_SHA,
    mergeCommitSha: null,
  });
  const stateBefore = await gateway.getMergeState(1);
  assert.deepEqual(stateBefore, {
    number: 1,
    state: "open",
    merged: false,
    mergedAt: null,
    mergeCommitSha: null,
    mergeable: true,
    mergeableState: "clean",
    baseSha: GIT_MAIN_SHA,
    headSha: GIT_HEAD_SHA,
  });
  const merged = await gateway.mergePullRequest(1, "squash");
  assert.equal(merged.number, 1);
  assert.equal(merged.merged, true);
  assert.equal(merged.mergeCommitSha, GIT_MERGE_SHA);
  assert.ok(merged.message && merged.message.length > 0);
  const stateAfter = await gateway.getMergeState(1);
  assert.equal(stateAfter.state, "closed");
  assert.equal(stateAfter.merged, true);
  assert.equal(stateAfter.mergedAt, "2026-12-19T12:00:00.000Z");
  assert.equal(stateAfter.mergeCommitSha, GIT_MERGE_SHA);
  const mergeabilityAfter = await gateway.getMergeability(1);
  assert.equal(mergeabilityAfter.merged, true);
  assert.equal(mergeabilityAfter.mergeCommitSha, GIT_MERGE_SHA);
  const idempotentMerge = await gateway.mergePullRequest(1, "merge");
  assert.equal(idempotentMerge.merged, true);
  assert.equal(idempotentMerge.mergeCommitSha, GIT_MERGE_SHA);

  const raceMergePull = await gateway.createPullRequest({
    title: "Concurrent merge",
    head: "task/task-005-github-gateway",
    base: "release/v0.1.0",
  });
  const [raceMergeA, raceMergeB] = await Promise.all([
    gateway.mergePullRequest(raceMergePull.number, "merge"),
    gateway.mergePullRequest(raceMergePull.number, "merge"),
  ]);
  assert.equal(raceMergeA.merged, true);
  assert.equal(raceMergeB.merged, true);
  assert.equal(raceMergeA.mergeCommitSha, GIT_MERGE_SHA);
  assert.equal(raceMergeB.mergeCommitSha, GIT_MERGE_SHA);

  await gateway.updatePullRequest(2, { state: "closed" });
  await assert.rejects(
    () => gateway.mergePullRequest(2, "merge"),
    (error: unknown) => assertGitHubError(error, "GITHUB_MERGE_BLOCKED", 405),
  );

  assert.equal(await gateway.readTag("v0.1.0"), null);
  assert.deepEqual(await gateway.listTags(), []);
  const lightweight = await gateway.createTag({
    name: "v0.1.0",
    commitSha: GIT_TAG_LIGHTWEIGHT,
    annotated: false,
  });
  assert.deepEqual(lightweight, {
    name: "v0.1.0",
    commitSha: GIT_TAG_LIGHTWEIGHT,
    annotated: false,
    message: null,
    tagObjectSha: null,
  });
  assert.deepEqual(await gateway.readTag("v0.1.0"), lightweight);
  assert.deepEqual(
    await gateway.createTag({
      name: "v0.1.0",
      commitSha: GIT_TAG_LIGHTWEIGHT,
      annotated: false,
    }),
    lightweight,
  );
  await assert.rejects(
    () =>
      gateway.createTag({
        name: "v0.1.0",
        commitSha: GIT_TAG_ANNOTATED,
        annotated: false,
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_TAG_CONFLICT", 409),
  );
  const annotated = await gateway.createTag({
    name: "v0.2.0",
    commitSha: GIT_TAG_ANNOTATED,
    message: "Release v0.2.0",
    annotated: true,
    tagger: { name: "LoomCode", email: "loomcode@example.test", date: "2026-12-19T12:00:00Z" },
  });
  assert.equal(annotated.name, "v0.2.0");
  assert.equal(annotated.commitSha, GIT_TAG_ANNOTATED);
  assert.equal(annotated.annotated, true);
  assert.equal(annotated.message, "Release v0.2.0");
  assert.match(annotated.tagObjectSha ?? "", /^[0-9a-f]{40}$/);
  assert.deepEqual(await gateway.readTag("v0.2.0"), annotated);
  assert.deepEqual(await gateway.listTags(), [lightweight, annotated]);
  await assert.rejects(
    () =>
      gateway.createTag({
        name: "v0.3.0",
        commitSha: GIT_TAG_ANNOTATED,
        annotated: true,
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
  );
  const lightweightWithMessage = await gateway.createTag({
    name: "v0.4.0",
    commitSha: GIT_TAG_ANNOTATED,
    message: "ignored for lightweight",
    annotated: false,
  });
  assert.equal(lightweightWithMessage.annotated, false);
  assert.equal(lightweightWithMessage.message, null);
  assert.equal(await gateway.readTag("missing-tag"), null);

  assert.ok(t);
  assert.equal(server.state.pullRequests.size, 3);
}

test("REST gateway implements the full GitHub contract against a local HTTP server", async (t) => {
  const modules = await loadGitHubModules();
  const server = await startFakeGitHubServer(t, await serverOptions());
  const gateway = new modules.githubRest.GitHubRestGateway({
    repository: REPOSITORY,
    token: "rest-token",
    apiBaseUrl: server.url,
    timeoutMs: 5000,
  });
  await runGatewayContract(t, gateway, server, "rest-user");
  for (const request of server.requests) {
    assert.equal(request.authorization, "Bearer rest-token");
  }
});

test("gh CLI gateway implements the full GitHub contract through the gh executable shim", async (t) => {
  const modules = await loadGitHubModules();
  const baseDir = await makeTempDir(t, "loomcode-task-005-gh-");
  const server = await startFakeGitHubServer(t, await serverOptions());
  const shim = await createGhShim(baseDir, { apiUrl: server.url });
  const environment = ghEnvironment(server.url, shim.logPath);
  const gateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: shim.ghBinary,
    environment,
    timeoutMs: 10_000,
  });
  await runGatewayContract(t, gateway, server, "gh-user");
  const log = await shim.readLog();
  assert.ok(log.length > 5);
  assert.equal(log[0]?.args[0], "auth");
  assert.equal(log[0]?.args[1], "status");
  const apiCalls = log.filter((entry) => entry.args[0] === "api");
  assert.ok(apiCalls.length > 5);
  for (const entry of apiCalls) {
    assert.equal(entry.args[0], "api");
    assert.equal(entry.args.includes("-c"), false);
    assert.equal(entry.args.join(" ").includes("fake-gh-token"), false);
    const methodIndex = entry.args.indexOf("--method");
    assert.ok(methodIndex > 0);
    const method = entry.args[methodIndex + 1];
    if (method === "GET") {
      assert.equal(entry.hasStdin, false);
    } else {
      assert.equal(entry.hasStdin, true);
      assert.ok(entry.args.includes("--input"));
    }
  }
});

test("REST gateway normalizes HTTP, network, timeout, malformed response, and validation errors with redaction", async (t) => {
  const modules = await loadGitHubModules();
  const server = await startFakeGitHubServer(t, await serverOptions());

  const badTokenGateway = new modules.githubRest.GitHubRestGateway({
    repository: REPOSITORY,
    token: "bad-token-value",
    apiBaseUrl: server.url,
    timeoutMs: 5000,
  });
  await assert.rejects(
    () => badTokenGateway.validateAuth(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      const failure = error as Error & { context?: unknown };
      const serialized = `${failure.message} ${JSON.stringify(failure.context ?? {})}`;
      assert.equal(serialized.includes("bad-token-value"), false);
      assert.equal(serialized.includes("ghp_exampleSecretTokenValue"), false);
      assert.match(failure.message, /\[REDACTED\]/);
      return true;
    },
  );

  const readonlyGateway = new modules.githubRest.GitHubRestGateway({
    repository: REPOSITORY,
    token: "readonly-token",
    apiBaseUrl: server.url,
    timeoutMs: 5000,
  });
  await assert.rejects(
    () => readonlyGateway.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403),
  );

  const gateway = new modules.githubRest.GitHubRestGateway({
    repository: REPOSITORY,
    token: "rest-token",
    apiBaseUrl: server.url,
    timeoutMs: 5000,
  });
  const statusCases: Array<[number, string, unknown]> = [
    [403, "GITHUB_PERMISSION_DENIED", { message: "forbidden" }],
    [404, "GITHUB_NOT_FOUND", { message: "missing" }],
    [409, "GITHUB_CONFLICT", { message: "conflict" }],
    [422, "GITHUB_INVALID_REQUEST", { message: "unprocessable" }],
    [429, "GITHUB_RATE_LIMITED", { message: "rate limited" }],
    [500, "GITHUB_SERVER_ERROR", { message: "server failed" }],
    [418, "GITHUB_REQUEST_FAILED", { message: "teapot" }],
  ];
  for (const [status, code, body] of statusCases) {
    server.injectNext("GET", `/repos/${REPOSITORY}`, { status, body });
    await assert.rejects(
      () => gateway.getRepo(),
      (error: unknown) => assertGitHubError(error, code, status),
    );
  }
  server.injectNext("GET", `/repos/${REPOSITORY}`, {
    status: 200,
    body: {
      full_name: "other/repository",
      owner: { login: "other" },
      name: "repository",
      default_branch: "main",
      private: false,
      html_url: "https://github.com/other/repository",
      permissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
    },
  });
  await assert.rejects(
    () => gateway.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_REPOSITORY_MISMATCH", 422),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}/branches/main/protection`, {
    status: 200,
    body: {
      required_status_checks: {
        strict: false,
        checks: [{ context: "ci" }, { context: "ci" }],
      },
      required_pull_request_reviews: null,
      enforce_admins: null,
    },
  });
  assert.deepEqual(await gateway.getBranchRules("main"), {
    branch: "main",
    protected: true,
    requiredChecks: ["ci"],
    strict: false,
    requiredApprovingReviewCount: 0,
    enforceAdmins: false,
  });
  server.injectNext("GET", `/repos/${REPOSITORY}/branches/main/protection`, {
    status: 200,
    body: { required_status_checks: { contexts: [123] } },
  });
  await assert.rejects(
    () => gateway.getBranchRules("main"),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_RESPONSE"),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}/branches/main/protection`, {
    status: 200,
    body: { required_status_checks: { checks: [{}] } },
  });
  await assert.rejects(
    () => gateway.getBranchRules("main"),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_RESPONSE"),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}/branches/main/protection`, {
    status: 200,
    body: {
      required_status_checks: {
        strict: true,
        contexts: ["legacy"],
        checks: [{ context: "modern" }, { context: "legacy" }],
      },
      required_pull_request_reviews: null,
      enforce_admins: null,
    },
  });
  assert.deepEqual(await gateway.getBranchRules("main"), {
    branch: "main",
    protected: true,
    requiredChecks: ["legacy", "modern"],
    strict: true,
    requiredApprovingReviewCount: 0,
    enforceAdmins: false,
  });
  server.injectNext("GET", `/repos/${REPOSITORY}/branches/main/protection`, {
    status: 200,
    body: { required_status_checks: null, required_pull_request_reviews: null },
  });
  assert.deepEqual(await gateway.getRequiredChecks("main"), {
    branch: "main",
    checks: [],
    strict: false,
  });
  server.injectNext("GET", `/repos/${REPOSITORY}`, { status: 500, rawBody: "not-json" });
  await assert.rejects(
    () => gateway.getRepo(),
    (error: unknown) => assertGitHubError(error, "GITHUB_SERVER_ERROR", 500),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}`, { status: 200, rawBody: "{broken" });
  await assert.rejects(
    () => gateway.getRepo(),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_RESPONSE"),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}`, { status: 200, body: { unexpected: true } });
  await assert.rejects(
    () => gateway.getRepo(),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_RESPONSE"),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}`, {
    status: 401,
    body: { message: "Bad credentials for rest-token" },
  });
  await assert.rejects(
    () => gateway.getRepo(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      assert.equal((error as Error).message.includes("rest-token"), false);
      assert.match((error as Error).message, /\[REDACTED\]/);
      return true;
    },
  );

  for (const invalidCall of [
    () => gateway.getBranch(""),
    () => gateway.getPullRequest(0),
    () => gateway.getPullRequestReviews(1.5),
    () => gateway.getCommitStatuses("not-a-sha"),
    () => gateway.getCheckRuns("not-a-sha"),
    () => gateway.getRequiredChecks(""),
    () => gateway.getBranchRules(""),
    () => gateway.getMergeability(-1),
    () => gateway.getMergeState(0),
    () => gateway.mergePullRequest(1, "invalid" as never),
    () => gateway.createTag({ name: "", commitSha: GIT_TAG_LIGHTWEIGHT }),
    () => gateway.createTag({ name: "v0.1.0", commitSha: "bad" }),
    () => gateway.readTag(""),
    () =>
      gateway.createPullRequest({
        title: "",
        head: "task/a",
        base: "main",
      }),
    () =>
      gateway.createPullRequest({
        title: "Title",
        head: "",
        base: "main",
      }),
    () =>
      gateway.createPullRequest({
        title: "Title",
        head: "task/a",
        base: "",
      }),
    () => gateway.updatePullRequest(1, {}),
    () => gateway.updatePullRequest(1, { state: "merged" as never }),
    () => gateway.listPullRequests({ state: "merged" as never }),
  ]) {
    await assert.rejects(invalidCall, (error: unknown) =>
      assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
    );
  }

  for (const options of [
    { repository: "bad", token: "rest-token" },
    { repository: REPOSITORY, token: "" },
    { repository: REPOSITORY, token: "rest-token", timeoutMs: 0 },
    { repository: REPOSITORY, token: "rest-token", timeoutMs: Number.NaN },
    { repository: REPOSITORY, token: "rest-token", apiBaseUrl: "not-a-url" },
  ]) {
    assert.throws(
      () => new modules.githubRest.GitHubRestGateway(options),
      (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
    );
  }

  const hangingFetch: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("The operation was aborted.", "AbortError"));
      });
    });
  const timeoutGateway = new modules.githubRest.GitHubRestGateway({
    repository: REPOSITORY,
    token: "rest-token",
    apiBaseUrl: server.url,
    timeoutMs: 25,
    fetchImpl: hangingFetch,
  });
  await assert.rejects(
    () => timeoutGateway.getRepo(),
    (error: unknown) => assertGitHubError(error, "GITHUB_TIMEOUT"),
  );

  const networkGateway = new modules.githubRest.GitHubRestGateway({
    repository: REPOSITORY,
    token: "rest-token",
    apiBaseUrl: server.url,
    fetchImpl: async () => {
      throw new TypeError("fetch failed with rest-token");
    },
  });
  await assert.rejects(
    () => networkGateway.getRepo(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_NETWORK_ERROR");
      assert.equal((error as Error).message.includes("rest-token"), false);
      return true;
    },
  );

  server.injectNext("GET", `/repos/${REPOSITORY}`, {
    status: 200,
    body: { message: "unexpected" },
  });
});

test("REST gateway reconciles partial review posts and rejects missing, mismatched, and duplicate records", async (t) => {
  const modules = await loadGitHubModules();
  const server = await startFakeGitHubServer(t, await serverOptions());
  const gateway = new modules.githubRest.GitHubRestGateway({
    repository: REPOSITORY,
    token: "rest-token",
    apiBaseUrl: server.url,
    timeoutMs: 5000,
  });
  await gateway.createPullRequest({
    title: "Task 005",
    head: "task/task-005-github-gateway",
    base: "release/v0.1.0",
  });
  const input = {
    round: 1,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    verdict: "approved" as const,
    body: REVIEW_BODY,
  };

  server.injectNext("POST", `/repos/${REPOSITORY}/issues/1/comments`, {
    status: 500,
    body: { message: "temporary comment failure" },
  });
  await assert.rejects(
    () => gateway.postReview(1, input),
    (error: unknown) => assertGitHubError(error, "GITHUB_SERVER_ERROR", 500),
  );
  assert.equal((server.state.reviews.get(1) ?? []).length, 1);
  assert.equal((server.state.comments.get(1) ?? []).length, 0);
  const retried = await gateway.postReview(1, input);
  assert.equal((server.state.reviews.get(1) ?? []).length, 1);
  assert.equal((server.state.comments.get(1) ?? []).length, 1);
  assert.equal((server.state.reviews.get(1) ?? [])[0]?.id, Number(retried.reviewId));
  assert.equal((server.state.comments.get(1) ?? [])[0]?.id, Number(retried.commentId));

  server.injectNext("POST", `/repos/${REPOSITORY}/pulls/1/reviews`, {
    status: 200,
    body: { id: null, body: EXPECTED_BODY_1, commit_id: GIT_COMMIT_A },
  });
  await assert.rejects(
    () =>
      gateway.postReview(1, {
        round: 2,
        subjectTreeSha: GIT_SUBJECT_A,
        commitSha: GIT_COMMIT_A,
        verdict: "approved",
        body: REVIEW_BODY,
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT"),
  );
  assert.equal((server.state.reviews.get(1) ?? []).length, 1);

  const marker2 = `<!-- loomcode:review:1:3:${GIT_SUBJECT_B} -->`;
  const mismatchedBody = `mismatched\n\n${marker2}\n<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`;
  server.addReview(1, {
    id: 500,
    body: mismatchedBody,
    commitSha: GIT_COMMIT_B,
  });
  await assert.rejects(
    () =>
      gateway.postReview(1, {
        round: 3,
        subjectTreeSha: GIT_SUBJECT_B,
        commitSha: GIT_COMMIT_A,
        verdict: "approved",
        body: "mismatched",
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );

  const marker4 = `<!-- loomcode:review:1:4:${GIT_SUBJECT_A} -->`;
  const duplicateBody = `duplicate\n\n${marker4}\n<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`;
  server.addReview(1, { id: 501, body: duplicateBody, commitSha: GIT_COMMIT_A });
  server.addReview(1, { id: 502, body: duplicateBody, commitSha: GIT_COMMIT_A });
  await assert.rejects(
    () =>
      gateway.postReview(1, {
        round: 4,
        subjectTreeSha: GIT_SUBJECT_A,
        commitSha: GIT_COMMIT_A,
        verdict: "approved",
        body: "duplicate",
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );

  const concurrentInput = {
    round: 5,
    subjectTreeSha: GIT_SUBJECT_B,
    commitSha: GIT_COMMIT_B,
    verdict: "changes_requested" as const,
    body: "Needs changes.",
  };
  const [first, second] = await Promise.all([
    gateway.postReview(1, concurrentInput),
    gateway.postReview(1, concurrentInput),
  ]);
  assert.deepEqual(first, second);
  const marker5 = `<!-- loomcode:review:1:5:${GIT_SUBJECT_B} -->`;
  assert.equal(first.marker, marker5);
  assert.equal(
    (server.state.reviews.get(1) ?? []).filter((review) =>
      String(review.body).split("\n").includes(marker5),
    ).length,
    1,
  );
  assert.equal(
    (server.state.comments.get(1) ?? []).filter((comment) =>
      String(comment.body).split("\n").includes(marker5),
    ).length,
    1,
  );
});

async function runPaginationScenario(
  t: { after(fn: () => unknown): void },
  modules: Awaited<ReturnType<typeof loadGitHubModules>>,
  kind: "rest" | "gh",
): Promise<void> {
  const server = await startFakeGitHubServer(t, await serverOptions());
  let gateway: GitHubGatewayLike;
  if (kind === "rest") {
    gateway = new modules.githubRest.GitHubRestGateway({
      repository: REPOSITORY,
      token: "rest-token",
      apiBaseUrl: server.url,
      timeoutMs: 5000,
    });
  } else {
    const baseDir = await makeTempDir(t, "loomcode-task-005-gh-pagination-");
    const shim = await createGhShim(baseDir, { apiUrl: server.url });
    gateway = new modules.githubGh.GhCliGateway({
      repository: REPOSITORY,
      ghBinary: shim.ghBinary,
      environment: ghEnvironment(server.url, shim.logPath),
      timeoutMs: 10_000,
    });
  }

  await gateway.createPullRequest({
    title: "Other PR",
    head: "task/other",
    base: "release/v0.1.0",
  });
  for (let index = 0; index < 105; index += 1) {
    const number = 101 + index;
    server.state.pullRequests.set(number, {
      number,
      title: `Paginated PR ${number}`,
      body: "",
      state: "open",
      draft: false,
      merged: false,
      merged_at: null,
      merge_commit_sha: null,
      mergeable: true,
      mergeable_state: "clean",
      base: { ref: "release/v0.1.0", sha: GIT_RELEASE_SHA },
      head: { ref: "task/paginated", sha: GIT_HEAD_SHA },
      user: { login: "paginated-user" },
      html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
    });
  }
  const paginated = await gateway.listPullRequests({ state: "open", head: "task/paginated" });
  assert.equal(paginated.length, 105);
  assert.deepEqual(
    paginated.map((pull) => pull.number),
    Array.from({ length: 105 }, (_, index) => 101 + index),
  );
  assert.ok(paginated.every((pull) => pull.headBranch === "task/paginated"));
  const listRequests = server.requests
    .filter(
      (request) =>
        request.method === "GET" && request.path.startsWith(`/repos/${REPOSITORY}/pulls?`),
    )
    .map((request) => new URL(`http://127.0.0.1${request.path}`).searchParams);
  assert.ok(listRequests.length >= 2);
  for (const query of listRequests) {
    assert.equal(query.get("per_page"), "100");
    assert.equal(query.get("head"), "silicaloom:task/paginated");
  }

  const marker = `<!-- loomcode:review:1:9:${GIT_SUBJECT_A} -->`;
  const commitMarker = `<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`;
  const existingBody = `Existing review\n\n${marker}\n${commitMarker}`;
  for (let index = 0; index < 100; index += 1) {
    server.addReview(1, { id: index + 1, body: `Filler review ${index}` });
    server.addComment(1, { id: index + 1, body: `Filler comment ${index}` });
  }
  server.addReview(1, {
    id: 9001,
    body: existingBody,
    state: "APPROVED",
    commitSha: GIT_COMMIT_A,
  });
  server.addComment(1, { id: 9002, body: existingBody });
  const reviews = await gateway.getPullRequestReviews(1);
  assert.equal(reviews.length, 101);
  assert.equal(reviews.at(-1)?.id, "9001");
  const comments = await gateway.getPullRequestComments(1);
  assert.equal(comments.length, 101);
  assert.equal(comments.at(-1)?.id, "9002");
  const posted = await gateway.postReview(1, {
    round: 9,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    verdict: "approved",
    body: "Existing review",
  });
  assert.equal(posted.reviewId, "9001");
  assert.equal(posted.commentId, "9002");
  assert.equal(posted.marker, marker);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 101);
  assert.equal((await gateway.getPullRequestComments(1)).length, 101);
  const postRequests = server.requests.filter((request) => {
    if (request.method !== "POST") {
      return false;
    }
    const pathname = new URL(`http://127.0.0.1${request.path}`).pathname;
    return pathname.endsWith("/reviews") || pathname.endsWith("/comments");
  });
  assert.equal(postRequests.length, 0);

  const statuses = Array.from({ length: 105 }, (_, index) => ({
    context: `status-${index}`,
    state: "success",
    description: `status ${index}`,
    target_url: null,
    created_at: "2026-12-19T12:00:00.000Z",
    updated_at: "2026-12-19T12:00:00.000Z",
  }));
  server.state.statuses.set(GIT_COMMIT_A, statuses);
  const runs = Array.from({ length: 105 }, (_, index) => ({
    id: 1000 + index,
    name: `check-${index}`,
    status: "completed",
    conclusion: "success",
    head_sha: GIT_COMMIT_A,
    started_at: null,
    completed_at: null,
    details_url: null,
    output: null,
  }));
  server.state.checkRuns.set(GIT_COMMIT_A, runs);
  const fetchedStatuses = await gateway.getCommitStatuses(GIT_COMMIT_A);
  assert.equal(fetchedStatuses.length, 105);
  assert.equal(fetchedStatuses[0]?.context, "status-0");
  assert.equal(fetchedStatuses.at(-1)?.context, "status-104");
  const fetchedRuns = await gateway.getCheckRuns(GIT_COMMIT_A);
  assert.equal(fetchedRuns.length, 105);
  assert.equal(fetchedRuns[0]?.name, "check-0");
  assert.equal(fetchedRuns.at(-1)?.name, "check-104");
}

test("REST and gh gateways paginate list operations and normalize head filters", async (t) => {
  const modules = await loadGitHubModules();
  await runPaginationScenario(t, modules, "rest");
  await runPaginationScenario(t, modules, "gh");
});

test("gh CLI gateway normalizes failures, timeouts, missing binary, and redacts secrets", async (t) => {
  const modules = await loadGitHubModules();
  const baseDir = await makeTempDir(t, "loomcode-task-005-gh-errors-");
  const server = await startFakeGitHubServer(t, await serverOptions());
  const shim = await createGhShim(baseDir, { apiUrl: server.url });

  const authFailGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: shim.ghBinary,
    environment: ghEnvironment(server.url, shim.logPath, { GH_FAKE_AUTH_FAIL: "1" }),
    timeoutMs: 10_000,
  });
  await assert.rejects(
    () => authFailGateway.validateAuth(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      assert.match((error as Error).message, /not logged in|authenticate/i);
      return true;
    },
  );
  assert.equal(server.requests.length, 0);

  const readonlyGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: shim.ghBinary,
    environment: ghEnvironment(server.url, shim.logPath, { GH_FAKE_TOKEN: "readonly-token" }),
    timeoutMs: 10_000,
  });
  await assert.rejects(
    () => readonlyGateway.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403),
  );

  const badTokenGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: shim.ghBinary,
    environment: ghEnvironment(server.url, shim.logPath, {
      GH_FAKE_TOKEN: "bad-gh-token",
      GH_TOKEN: "bad-gh-token",
    }),
    timeoutMs: 10_000,
  });
  await assert.rejects(
    () => badTokenGateway.validateAuth(),
    (error: unknown) => {
      assertGitHubError(error, "GITHUB_AUTH_INVALID", 401);
      const failure = error as Error & { context?: unknown };
      const serialized = `${failure.message} ${JSON.stringify(failure.context ?? {})}`;
      assert.equal(serialized.includes("bad-gh-token"), false);
      assert.equal(serialized.includes("ghp_exampleSecretTokenValue"), false);
      assert.match(failure.message, /\[REDACTED\]/);
      return true;
    },
  );

  const serverErrorGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: shim.ghBinary,
    environment: ghEnvironment(server.url, shim.logPath),
    timeoutMs: 10_000,
  });
  server.injectNext("GET", `/repos/${REPOSITORY}`, {
    status: 403,
    body: { message: "Resource not accessible by integration" },
  });
  await assert.rejects(
    () => serverErrorGateway.getRepo(),
    (error: unknown) => assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}`, { status: 200, rawBody: "{broken" });
  await assert.rejects(
    () => serverErrorGateway.getRepo(),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_RESPONSE"),
  );
  server.injectNext("GET", `/repos/${REPOSITORY}`, { status: 200, body: { unexpected: true } });
  await assert.rejects(
    () => serverErrorGateway.getRepo(),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_RESPONSE"),
  );

  const missingBinaryGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: join(baseDir, "missing-gh"),
    environment: ghEnvironment(server.url, shim.logPath),
    timeoutMs: 1000,
  });
  await assert.rejects(
    () => missingBinaryGateway.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_CLI_UNAVAILABLE"),
  );

  const hangingGh = join(baseDir, "hanging-gh");
  await writeFile(
    hangingGh,
    `#!${process.execPath}\nsetTimeout(() => process.stdout.write("{}\\n"), 5000);\n`,
    "utf8",
  );
  await chmod(hangingGh, 0o755);
  const timeoutGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: hangingGh,
    environment: {},
    timeoutMs: 50,
  });
  await assert.rejects(
    () => timeoutGateway.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_TIMEOUT"),
  );

  const badOutputGh = join(baseDir, "bad-output-gh");
  await writeFile(
    badOutputGh,
    `#!${process.execPath}\nif (process.argv[2] === "auth") { process.stdout.write("ok\\n"); process.exit(0); }\nprocess.stdout.write("not json\\n");\n`,
    "utf8",
  );
  await chmod(badOutputGh, 0o755);
  const badOutputGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: badOutputGh,
    environment: {},
    timeoutMs: 1000,
  });
  await assert.rejects(
    () => badOutputGateway.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_RESPONSE"),
  );

  for (const options of [
    { repository: "bad", ghBinary: shim.ghBinary },
    { repository: REPOSITORY, ghBinary: 42 as unknown as string },
    { repository: REPOSITORY, ghBinary: shim.ghBinary, timeoutMs: -1 },
  ]) {
    assert.throws(
      () => new modules.githubGh.GhCliGateway(options),
      (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
    );
  }

  const invalidGateway = new modules.githubGh.GhCliGateway({
    repository: REPOSITORY,
    ghBinary: shim.ghBinary,
    environment: ghEnvironment(server.url, shim.logPath),
  });
  await assert.rejects(
    () => invalidGateway.getPullRequest(0),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
  );
});
