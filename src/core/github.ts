import { createHash } from "node:crypto";

import { GitHubError } from "./errors.ts";
import { redactSecrets } from "./sandbox.ts";

export const GITHUB_REVIEW_MARKER_PREFIX = "<!-- loomcode:review:";
export const GITHUB_REVIEW_COMMIT_MARKER_PREFIX = "<!-- loomcode:review-commit:";

const MARKER_SUFFIX = " -->";
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const REPOSITORY_PART_PATTERN = /^[A-Za-z0-9_.-]+$/;
const MARKER_INJECTION_PATTERN = /<!--\s*loomcode:review(?:-commit)?:/i;

export interface GitHubRepositoryParts {
  owner: string;
  name: string;
  fullName: string;
}

export interface ReviewPostIdentity {
  marker: string;
  commitSha: string;
  bodyDigest: string;
}

export interface AuthoritativeReviewRecord {
  id: string;
  body: string;
  commitSha?: string | null;
}

export interface AuthoritativeCommentRecord {
  id: string;
  body: string;
}

export interface AuthoritativeReviewState {
  reviews: AuthoritativeReviewRecord[];
  comments: AuthoritativeCommentRecord[];
}

export interface ReviewPostClaim extends ReviewPostIdentity {
  reviewId: string;
  commentId: string;
}

export interface ReviewPostInput {
  prNumber: number;
  round: number;
  subjectTreeSha: string;
  commitSha: string;
  body: string;
}

export interface PreparedReviewPost {
  marker: string;
  body: string;
  bodyDigest: string;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function invalidRequest(path: string, message: string): GitHubError {
  return new GitHubError(message, {
    code: "GITHUB_INVALID_REQUEST",
    path,
    nextAction: "Correct the GitHub request input and retry the operation.",
    status: 422,
  });
}

function reconciliationConflict(path: string, message: string): GitHubError {
  return new GitHubError(message, {
    code: "GITHUB_RECONCILIATION_CONFLICT",
    path,
    nextAction:
      "Inspect the authoritative GitHub review and comment records, resolve the mismatch, and reconcile before retrying.",
    status: 409,
  });
}

function requirePositiveInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw invalidRequest(path, `${path} must be a positive integer`);
  }
  return value;
}

function requireGitSha(value: unknown, path: string): string {
  if (typeof value !== "string" || !GIT_SHA_PATTERN.test(value)) {
    throw invalidRequest(path, `${path} must be a 40-character lowercase Git SHA`);
  }
  return value;
}

function requireSha256(value: unknown, path: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw invalidRequest(path, `${path} must be a 64-character lowercase SHA-256 hex digest`);
  }
  return value;
}

function requireNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalidRequest(path, `${path} must be a non-empty string`);
  }
  return value;
}

function hasExactLine(body: string, expected: string): boolean {
  return body.split(/\r?\n/).includes(expected);
}

function validateMatchedReview(
  review: AuthoritativeReviewRecord,
  identity: ReviewPostIdentity,
): void {
  if (typeof review.id !== "string" || review.id.trim().length === 0) {
    throw reconciliationConflict(
      "github.review.id",
      "Authoritative GitHub review is missing its review ID",
    );
  }
  if (review.commitSha !== identity.commitSha) {
    throw reconciliationConflict(
      "github.review.commitSha",
      "Authoritative GitHub review commit SHA does not match the expected commit SHA",
    );
  }
  if (
    sha256Hex(review.body) !== identity.bodyDigest ||
    !hasExactLine(review.body, identity.marker)
  ) {
    throw reconciliationConflict(
      "github.review.bodyDigest",
      "Authoritative GitHub review body digest or marker does not match the expected review post",
    );
  }
}

function validateMatchedComment(
  comment: AuthoritativeCommentRecord,
  identity: ReviewPostIdentity,
): void {
  if (typeof comment.id !== "string" || comment.id.trim().length === 0) {
    throw reconciliationConflict(
      "github.comment.id",
      "Authoritative GitHub comment is missing its comment ID",
    );
  }
  const commitMarker = computeReviewCommitMarker(identity.commitSha);
  if (
    sha256Hex(comment.body) !== identity.bodyDigest ||
    !hasExactLine(comment.body, identity.marker) ||
    !hasExactLine(comment.body, commitMarker)
  ) {
    throw reconciliationConflict(
      "github.comment.bodyDigest",
      "Authoritative GitHub comment body digest or markers do not match the expected review post",
    );
  }
}

export function parseGitHubRepository(repository: string): GitHubRepositoryParts {
  if (typeof repository !== "string") {
    throw invalidRequest("github.repository", "repository must be an owner/name string");
  }
  const parts = repository.split("/");
  if (parts.length !== 2) {
    throw invalidRequest("github.repository", "repository must have the form owner/name");
  }
  const [owner, name] = parts;
  if (
    owner.length === 0 ||
    name.length === 0 ||
    !REPOSITORY_PART_PATTERN.test(owner) ||
    !REPOSITORY_PART_PATTERN.test(name)
  ) {
    throw invalidRequest(
      "github.repository",
      "repository owner and name must contain only letters, digits, '.', '_', or '-'",
    );
  }
  if (owner === "." || owner === ".." || name === "." || name === "..") {
    throw invalidRequest(
      "github.repository",
      "repository owner and name must not be '.' or '..' path segments",
    );
  }
  return { owner, name, fullName: `${owner}/${name}` };
}

