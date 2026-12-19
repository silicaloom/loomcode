import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeGitHubGateway } from "../helpers/fake-github.ts";
import {
  assertGitHubError,
  GIT_COMMIT_A,
  GIT_COMMIT_B,
  GIT_SUBJECT_A,
  GIT_SUBJECT_B,
  sha256,
  type GitHubBranchRules,
  type GitHubCommitStatus,
  type GitHubCheckRun,
} from "../helpers/github.ts";

const REPOSITORY = "silicaloom/loomcode";
const BRANCH_RULES: Record<string, GitHubBranchRules> = {
  "release/v0.1.0": {
    branch: "release/v0.1.0",
    protected: true,
    requiredChecks: ["unit", "e2e"],
    strict: true,
    requiredApprovingReviewCount: 1,
    enforceAdmins: true,
  },
};

const STATUSES: GitHubCommitStatus[] = [
  {
    context: "loomcode/unit",
    state: "success",
    description: "unit passed",
    targetUrl: null,
    createdAt: null,
    updatedAt: null,
  },
];

const CHECK_RUNS: GitHubCheckRun[] = [
  {
    id: "9001",
    name: "e2e",
    status: "completed",
    conclusion: "success",
    headSha: GIT_COMMIT_A,
    startedAt: null,
    completedAt: null,
    detailsUrl: null,
    outputTitle: "E2E",
    outputSummary: "passed",
  },
];

function createFake(options: ConstructorParameters<typeof FakeGitHubGateway>[0] = {}) {
  return new FakeGitHubGateway({
    repository: REPOSITORY,
    branches: {
      main: { commitSha: "a".repeat(40) },
      "release/v0.1.0": { commitSha: "b".repeat(40), protected: true },
      "task/task-005-github-gateway": { commitSha: "c".repeat(40) },
    },
    branchRules: BRANCH_RULES,
    statuses: { [GIT_COMMIT_A]: STATUSES },
    checkRuns: { [GIT_COMMIT_A]: CHECK_RUNS },
    mergeCommitSha: "9".repeat(40),
    ...options,
  });
}

