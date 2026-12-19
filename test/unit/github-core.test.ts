import assert from "node:assert/strict";
import { test } from "node:test";

import { loadCoreModule } from "../helpers/fixtures.ts";
import {
  GIT_COMMIT_A,
  GIT_COMMIT_B,
  GIT_SUBJECT_A,
  loadGitHubCoreModule,
  sha256,
  type GitHubCoreModule,
  type GitHubErrorLike,
} from "../helpers/github.ts";

const MARKER = `<!-- loomcode:review:7:2:${GIT_SUBJECT_A} -->`;
const COMMIT_MARKER = `<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`;

function expectGitHubError(fn: () => unknown, code: string, pathPart?: string): GitHubErrorLike {
  let captured: GitHubErrorLike | undefined;
  assert.throws(fn, (error: unknown) => {
    const failure = error as GitHubErrorLike;
    assert.ok(failure instanceof Error);
    assert.equal(failure.code, code);
    assert.ok(failure.path.length > 0);
    assert.ok(failure.nextAction.length > 0);
    if (pathPart !== undefined) {
      assert.match(failure.path, new RegExp(pathPart));
    }
    captured = failure;
    return true;
  });
  return captured as GitHubErrorLike;
}

function reviewBody(body: string, marker = MARKER, commitMarker = COMMIT_MARKER): string {
  return `${body}\n\n${marker}\n${commitMarker}`;
}

test("GitHub repository, marker, and review post builders validate inputs and are deterministic", async () => {
  const core = await loadGitHubCoreModule();
  assert.equal(core.GITHUB_REVIEW_MARKER_PREFIX, "<!-- loomcode:review:");

  assert.deepEqual(core.parseGitHubRepository("silicaloom/loomcode"), {
    owner: "silicaloom",
    name: "loomcode",
    fullName: "silicaloom/loomcode",
  });
  assert.deepEqual(core.parseGitHubRepository("org-1/repo.name_2"), {
    owner: "org-1",
    name: "repo.name_2",
    fullName: "org-1/repo.name_2",
  });
  for (const invalid of [
    "",
    "missing-slash",
    "/name",
    "owner/",
    "a/b/c",
    "owner /name",
    "owner/na me",
    "owner/name\n",
    "own@r/name",
    "owner/na*me",
    " owner/name",
    "../user",
    "owner/..",
    "./repo",
    "owner/.",
  ]) {
    expectGitHubError(
      () => core.parseGitHubRepository(invalid),
      "GITHUB_INVALID_REQUEST",
      "repository",
    );
  }
  expectGitHubError(
    () => core.parseGitHubRepository(null as unknown as string),
    "GITHUB_INVALID_REQUEST",
    "repository",
  );

  assert.equal(core.computeReviewMarker(7, 2, GIT_SUBJECT_A), MARKER);
  assert.equal(core.computeReviewMarker(7, 2, GIT_SUBJECT_A), MARKER);
  assert.equal(core.computeReviewCommitMarker(GIT_COMMIT_A), COMMIT_MARKER);
  expectGitHubError(
    () => core.computeReviewMarker(0, 2, GIT_SUBJECT_A),
    "GITHUB_INVALID_REQUEST",
    "prNumber",
  );
  assert.throws(() => core.computeReviewMarker(1.5, 2, GIT_SUBJECT_A), {
    code: "GITHUB_INVALID_REQUEST",
  });
  assert.throws(() => core.computeReviewMarker(1, 0, GIT_SUBJECT_A), {
    code: "GITHUB_INVALID_REQUEST",
  });
  assert.throws(() => core.computeReviewMarker(1, 2, "not-a-sha"), {
    code: "GITHUB_INVALID_REQUEST",
  });
  assert.throws(() => core.computeReviewCommitMarker("ABC"), {
    code: "GITHUB_INVALID_REQUEST",
  });

  const built = core.buildReviewPost({
    prNumber: 7,
    round: 2,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    body: "  Review summary\nwith findings  \n\n",
  });
  assert.equal(built.marker, MARKER);
  assert.equal(built.body, reviewBody("  Review summary\nwith findings"));
  assert.equal(built.bodyDigest, sha256(built.body));
  const rebuilt = core.buildReviewPost({
    prNumber: 7,
    round: 2,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    body: "  Review summary\nwith findings  \n\n",
  });
  assert.deepEqual(rebuilt, built);

  const emptyBody = core.buildReviewPost({
    prNumber: 7,
    round: 2,
    subjectTreeSha: GIT_SUBJECT_A,
    commitSha: GIT_COMMIT_A,
    body: " \n\t",
  });
  assert.equal(emptyBody.body, `${MARKER}\n${COMMIT_MARKER}`);

  for (const injectedBody of [
    `summary\n${MARKER}`,
    "summary <!-- loomcode:review:1:1:abc -->",
    `summary\n<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`,
    "<!-- LOOMCODE:REVIEW:1:1:abc -->",
  ]) {
    expectGitHubError(
      () =>
        core.buildReviewPost({
          prNumber: 7,
          round: 2,
          subjectTreeSha: GIT_SUBJECT_A,
          commitSha: GIT_COMMIT_A,
          body: injectedBody,
        }),
      "GITHUB_INVALID_REQUEST",
      "body",
    );
  }
  for (const invalid of [
    { prNumber: 0, round: 1, subjectTreeSha: GIT_SUBJECT_A, commitSha: GIT_COMMIT_A, body: "" },
    { prNumber: 1, round: 0, subjectTreeSha: GIT_SUBJECT_A, commitSha: GIT_COMMIT_A, body: "" },
    {
      prNumber: 1,
      round: 1,
      subjectTreeSha: "bad",
      commitSha: GIT_COMMIT_A,
      body: "",
    },
    { prNumber: 1, round: 1, subjectTreeSha: GIT_SUBJECT_A, commitSha: "bad", body: "" },
    { prNumber: 1, round: 1, subjectTreeSha: GIT_SUBJECT_A, commitSha: GIT_COMMIT_A, body: 1 },
  ]) {
    expectGitHubError(
      () => core.buildReviewPost(invalid as Parameters<GitHubCoreModule["buildReviewPost"]>[0]),
      "GITHUB_INVALID_REQUEST",
    );
  }
});