export function computeReviewMarker(
  prNumber: number,
  round: number,
  subjectTreeSha: string,
): string {
  requirePositiveInteger(prNumber, "github.review.prNumber");
  requirePositiveInteger(round, "github.review.round");
  requireGitSha(subjectTreeSha, "github.review.subjectTreeSha");
  return `${GITHUB_REVIEW_MARKER_PREFIX}${prNumber}:${round}:${subjectTreeSha}${MARKER_SUFFIX}`;
}

export function computeReviewCommitMarker(commitSha: string): string {
  requireGitSha(commitSha, "github.review.commitSha");
  return `${GITHUB_REVIEW_COMMIT_MARKER_PREFIX}${commitSha}${MARKER_SUFFIX}`;
}

export function buildReviewPost(input: ReviewPostInput): PreparedReviewPost {
  const prNumber = requirePositiveInteger(input.prNumber, "github.review.prNumber");
  const round = requirePositiveInteger(input.round, "github.review.round");
  const subjectTreeSha = requireGitSha(input.subjectTreeSha, "github.review.subjectTreeSha");
  const commitSha = requireGitSha(input.commitSha, "github.review.commitSha");
  if (typeof input.body !== "string") {
    throw invalidRequest("github.review.body", "review body must be a string");
  }
  if (MARKER_INJECTION_PATTERN.test(input.body)) {
    throw invalidRequest(
      "github.review.body",
      "review body must not contain LoomCode review markers",
    );
  }
  const marker = computeReviewMarker(prNumber, round, subjectTreeSha);
  const commitMarker = computeReviewCommitMarker(commitSha);
  const trimmed = input.body.trimEnd();
  const body =
    trimmed.length > 0 ? `${trimmed}\n\n${marker}\n${commitMarker}` : `${marker}\n${commitMarker}`;
  return { marker, body, bodyDigest: sha256Hex(body) };
}

export function findMatchingReviewPost(
  identity: ReviewPostIdentity,
  authoritative: AuthoritativeReviewState,
): {
  review: AuthoritativeReviewRecord | null;
  comment: AuthoritativeCommentRecord | null;
} {
  requireNonEmptyString(identity.marker, "github.review.marker");
  const commitSha = requireGitSha(identity.commitSha, "github.review.commitSha");
  const bodyDigest = requireSha256(identity.bodyDigest, "github.review.bodyDigest");
  const normalizedIdentity: ReviewPostIdentity = {
    marker: identity.marker,
    commitSha,
    bodyDigest,
  };

  const matchingReviews = authoritative.reviews.filter((review) =>
    hasExactLine(review.body, normalizedIdentity.marker),
  );
  if (matchingReviews.length > 1) {
    throw reconciliationConflict(
      "github.review.marker",
      "Multiple authoritative GitHub reviews match the deterministic marker",
    );
  }
  const review = matchingReviews[0] ?? null;
  if (review) {
    validateMatchedReview(review, normalizedIdentity);
  }

  const matchingComments = authoritative.comments.filter((comment) =>
    hasExactLine(comment.body, normalizedIdentity.marker),
  );
  if (matchingComments.length > 1) {
    throw reconciliationConflict(
      "github.comment.marker",
      "Multiple authoritative GitHub comments match the deterministic marker",
    );
  }
  const comment = matchingComments[0] ?? null;
  if (comment) {
    validateMatchedComment(comment, normalizedIdentity);
  }

  return { review, comment };
}

export function verifyAuthoritativeReviewPost(
  claim: ReviewPostClaim,
  authoritative: AuthoritativeReviewState,
): {
  review: AuthoritativeReviewRecord;
  comment: AuthoritativeCommentRecord;
} {
  requireNonEmptyString(claim.marker, "github.review.marker");
  const commitSha = requireGitSha(claim.commitSha, "github.review.commitSha");
  const bodyDigest = requireSha256(claim.bodyDigest, "github.review.bodyDigest");
  const reviewId = requireNonEmptyString(claim.reviewId, "github.review.reviewId");
  const commentId = requireNonEmptyString(claim.commentId, "github.review.commentId");

  const matched = findMatchingReviewPost(
    { marker: claim.marker, commitSha, bodyDigest },
    authoritative,
  );
  if (!matched.review) {
    throw reconciliationConflict(
      "github.review.reviewId",
      `Authoritative GitHub review ID ${reviewId} was not found`,
    );
  }
  if (matched.review.id !== reviewId) {
    throw reconciliationConflict(
      "github.review.reviewId",
      `Authoritative GitHub review ID ${matched.review.id} does not match claimed review ID ${reviewId}`,
    );
  }
  if (!matched.comment) {
    throw reconciliationConflict(
      "github.review.commentId",
      `Authoritative GitHub comment ID ${commentId} was not found`,
    );
  }
  if (matched.comment.id !== commentId) {
    throw reconciliationConflict(
      "github.review.commentId",
      `Authoritative GitHub comment ID ${matched.comment.id} does not match claimed comment ID ${commentId}`,
    );
  }
  return { review: matched.review, comment: matched.comment };
}

export function redactGitHubSecrets(
  input: string,
  secrets: readonly (string | undefined)[] = [],
): string {
  let redacted = redactSecrets(input);
  const values = secrets
    .filter((secret): secret is string => typeof secret === "string" && secret.length > 0)
    .sort((left, right) => right.length - left.length);
  for (const secret of values) {
    redacted = redacted.split(secret).join("[REDACTED]");
  }
  return redacted;
}