test("fake GitHub gateway implements the full gateway contract with idempotent external actions", async () => {
  const gateway = createFake();
  const auth = await gateway.validateAuth();
  assert.equal(auth.identity.login, "codingpotato");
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
  assert.equal(repo.fullName, REPOSITORY);
  assert.equal(repo.owner, "silicaloom");
  assert.equal(repo.name, "loomcode");
  assert.equal(repo.defaultBranch, "main");
  assert.deepEqual(await gateway.getBranch("main"), {
    name: "main",
    commitSha: "a".repeat(40),
    protected: false,
  });
  await assert.rejects(
    () => gateway.getBranch("missing"),
    (error: unknown) => assertGitHubError(error, "GITHUB_NOT_FOUND", 404),
  );

  const created = await gateway.createPullRequest({
    title: "Task 005",
    body: "body",
    head: "task/task-005-github-gateway",
    base: "release/v0.1.0",
    draft: true,
  });
  assert.equal(created.number, 1);
  assert.equal(created.draft, true);
  assert.equal(created.baseSha, "b".repeat(40));
  assert.equal(created.headSha, "c".repeat(40));
  assert.deepEqual(await gateway.getPullRequest(1), created);
  await assert.rejects(
    () => gateway.getPullRequest(99),
    (error: unknown) => assertGitHubError(error, "GITHUB_NOT_FOUND", 404),
  );
  const updated = await gateway.updatePullRequest(1, {
    title: "Updated",
    body: "updated",
    base: "main",
  });
  assert.equal(updated.title, "Updated");
  assert.equal(updated.baseBranch, "main");
  assert.equal(updated.baseSha, "a".repeat(40));

  const second = await gateway.createPullRequest({
    title: "Second",
    head: "task/task-005-github-gateway",
    base: "release/v0.1.0",
  });
  assert.equal(second.number, 2);
  assert.equal(second.draft, false);
  assert.deepEqual(
    (await gateway.listPullRequests({ state: "open", base: "main" })).map((pull) => pull.number),
    [1],
  );
  assert.deepEqual(
    (await gateway.listPullRequests({ head: "task/task-005-github-gateway" })).map(
      (pull) => pull.number,
    ),
    [1, 2],
  );
  assert.deepEqual(
    (
      await gateway.listPullRequests({
        head: `silicaloom:task/task-005-github-gateway`,
      })
    ).map((pull) => pull.number),
    [1, 2],
  );
  await gateway.updatePullRequest(2, { state: "closed" });
  assert.deepEqual(
    (await gateway.listPullRequests({ state: "closed" })).map((pull) => pull.number),
    [2],
  );
  assert.deepEqual(
    (await gateway.listPullRequests({ state: "all" })).map((pull) => pull.number),
    [1, 2],
  );

  const reviewInput = {
    round: 1,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    verdict: "approved" as const,
    body: "Independent review",
  };
  const marker = `<!-- loomcode:review:1:1:${GIT_SUBJECT_A} -->`;
  const expectedBody = `Independent review\n\n${marker}\n<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`;
  const posted = await gateway.postReview(1, reviewInput);
  assert.equal(posted.marker, marker);
  assert.equal(posted.bodyDigest, sha256(expectedBody));
  assert.equal(posted.githubReviewId, posted.reviewId);
  assert.equal(posted.githubCommentId, posted.commentId);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 1);
  assert.equal((await gateway.getPullRequestComments(1)).length, 1);
  assert.deepEqual(await gateway.postReview(1, reviewInput), posted);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 1);
  assert.equal((await gateway.getPullRequestComments(1)).length, 1);
  await assert.rejects(
    () => gateway.postReview(1, { ...reviewInput, body: "changed" }),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );
  const secondRound = await gateway.postReview(1, {
    ...reviewInput,
    round: 2,
    verdict: "changes_requested",
    body: "Please fix",
  });
  assert.notEqual(secondRound.reviewId, posted.reviewId);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 2);
  assert.equal((await gateway.getPullRequestComments(1)).length, 2);

  assert.deepEqual(await gateway.getCommitStatuses(GIT_COMMIT_A), STATUSES);
  assert.deepEqual(await gateway.getCommitStatuses(GIT_COMMIT_B), []);
  assert.deepEqual(await gateway.getCheckRuns(GIT_COMMIT_A), CHECK_RUNS);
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
  assert.deepEqual(await gateway.getBranchRules("release/v0.1.0"), BRANCH_RULES["release/v0.1.0"]);
  assert.deepEqual(await gateway.getBranchRules("main"), {
    branch: "main",
    protected: false,
    requiredChecks: [],
    strict: false,
    requiredApprovingReviewCount: 0,
    enforceAdmins: false,
  });

  const mergeability = await gateway.getMergeability(1);
  assert.equal(mergeability.number, 1);
  assert.equal(mergeability.mergeable, true);
  assert.equal(mergeability.mergeableState, "clean");
  assert.equal(mergeability.merged, false);
  assert.equal(mergeability.mergeCommitSha, null);
  assert.equal(mergeability.baseSha, "a".repeat(40));
  assert.equal(mergeability.headSha, "c".repeat(40));
  const stateBefore = await gateway.getMergeState(1);
  assert.equal(stateBefore.state, "open");
  assert.equal(stateBefore.merged, false);
  assert.equal(stateBefore.mergeCommitSha, null);
  const merged = await gateway.mergePullRequest(1, "squash");
  assert.equal(merged.merged, true);
  assert.equal(merged.mergeCommitSha, "9".repeat(40));
  const stateAfter = await gateway.getMergeState(1);
  assert.equal(stateAfter.state, "closed");
  assert.equal(stateAfter.merged, true);
  assert.equal(stateAfter.mergeCommitSha, "9".repeat(40));
  assert.ok(stateAfter.mergedAt);
  const idempotentMerge = await gateway.mergePullRequest(1, "merge");
  assert.equal(idempotentMerge.merged, true);
  assert.equal(idempotentMerge.mergeCommitSha, "9".repeat(40));
  await assert.rejects(
    () => gateway.mergePullRequest(2, "merge"),
    (error: unknown) => assertGitHubError(error, "GITHUB_MERGE_BLOCKED", 405),
  );
  await assert.rejects(
    () => gateway.mergePullRequest(2, "invalid" as never),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST", 422),
  );

  assert.equal(await gateway.readTag("v0.1.0"), null);
  const lightweight = await gateway.createTag({
    name: "v0.1.0",
    commitSha: GIT_COMMIT_A,
    annotated: false,
  });
  assert.equal(lightweight.annotated, false);
  assert.equal(lightweight.message, null);
  assert.equal(lightweight.tagObjectSha, null);
  assert.deepEqual(
    await gateway.createTag({ name: "v0.1.0", commitSha: GIT_COMMIT_A, annotated: false }),
    lightweight,
  );
  await assert.rejects(
    () =>
      gateway.createTag({
        name: "v0.1.0",
        commitSha: GIT_COMMIT_B,
        annotated: false,
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_TAG_CONFLICT", 409),
  );
  const annotated = await gateway.createTag({
    name: "v0.2.0",
    commitSha: GIT_COMMIT_B,
    message: "Release v0.2.0",
  });
  assert.equal(annotated.annotated, true);
  assert.equal(annotated.message, "Release v0.2.0");
  assert.match(annotated.tagObjectSha ?? "", /^[0-9a-f]{40}$/);
  assert.deepEqual(await gateway.readTag("v0.2.0"), annotated);
  assert.deepEqual(await gateway.listTags(), [lightweight, annotated]);
  await assert.rejects(
    () =>
      gateway.createTag({
        name: "v0.3.0",
        commitSha: GIT_COMMIT_B,
        annotated: true,
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
  );
  await assert.rejects(
    () =>
      gateway.postReview(1, {
        ...reviewInput,
        round: 0,
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
  );
  await assert.rejects(
    () =>
      gateway.postReview(1, {
        ...reviewInput,
        round: 3,
        subjectTreeSha: "bad",
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
  );
  await assert.rejects(
    () =>
      gateway.postReview(1, {
        ...reviewInput,
        round: 3,
        commitSha: "bad",
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
  );
  await assert.rejects(
    () =>
      gateway.postReview(1, {
        ...reviewInput,
        round: 3,
        body: `body\n${marker}`,
      }),
    (error: unknown) => assertGitHubError(error, "GITHUB_INVALID_REQUEST"),
  );
});

test("fake GitHub gateway injects failures before and after effects and validates auth failures", async () => {
  const authFailure = createFake({
    authFailure: { code: "GITHUB_AUTH_INVALID", message: "token revoked", status: 401 },
  });
  await assert.rejects(
    () => authFailure.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_AUTH_INVALID", 401),
  );
  const readonly = createFake({ permissions: { push: false, maintain: false, admin: false } });
  await assert.rejects(
    () => readonly.validateAuth(),
    (error: unknown) => assertGitHubError(error, "GITHUB_PERMISSION_DENIED", 403),
  );

  const gateway = createFake();
  gateway.injectFailure("validateAuth", "auth down");
  await assert.rejects(() => gateway.validateAuth(), /auth down/);
  assert.equal((await gateway.validateAuth()).identity.login, "codingpotato");

  gateway.injectFailure("getRepo", "after effect", { stage: "afterEffect" });
  await assert.rejects(() => gateway.getRepo(), /after effect/);
  assert.equal((await gateway.getRepo()).fullName, REPOSITORY);

  gateway.injectFailure("createPullRequest", "before create");
  await assert.rejects(
    () => gateway.createPullRequest({ title: "x", head: "h", base: "main" }),
    /before create/,
  );
  const pull = await gateway.createPullRequest({ title: "x", head: "h", base: "main" });
  assert.equal(pull.number, 1);

  gateway.injectFailure("postReview", "after review", {
    stage: "afterReview",
  });
  const input = {
    round: 1,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    verdict: "approved" as const,
    body: "Review body",
  };
  await assert.rejects(() => gateway.postReview(1, input), /after review/);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 1);
  assert.equal((await gateway.getPullRequestComments(1)).length, 0);
  const reconciled = await gateway.postReview(1, input);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 1);
  assert.equal((await gateway.getPullRequestComments(1)).length, 1);
  assert.equal((await gateway.getPullRequestReviews(1))[0]?.id, reconciled.reviewId);

  gateway.injectFailure("postReview", "after comment", {
    stage: "afterComment",
  });
  const secondInput = { ...input, round: 2, body: "Second review" };
  await assert.rejects(() => gateway.postReview(1, secondInput), /after comment/);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 2);
  assert.equal((await gateway.getPullRequestComments(1)).length, 2);
  const reconciledSecond = await gateway.postReview(1, secondInput);
  assert.equal((await gateway.getPullRequestReviews(1)).length, 2);
  assert.equal((await gateway.getPullRequestComments(1)).length, 2);
  assert.equal((await gateway.getPullRequestComments(1))[1]?.id, reconciledSecond.commentId);
});

test("fake GitHub gateway races, duplicates, missing IDs, and mismatches are rejected without duplicate posts", async () => {
  const gateway = createFake();
  const pull = await gateway.createPullRequest({ title: "x", head: "h", base: "main" });
  const number = pull.number;
  const input = {
    round: 1,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    verdict: "approved" as const,
    body: "Review body",
  };
  const marker = `<!-- loomcode:review:${number}:1:${GIT_SUBJECT_A} -->`;
  const commitMarker = `<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`;
  const expectedBody = `Review body\n\n${marker}\n${commitMarker}`;

  gateway.injectRace("postReview", () => {
    gateway.addReview(number, {
      id: "700",
      body: expectedBody,
      state: "APPROVED",
      commitSha: GIT_COMMIT_B,
      authorLogin: "other",
      submittedAt: null,
    });
  });
  await assert.rejects(
    () => gateway.postReview(number, input),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );
  assert.equal((await gateway.getPullRequestReviews(number)).length, 1);

  const missingIdGateway = createFake();
  const missingPull = await missingIdGateway.createPullRequest({
    title: "x",
    head: "h",
    base: "main",
  });
  const missingMarker = `<!-- loomcode:review:${missingPull.number}:1:${GIT_SUBJECT_A} -->`;
  const missingBody = `Review body\n\n${missingMarker}\n${commitMarker}`;
  missingIdGateway.injectRace("postReview", () => {
    missingIdGateway.addReview(missingPull.number, {
      id: "",
      body: missingBody,
      state: "APPROVED",
      commitSha: GIT_COMMIT_A,
      authorLogin: null,
      submittedAt: null,
    });
  });
  await assert.rejects(
    () => missingIdGateway.postReview(missingPull.number, input),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );

  const missingCommentGateway = createFake();
  const commentPull = await missingCommentGateway.createPullRequest({
    title: "x",
    head: "h",
    base: "main",
  });
  const commentMarker = `<!-- loomcode:review:${commentPull.number}:1:${GIT_SUBJECT_A} -->`;
  const commentBody = `Review body\n\n${commentMarker}\n${commitMarker}`;
  missingCommentGateway.injectRace("postReview", () => {
    missingCommentGateway.addComment(commentPull.number, { id: " ", body: commentBody });
  });
  await assert.rejects(
    () => missingCommentGateway.postReview(commentPull.number, input),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );

  const duplicateGateway = createFake();
  const duplicatePull = await duplicateGateway.createPullRequest({
    title: "x",
    head: "h",
    base: "main",
  });
  const duplicateMarker = `<!-- loomcode:review:${duplicatePull.number}:1:${GIT_SUBJECT_A} -->`;
  const duplicateBody = `Review body\n\n${duplicateMarker}\n${commitMarker}`;
  duplicateGateway.injectRace("postReview", () => {
    duplicateGateway.addComment(duplicatePull.number, { id: "801", body: duplicateBody });
    duplicateGateway.addComment(duplicatePull.number, { id: "802", body: duplicateBody });
  });
  await assert.rejects(
    () => duplicateGateway.postReview(duplicatePull.number, input),
    (error: unknown) => assertGitHubError(error, "GITHUB_RECONCILIATION_CONFLICT", 409),
  );

  const concurrentGateway = createFake();
  const concurrentPull = await concurrentGateway.createPullRequest({
    title: "x",
    head: "h",
    base: "main",
  });
  const [first, second] = await Promise.all([
    concurrentGateway.postReview(concurrentPull.number, {
      ...input,
      subjectTreeSha: GIT_SUBJECT_B,
      commitSha: GIT_COMMIT_B,
      body: "Concurrent",
    }),
    concurrentGateway.postReview(concurrentPull.number, {
      ...input,
      subjectTreeSha: GIT_SUBJECT_B,
      commitSha: GIT_COMMIT_B,
      body: "Concurrent",
    }),
  ]);
  assert.deepEqual(first, second);
  assert.equal((await concurrentGateway.getPullRequestReviews(concurrentPull.number)).length, 1);
  assert.equal((await concurrentGateway.getPullRequestComments(concurrentPull.number)).length, 1);

  const existingCommentGateway = createFake();
  const existingPull = await existingCommentGateway.createPullRequest({
    title: "x",
    head: "h",
    base: "main",
  });
  const existingMarker = `<!-- loomcode:review:${existingPull.number}:1:${GIT_SUBJECT_A} -->`;
  const existingBody = `Review body\n\n${existingMarker}\n${commitMarker}`;
  existingCommentGateway.addComment(existingPull.number, { id: "900", body: existingBody });
  const reconciled = await existingCommentGateway.postReview(existingPull.number, input);
  assert.equal(reconciled.commentId, "900");
  assert.equal((await existingCommentGateway.getPullRequestReviews(existingPull.number)).length, 1);
  assert.equal(
    (await existingCommentGateway.getPullRequestComments(existingPull.number)).length,
    1,
  );

  const seeded = createFake({
    pullRequests: [
      {
        number: 1,
        title: "Seeded",
        body: "",
        state: "open",
        draft: false,
        merged: false,
        mergedAt: null,
        mergeCommitSha: null,
        baseBranch: "main",
        baseSha: "a".repeat(40),
        headBranch: "task/x",
        headSha: "c".repeat(40),
        authorLogin: "codingpotato",
        htmlUrl: null,
        mergeable: true,
        mergeableState: "clean",
      },
    ],
    reviews: {
      1: [
        {
          id: "101",
          body: `Review body\n\n<!-- loomcode:review:1:1:${GIT_SUBJECT_A} -->\n${commitMarker}`,
          state: "APPROVED",
          commitSha: GIT_COMMIT_A,
          authorLogin: "reviewer",
          submittedAt: null,
        },
      ],
    },
    comments: {},
    tags: [
      {
        name: "v0.1.0",
        commitSha: GIT_COMMIT_A,
        annotated: false,
        message: null,
        tagObjectSha: null,
      },
    ],
  });
  assert.equal((await seeded.getPullRequest(1)).title, "Seeded");
  assert.equal((await seeded.readTag("v0.1.0"))?.name, "v0.1.0");
});