test("review reconciliation matches marker, commit SHA, body digest, and rejects conflicts", async () => {
  const core = await loadGitHubCoreModule();
  const identity = {
    marker: MARKER,
    commitSha: GIT_COMMIT_A,
    bodyDigest: sha256(reviewBody("ok")),
  };
  const review = { id: "101", body: reviewBody("ok"), commitSha: GIT_COMMIT_A };
  const comment = { id: "202", body: reviewBody("ok") };

  assert.deepEqual(core.findMatchingReviewPost(identity, { reviews: [], comments: [] }), {
    review: null,
    comment: null,
  });
  assert.deepEqual(
    core.findMatchingReviewPost(identity, { reviews: [review], comments: [comment] }),
    { review, comment },
  );
  assert.deepEqual(
    core.findMatchingReviewPost(identity, {
      reviews: [{ id: "9", body: "unrelated", commitSha: null }],
      comments: [{ id: "8", body: "unrelated" }],
    }),
    { review: null, comment: null },
  );

  expectGitHubError(
    () => core.findMatchingReviewPost({ ...identity, marker: "" }, { reviews: [], comments: [] }),
    "GITHUB_INVALID_REQUEST",
    "marker",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost({ ...identity, commitSha: "bad" }, { reviews: [], comments: [] }),
    "GITHUB_INVALID_REQUEST",
    "commitSha",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(
        { ...identity, bodyDigest: "bad" },
        { reviews: [], comments: [] },
      ),
    "GITHUB_INVALID_REQUEST",
    "bodyDigest",
  );

  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [review, { ...review, id: "102" }],
        comments: [],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [review],
        comments: [comment, { ...comment, id: "203" }],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "comment",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [{ ...review, id: "" }],
        comments: [],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review.id",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [{ ...review, commitSha: GIT_COMMIT_B }],
        comments: [],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review.commitSha",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [{ ...review, commitSha: null }],
        comments: [],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review.commitSha",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [{ ...review, body: reviewBody("tampered") }],
        comments: [],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review.bodyDigest",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [{ ...review, body: `ok\n${MARKER}` }],
        comments: [],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review.bodyDigest",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [],
        comments: [{ ...comment, id: " " }],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "comment.id",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [],
        comments: [{ ...comment, body: reviewBody("tampered") }],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "comment.bodyDigest",
  );
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(identity, {
        reviews: [],
        comments: [{ ...comment, body: `${MARKER}\n${sha256("x")}` }],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "comment.bodyDigest",
  );
  const wrongCommitComment = `${reviewBody("ok").replace(
    `<!-- loomcode:review-commit:${GIT_COMMIT_A} -->`,
    `<!-- loomcode:review-commit:${GIT_COMMIT_B} -->`,
  )}`;
  expectGitHubError(
    () =>
      core.findMatchingReviewPost(
        { marker: MARKER, commitSha: GIT_COMMIT_A, bodyDigest: sha256(wrongCommitComment) },
        { reviews: [], comments: [{ ...comment, body: wrongCommitComment }] },
      ),
    "GITHUB_RECONCILIATION_CONFLICT",
    "comment.bodyDigest",
  );
});

test("authoritative review verification rejects missing, mismatched, and duplicate IDs", async () => {
  const core = await loadGitHubCoreModule();
  const body = reviewBody("ok");
  const review = { id: "101", body, commitSha: GIT_COMMIT_A };
  const comment = { id: "202", body };
  const claim = {
    marker: MARKER,
    commitSha: GIT_COMMIT_A,
    bodyDigest: sha256(body),
    reviewId: "101",
    commentId: "202",
  };

  assert.deepEqual(
    core.verifyAuthoritativeReviewPost(claim, { reviews: [review], comments: [comment] }),
    { review, comment },
  );
  for (const invalidClaim of [
    { ...claim, marker: "" },
    { ...claim, commitSha: "bad" },
    { ...claim, bodyDigest: "bad" },
    { ...claim, reviewId: "" },
    { ...claim, commentId: " " },
  ]) {
    expectGitHubError(
      () =>
        core.verifyAuthoritativeReviewPost(invalidClaim, {
          reviews: [review],
          comments: [comment],
        }),
      "GITHUB_INVALID_REQUEST",
    );
  }
  expectGitHubError(
    () => core.verifyAuthoritativeReviewPost(claim, { reviews: [], comments: [comment] }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "reviewId",
  );
  expectGitHubError(
    () => core.verifyAuthoritativeReviewPost(claim, { reviews: [review], comments: [] }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "commentId",
  );
  expectGitHubError(
    () =>
      core.verifyAuthoritativeReviewPost(claim, {
        reviews: [{ ...review, id: "999" }],
        comments: [comment],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "reviewId",
  );
  expectGitHubError(
    () =>
      core.verifyAuthoritativeReviewPost(claim, {
        reviews: [review],
        comments: [{ ...comment, id: "999" }],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "commentId",
  );
  expectGitHubError(
    () =>
      core.verifyAuthoritativeReviewPost(claim, {
        reviews: [review, { ...review, id: "103" }],
        comments: [comment],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review",
  );
  expectGitHubError(
    () =>
      core.verifyAuthoritativeReviewPost(claim, {
        reviews: [{ ...review, commitSha: GIT_COMMIT_B }],
        comments: [comment],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "review.commitSha",
  );
  expectGitHubError(
    () =>
      core.verifyAuthoritativeReviewPost(claim, {
        reviews: [review],
        comments: [{ ...comment, body: reviewBody("changed") }],
      }),
    "GITHUB_RECONCILIATION_CONFLICT",
    "comment.bodyDigest",
  );
});

test("GitHub secret redaction removes explicit secrets and all built-in token patterns", async () => {
  const core = await loadGitHubCoreModule();
  const input = [
    "token=rest-token-value",
    "Bearer abc.def-123",
    "ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "gho_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "ghu_cccccccccccccccccccccccccccccccccccc",
    "ghs_dddddddddddddddddddddddddddddddddddd",
    "ghr_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    "github_pat_ffffffffffffffffffffffffffffffff",
    "sk-1234567890abcdef",
    "GITHUB_TOKEN=another-secret",
  ].join(" ");
  const redacted = core.redactGitHubSecrets(input, [
    "rest-token-value",
    "abc.def-123",
    "another-secret",
    undefined,
    "",
  ]);
  for (const secret of [
    "rest-token-value",
    "abc.def-123",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "sk-1234567890abcdef",
    "another-secret",
  ]) {
    assert.equal(redacted.includes(secret), false, `${secret} must be redacted`);
  }
  assert.match(redacted, /\[REDACTED\]/);
  assert.equal(core.redactGitHubSecrets("plain text", []), "plain text");
  assert.equal(
    core.redactGitHubSecrets("prefix rest-token suffix", ["rest-token", "rest"]),
    "prefix [REDACTED] suffix",
  );
});

test("GitHubError defaults and custom details follow LoomError conventions", async () => {
  const errors = await loadCoreModule<{
    GitHubError: new (
      message: string,
      options: {
        code?: string;
        path: string;
        nextAction?: string;
        status?: number;
        context?: Record<string, unknown>;
      },
    ) => GitHubErrorLike;
  }>("src/core/errors.ts");
  const defaultError = new errors.GitHubError("failed", { path: "github.request" });
  assert.equal(defaultError.name, "GitHubError");
  assert.equal(defaultError.code, "GITHUB_ERROR");
  assert.equal(defaultError.path, "github.request");
  assert.match(defaultError.nextAction, /GitHub/);
  assert.equal(defaultError.status, undefined);

  const custom = new errors.GitHubError("denied", {
    code: "GITHUB_PERMISSION_DENIED",
    path: "github.auth.permissions",
    nextAction: "Grant write access.",
    status: 403,
    context: { login: "readonly-user" },
  });
  assert.equal(custom.code, "GITHUB_PERMISSION_DENIED");
  assert.equal(custom.status, 403);
  assert.equal(custom.nextAction, "Grant write access.");
  assert.deepEqual(custom.context, { login: "readonly-user" });
});
