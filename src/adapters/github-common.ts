import {
  buildReviewPost,
  findMatchingReviewPost,
  parseGitHubRepository,
  verifyAuthoritativeReviewPost,
  type AuthoritativeReviewState,
} from "../core/github.ts";
import { GitHubError } from "../core/errors.ts";
import type {
  GitHubAuthValidation,
  GitHubBranch,
  GitHubBranchRules,
  GitHubCheckRun,
  GitHubComment,
  GitHubCommitStatus,
  GitHubGateway,
  GitHubIdentity,
  GitHubMergeMethod,
  GitHubMergeResult,
  GitHubMergeState,
  GitHubMergeability,
  GitHubPermissions,
  GitHubPostReviewResult,
  GitHubPullRequest,
  GitHubPullRequestCreateInput,
  GitHubPullRequestFilters,
  GitHubPullRequestUpdateInput,
  GitHubRepository,
  GitHubRequiredChecks,
  GitHubReview,
  GitHubReviewPostInput,
  GitHubTag,
  GitHubTagCreateInput,
} from "../ports/github.ts";

const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const LIST_PAGE_SIZE = 100;
const MAX_LIST_PAGES = 1000;
const MERGE_METHODS = new Set<GitHubMergeMethod>(["merge", "squash", "rebase"]);
const PR_STATES = new Set(["open", "closed"]);
const FILTER_STATES = new Set(["open", "closed", "all"]);

function invalidRequest(path: string, message: string): GitHubError {
  return new GitHubError(message, {
    code: "GITHUB_INVALID_REQUEST",
    path,
    nextAction: "Correct the GitHub request input and retry the operation.",
    status: 422,
  });
}

function invalidResponse(path: string, message: string): GitHubError {
  return new GitHubError(message, {
    code: "GITHUB_INVALID_RESPONSE",
    path,
    nextAction: "Check the GitHub API response or gh CLI version and retry the operation.",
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw invalidResponse(path, `${path} must be a JSON object`);
  }
  return value;
}

function requireArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) {
    throw invalidResponse(path, `${path} must be a JSON array`);
  }
  return value;
}

function requireString(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw invalidResponse(`${path}.${key}`, `${path}.${key} must be a string`);
  }
  return value;
}

function optionalString(record: Record<string, unknown>, key: string, path: string): string | null {
  const value = record[key];
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw invalidResponse(`${path}.${key}`, `${path}.${key} must be a string or null`);
  }
  return value;
}

function optionalBoolean(
  record: Record<string, unknown>,
  key: string,
  path: string,
  fallback: boolean | null,
): boolean | null {
  const value = record[key];
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== "boolean") {
    throw invalidResponse(`${path}.${key}`, `${path}.${key} must be a boolean or null`);
  }
  return value;
}

function requireBoolean(record: Record<string, unknown>, key: string, path: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") {
    throw invalidResponse(`${path}.${key}`, `${path}.${key} must be a boolean`);
  }
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string, path: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidResponse(`${path}.${key}`, `${path}.${key} must be a finite number`);
  }
  return value;
}

function optionalNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
  fallback: number,
): number {
  const value = record[key];
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalidResponse(`${path}.${key}`, `${path}.${key} must be a finite number`);
  }
  return value;
}

function optionalRecord(
  record: Record<string, unknown>,
  key: string,
  path: string,
): Record<string, unknown> | null {
  const value = record[key];
  if (value === undefined || value === null) {
    return null;
  }
  if (!isRecord(value)) {
    throw invalidResponse(`${path}.${key}`, `${path}.${key} must be a JSON object or null`);
  }
  return value;
}

function requireNonEmptyInput(value: unknown, path: string, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalidRequest(path, `${label} must be a non-empty string`);
  }
  return value;
}

function requirePositiveIntegerInput(value: unknown, path: string, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw invalidRequest(path, `${label} must be a positive integer`);
  }
  return value;
}

function requireGitShaInput(value: unknown, path: string, label: string): string {
  if (typeof value !== "string" || !GIT_SHA_PATTERN.test(value)) {
    throw invalidRequest(path, `${label} must be a 40-character lowercase Git SHA`);
  }
  return value;
}

function normalizeIdentity(value: unknown): GitHubIdentity {
  const record = requireRecord(value, "github.user");
  const login = requireString(record, "login", "github.user");
  if (login.trim().length === 0) {
    throw invalidResponse("github.user.login", "github.user.login must be non-empty");
  }
  const rawId = record.id;
  const id = typeof rawId === "number" && Number.isFinite(rawId) ? rawId : null;
  const name = optionalString(record, "name", "github.user");
  return { login, id, name };
}

function normalizePermissions(value: unknown): GitHubPermissions {
  if (!isRecord(value)) {
    throw invalidResponse("github.repository.permissions", "permissions must be a JSON object");
  }
  return {
    admin: optionalBoolean(value, "admin", "github.repository.permissions", false) ?? false,
    maintain: optionalBoolean(value, "maintain", "github.repository.permissions", false) ?? false,
    push: optionalBoolean(value, "push", "github.repository.permissions", false) ?? false,
    triage: optionalBoolean(value, "triage", "github.repository.permissions", false) ?? false,
    pull: optionalBoolean(value, "pull", "github.repository.permissions", false) ?? false,
  };
}

function normalizeRepository(
  value: unknown,
  configured: { owner: string; name: string; fullName: string },
): GitHubRepository {
  const record = requireRecord(value, "github.repository");
  const fullName = requireString(record, "full_name", "github.repository");
  const ownerRecord = optionalRecord(record, "owner", "github.repository");
  const owner = ownerRecord
    ? requireString(ownerRecord, "login", "github.repository.owner")
    : configured.owner;
  const name = requireString(record, "name", "github.repository");
  if (fullName.toLowerCase() !== configured.fullName.toLowerCase()) {
    throw new GitHubError(
      `GitHub repository response ${fullName} does not match configured repository ${configured.fullName}`,
      {
        code: "GITHUB_REPOSITORY_MISMATCH",
        path: "github.repository",
        nextAction: "Check the configured repository and token access before retrying.",
        status: 422,
      },
    );
  }
  return {
    owner,
    name,
    fullName,
    defaultBranch: requireString(record, "default_branch", "github.repository"),
    private: requireBoolean(record, "private", "github.repository"),
    htmlUrl: optionalString(record, "html_url", "github.repository"),
  };
}

function normalizeBranch(value: unknown): GitHubBranch {
  const record = requireRecord(value, "github.branch");
  const commit = requireRecord(record.commit, "github.branch.commit");
  return {
    name: requireString(record, "name", "github.branch"),
    commitSha: requireString(commit, "sha", "github.branch.commit"),
    protected: optionalBoolean(record, "protected", "github.branch", false) ?? false,
  };
}

function normalizePullRequest(value: unknown): GitHubPullRequest {
  const record = requireRecord(value, "github.pullRequest");
  const base = requireRecord(record.base, "github.pullRequest.base");
  const head = requireRecord(record.head, "github.pullRequest.head");
  const stateValue = requireString(record, "state", "github.pullRequest");
  if (!PR_STATES.has(stateValue)) {
    throw invalidResponse(
      "github.pullRequest.state",
      `Unsupported pull request state ${stateValue}`,
    );
  }
  const merged = optionalBoolean(record, "merged", "github.pullRequest", false) ?? false;
  const user = optionalRecord(record, "user", "github.pullRequest");
  return {
    number: requireNumber(record, "number", "github.pullRequest"),
    title: requireString(record, "title", "github.pullRequest"),
    body: optionalString(record, "body", "github.pullRequest") ?? "",
    state: stateValue as "open" | "closed",
    draft: optionalBoolean(record, "draft", "github.pullRequest", false) ?? false,
    merged,
    mergedAt: optionalString(record, "merged_at", "github.pullRequest"),
    mergeCommitSha: merged
      ? optionalString(record, "merge_commit_sha", "github.pullRequest")
      : null,
    baseBranch: requireString(base, "ref", "github.pullRequest.base"),
    baseSha: requireString(base, "sha", "github.pullRequest.base"),
    headBranch: requireString(head, "ref", "github.pullRequest.head"),
    headSha: requireString(head, "sha", "github.pullRequest.head"),
    authorLogin: user ? optionalString(user, "login", "github.pullRequest.user") : null,
    htmlUrl: optionalString(record, "html_url", "github.pullRequest"),
    mergeable: optionalBoolean(record, "mergeable", "github.pullRequest", null),
    mergeableState: optionalString(record, "mergeable_state", "github.pullRequest") ?? "unknown",
  };
}

function normalizeReviewId(record: Record<string, unknown>, path: string): string {
  const value = record.id;
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (value === undefined || value === null) {
    return "";
  }
  throw invalidResponse(`${path}.id`, `${path}.id must be a string or number`);
}

function normalizeReview(value: unknown): GitHubReview {
  const record = requireRecord(value, "github.review");
  const user = optionalRecord(record, "user", "github.review");
  return {
    id: normalizeReviewId(record, "github.review"),
    body: optionalString(record, "body", "github.review") ?? "",
    state: requireString(record, "state", "github.review"),
    commitSha: optionalString(record, "commit_id", "github.review"),
    authorLogin: user ? optionalString(user, "login", "github.review.user") : null,
    submittedAt: optionalString(record, "submitted_at", "github.review"),
  };
}

function normalizeComment(value: unknown): GitHubComment {
  const record = requireRecord(value, "github.comment");
  const user = optionalRecord(record, "user", "github.comment");
  return {
    id: normalizeReviewId(record, "github.comment"),
    body: optionalString(record, "body", "github.comment") ?? "",
    authorLogin: user ? optionalString(user, "login", "github.comment.user") : null,
    createdAt: optionalString(record, "created_at", "github.comment"),
    updatedAt: optionalString(record, "updated_at", "github.comment"),
  };
}

function normalizeCommitStatus(value: unknown): GitHubCommitStatus {
  const record = requireRecord(value, "github.status");
  return {
    context: requireString(record, "context", "github.status"),
    state: requireString(record, "state", "github.status"),
    description: optionalString(record, "description", "github.status") ?? "",
    targetUrl: optionalString(record, "target_url", "github.status"),
    createdAt: optionalString(record, "created_at", "github.status"),
    updatedAt: optionalString(record, "updated_at", "github.status"),
  };
}

function normalizeCheckRun(value: unknown): GitHubCheckRun {
  const record = requireRecord(value, "github.checkRun");
  const output = optionalRecord(record, "output", "github.checkRun");
  const idValue = record.id;
  const id =
    typeof idValue === "string"
      ? idValue
      : typeof idValue === "number" && Number.isFinite(idValue)
        ? String(idValue)
        : "";
  if (id.length === 0) {
    throw invalidResponse("github.checkRun.id", "github.checkRun.id must be a string or number");
  }
  return {
    id,
    name: requireString(record, "name", "github.checkRun"),
    status: requireString(record, "status", "github.checkRun"),
    conclusion: optionalString(record, "conclusion", "github.checkRun"),
    headSha: requireString(record, "head_sha", "github.checkRun"),
    startedAt: optionalString(record, "started_at", "github.checkRun"),
    completedAt: optionalString(record, "completed_at", "github.checkRun"),
    detailsUrl: optionalString(record, "details_url", "github.checkRun"),
    outputTitle: output ? optionalString(output, "title", "github.checkRun.output") : null,
    outputSummary: output ? optionalString(output, "summary", "github.checkRun.output") : null,
  };
}

function normalizeTagObject(value: unknown, expectedName: string): GitHubTag {
  const record = requireRecord(value, "github.tag");
  const tagObject = requireRecord(record.object, "github.tag.object");
  const tagObjectSha = requireString(record, "sha", "github.tag");
  const message = optionalString(record, "message", "github.tag") ?? "";
  const name = requireString(record, "tag", "github.tag");
  if (name !== expectedName) {
    throw invalidResponse(
      "github.tag.tag",
      `Tag object name ${name} does not match ${expectedName}`,
    );
  }
  return {
    name,
    commitSha: requireString(tagObject, "sha", "github.tag.object"),
    annotated: true,
    message,
    tagObjectSha,
  };
}

function parseTagRef(value: unknown): { name: string; sha: string; type: string } {
  const record = requireRecord(value, "github.tagRef");
  const ref = requireString(record, "ref", "github.tagRef");
  if (!ref.startsWith("refs/tags/")) {
    throw invalidResponse("github.tagRef.ref", `Unsupported tag ref ${ref}`);
  }
  const object = requireRecord(record.object, "github.tagRef.object");
  return {
    name: ref.slice("refs/tags/".length),
    sha: requireString(object, "sha", "github.tagRef.object"),
    type: requireString(object, "type", "github.tagRef.object"),
  };
}

export interface GitHubTransport {
  request(
    method: "GET" | "POST" | "PATCH" | "PUT",
    path: string,
    body: unknown | undefined,
    operation: string,
  ): Promise<unknown>;
}

export abstract class GitHubGatewayBase implements GitHubGateway {
  protected readonly repository: { owner: string; name: string; fullName: string };
  readonly #reviewQueues = new Map<number, Promise<void>>();

  constructor(repository: string) {
    this.repository = parseGitHubRepository(repository);
  }

  protected abstract request(
    method: "GET" | "POST" | "PATCH" | "PUT",
    path: string,
    body: unknown | undefined,
    operation: string,
  ): Promise<unknown>;

  protected async prepareAuthValidation(): Promise<void> {
    // Subclasses that need a local auth-status probe can override this hook.
  }

  async validateAuth(): Promise<GitHubAuthValidation> {
    await this.prepareAuthValidation();
    const identity = normalizeIdentity(
      await this.request("GET", "/user", undefined, "validateAuth"),
    );
    const repoRecord = requireRecord(
      await this.request(
        "GET",
        `/repos/${this.repository.owner}/${this.repository.name}`,
        undefined,
        "validateAuth",
      ),
      "github.repository",
    );
    const fullName = requireString(repoRecord, "full_name", "github.repository");
    if (fullName.toLowerCase() !== this.repository.fullName.toLowerCase()) {
      throw new GitHubError(
        `GitHub repository response ${fullName} does not match configured repository ${this.repository.fullName}`,
        {
          code: "GITHUB_REPOSITORY_MISMATCH",
          path: "github.auth.repository",
          nextAction: "Check the configured repository and token access before retrying.",
          status: 422,
        },
      );
    }
    const permissions = normalizePermissions(repoRecord.permissions);
    const canWrite = permissions.admin || permissions.maintain || permissions.push;
    if (!canWrite) {
      throw new GitHubError("GitHub credentials lack write permission to the repository", {
        code: "GITHUB_PERMISSION_DENIED",
        path: "github.auth.permissions",
        nextAction: "Use a GitHub token or gh login with push access to the repository.",
        status: 403,
      });
    }
    return {
      identity,
      permissions,
      repository: this.repository.fullName,
      canWrite,
    };
  }

  async getRepo(): Promise<GitHubRepository> {
    return normalizeRepository(
      await this.request(
        "GET",
        `/repos/${this.repository.owner}/${this.repository.name}`,
        undefined,
        "getRepo",
      ),
      this.repository,
    );
  }

  async getBranch(name: string): Promise<GitHubBranch> {
    const branch = requireNonEmptyInput(name, "github.branch", "branch name");
    return normalizeBranch(
      await this.request(
        "GET",
        `/repos/${this.repository.owner}/${this.repository.name}/branches/${encodeURIComponent(branch)}`,
        undefined,
        "getBranch",
      ),
    );
  }

  async getPullRequest(number: number): Promise<GitHubPullRequest> {
    const pullNumber = requirePositiveIntegerInput(
      number,
      "github.pullRequest",
      "pull request number",
    );
    return normalizePullRequest(
      await this.request(
        "GET",
        `/repos/${this.repository.owner}/${this.repository.name}/pulls/${pullNumber}`,
        undefined,
        "getPullRequest",
      ),
    );
  }

  async createPullRequest(input: GitHubPullRequestCreateInput): Promise<GitHubPullRequest> {
    if (!isRecord(input)) {
      throw invalidRequest("github.pullRequest", "pull request input must be an object");
    }
    const title = requireNonEmptyInput(input.title, "github.pullRequest.title", "title");
    const head = requireNonEmptyInput(input.head, "github.pullRequest.head", "head branch");
    const base = requireNonEmptyInput(input.base, "github.pullRequest.base", "base branch");
    if (input.body !== undefined && typeof input.body !== "string") {
      throw invalidRequest("github.pullRequest.body", "body must be a string");
    }
    if (input.draft !== undefined && typeof input.draft !== "boolean") {
      throw invalidRequest("github.pullRequest.draft", "draft must be a boolean");
    }
    const payload: Record<string, unknown> = { title, head, base };
    if (input.body !== undefined) {
      payload.body = input.body;
    }
    if (input.draft !== undefined) {
      payload.draft = input.draft;
    }
    return normalizePullRequest(
      await this.request(
        "POST",
        `/repos/${this.repository.owner}/${this.repository.name}/pulls`,
        payload,
        "createPullRequest",
      ),
    );
  }

  async updatePullRequest(
    number: number,
    input: GitHubPullRequestUpdateInput,
  ): Promise<GitHubPullRequest> {
    const pullNumber = requirePositiveIntegerInput(
      number,
      "github.pullRequest",
      "pull request number",
    );
    if (!isRecord(input)) {
      throw invalidRequest("github.pullRequest", "pull request update input must be an object");
    }
    const payload: Record<string, unknown> = {};
    if (input.title !== undefined) {
      payload.title = requireNonEmptyInput(input.title, "github.pullRequest.title", "title");
    }
    if (input.body !== undefined) {
      if (typeof input.body !== "string") {
        throw invalidRequest("github.pullRequest.body", "body must be a string");
      }
      payload.body = input.body;
    }
    if (input.state !== undefined) {
      if (input.state !== "open" && input.state !== "closed") {
        throw invalidRequest("github.pullRequest.state", "state must be open or closed");
      }
      payload.state = input.state;
    }
    if (input.base !== undefined) {
      payload.base = requireNonEmptyInput(input.base, "github.pullRequest.base", "base branch");
    }
    if (Object.keys(payload).length === 0) {
      throw invalidRequest(
        "github.pullRequest",
        "updatePullRequest requires at least one field to update",
      );
    }
    return normalizePullRequest(
      await this.request(
        "PATCH",
        `/repos/${this.repository.owner}/${this.repository.name}/pulls/${pullNumber}`,
        payload,
        "updatePullRequest",
      ),
    );
  }

  #pagePath(path: string, params: URLSearchParams, page: number): string {
    const query = new URLSearchParams(params);
    query.set("per_page", String(LIST_PAGE_SIZE));
    query.set("page", String(page));
    return `${path}?${query.toString()}`;
  }

  async #requestAllPages(
    path: string,
    params: URLSearchParams,
    operation: string,
    fieldPath: string,
  ): Promise<unknown[]> {
    const items: unknown[] = [];
    for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
      const raw = await this.request(
        "GET",
        this.#pagePath(path, params, page),
        undefined,
        operation,
      );
      const pageItems = requireArray(raw, fieldPath);
      items.push(...pageItems);
      if (pageItems.length < LIST_PAGE_SIZE) {
        return items;
      }
    }
    throw invalidResponse(fieldPath, `${fieldPath} pagination exceeded ${MAX_LIST_PAGES} pages`);
  }

  async #requestAllPagesFromObject(
    path: string,
    params: URLSearchParams,
    operation: string,
    fieldPath: string,
    key: string,
  ): Promise<unknown[]> {
    const items: unknown[] = [];
    for (let page = 1; page <= MAX_LIST_PAGES; page += 1) {
      const raw = await this.request(
        "GET",
        this.#pagePath(path, params, page),
        undefined,
        operation,
      );
      const record = requireRecord(raw, fieldPath);
      const pageItems = requireArray(record[key], `${fieldPath}.${key}`);
      items.push(...pageItems);
      const totalCount = record.total_count;
      if (
        typeof totalCount === "number" &&
        Number.isFinite(totalCount) &&
        items.length >= totalCount
      ) {
        return items;
      }
      if (pageItems.length < LIST_PAGE_SIZE) {
        return items;
      }
    }
    throw invalidResponse(fieldPath, `${fieldPath} pagination exceeded ${MAX_LIST_PAGES} pages`);
  }

  async listPullRequests(filters: GitHubPullRequestFilters = {}): Promise<GitHubPullRequest[]> {
    if (!isRecord(filters)) {
      throw invalidRequest("github.pullRequest", "pull request filters must be an object");
    }
    const params = new URLSearchParams();
    if (filters.state !== undefined) {
      if (typeof filters.state !== "string" || !FILTER_STATES.has(filters.state)) {
        throw invalidRequest("github.pullRequest.state", "state must be open, closed, or all");
      }
      params.set("state", filters.state);
    }
    if (filters.base !== undefined) {
      params.set(
        "base",
        requireNonEmptyInput(filters.base, "github.pullRequest.base", "base branch"),
      );
    }
    if (filters.head !== undefined) {
      const head = requireNonEmptyInput(filters.head, "github.pullRequest.head", "head branch");
      params.set("head", head.includes(":") ? head : `${this.repository.owner}:${head}`);
    }
    const raw = await this.#requestAllPages(
      `/repos/${this.repository.owner}/${this.repository.name}/pulls`,
      params,
      "listPullRequests",
      "github.pullRequests",
    );
    return raw.map(normalizePullRequest);
  }

  async getPullRequestReviews(number: number): Promise<GitHubReview[]> {
    const pullNumber = requirePositiveIntegerInput(number, "github.review", "pull request number");
    const raw = await this.#requestAllPages(
      `/repos/${this.repository.owner}/${this.repository.name}/pulls/${pullNumber}/reviews`,
      new URLSearchParams(),
      "getPullRequestReviews",
      "github.reviews",
    );
    return raw.map(normalizeReview);
  }

  async getPullRequestComments(number: number): Promise<GitHubComment[]> {
    const pullNumber = requirePositiveIntegerInput(number, "github.comment", "pull request number");
    const raw = await this.#requestAllPages(
      `/repos/${this.repository.owner}/${this.repository.name}/issues/${pullNumber}/comments`,
      new URLSearchParams(),
      "getPullRequestComments",
      "github.comments",
    );
    return raw.map(normalizeComment);
  }

  async #withReviewLock<T>(number: number, operation: () => Promise<T>): Promise<T> {
    const previous = this.#reviewQueues.get(number) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.#reviewQueues.set(number, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#reviewQueues.get(number) === tail) {
        this.#reviewQueues.delete(number);
      }
    }
  }

  async #fetchAuthoritativeReviewState(number: number): Promise<AuthoritativeReviewState> {
    const [reviews, comments] = await Promise.all([
      this.getPullRequestReviews(number),
      this.getPullRequestComments(number),
    ]);
    return { reviews, comments };
  }

  async postReview(number: number, input: GitHubReviewPostInput): Promise<GitHubPostReviewResult> {
    const pullNumber = requirePositiveIntegerInput(number, "github.review", "pull request number");
    if (!isRecord(input)) {
      throw invalidRequest("github.review", "review input must be an object");
    }
    if (input.verdict !== "approved" && input.verdict !== "changes_requested") {
      throw invalidRequest(
        "github.review.verdict",
        "verdict must be approved or changes_requested",
      );
    }
    const prepared = buildReviewPost({
      prNumber: pullNumber,
      round: input.round,
      subjectTreeSha: input.subjectTreeSha,
      commitSha: input.commitSha,
      body: input.body,
    });
    const identity = {
      marker: prepared.marker,
      commitSha: input.commitSha,
      bodyDigest: prepared.bodyDigest,
    };
    return this.#withReviewLock(pullNumber, async () => {
      let authoritative = await this.#fetchAuthoritativeReviewState(pullNumber);
      let matched = findMatchingReviewPost(identity, authoritative);
      let review = matched.review;
      let comment = matched.comment;
      if (!review) {
        const createdRaw = await this.request(
          "POST",
          `/repos/${this.repository.owner}/${this.repository.name}/pulls/${pullNumber}/reviews`,
          {
            event: input.verdict === "approved" ? "APPROVE" : "REQUEST_CHANGES",
            body: prepared.body,
            commit_id: input.commitSha,
          },
          "postReview",
        );
        const created = requireRecord(createdRaw, "github.review");
        const createdId = normalizeReviewId(created, "github.review");
        if (createdId.trim().length === 0) {
          throw reconciliationConflict(
            "github.review.id",
            "GitHub review creation response is missing its review ID",
          );
        }
        authoritative = await this.#fetchAuthoritativeReviewState(pullNumber);
        matched = findMatchingReviewPost(identity, authoritative);
        if (!matched.review || matched.review.id !== createdId) {
          throw reconciliationConflict(
            "github.review.id",
            "Created GitHub review ID does not match the authoritative review record",
          );
        }
        review = matched.review;
        comment = matched.comment;
      }
      if (!comment) {
        const createdRaw = await this.request(
          "POST",
          `/repos/${this.repository.owner}/${this.repository.name}/issues/${pullNumber}/comments`,
          { body: prepared.body },
          "postReview",
        );
        const created = requireRecord(createdRaw, "github.comment");
        const createdId = normalizeReviewId(created, "github.comment");
        if (createdId.trim().length === 0) {
          throw reconciliationConflict(
            "github.comment.id",
            "GitHub comment creation response is missing its comment ID",
          );
        }
        authoritative = await this.#fetchAuthoritativeReviewState(pullNumber);
        matched = findMatchingReviewPost(identity, authoritative);
        if (!matched.comment || matched.comment.id !== createdId) {
          throw reconciliationConflict(
            "github.comment.id",
            "Created GitHub comment ID does not match the authoritative comment record",
          );
        }
        review = matched.review;
        comment = matched.comment;
      }
      if (!review || !comment) {
        throw reconciliationConflict(
          "github.review",
          "Authoritative GitHub review or comment record is missing after posting",
        );
      }
      const verified = verifyAuthoritativeReviewPost(
        {
          ...identity,
          reviewId: review.id,
          commentId: comment.id,
        },
        authoritative,
      );
      return {
        reviewId: verified.review.id,
        commentId: verified.comment.id,
        githubReviewId: verified.review.id,
        githubCommentId: verified.comment.id,
        marker: prepared.marker,
        bodyDigest: prepared.bodyDigest,
      };
    });
  }

  async getCommitStatuses(sha: string): Promise<GitHubCommitStatus[]> {
    const commitSha = requireGitShaInput(sha, "github.commitStatus", "commit SHA");
    const raw = await this.#requestAllPagesFromObject(
      `/repos/${this.repository.owner}/${this.repository.name}/commits/${commitSha}/status`,
      new URLSearchParams(),
      "getCommitStatuses",
      "github.commitStatus",
      "statuses",
    );
    return raw.map(normalizeCommitStatus);
  }

  async getCheckRuns(sha: string): Promise<GitHubCheckRun[]> {
    const commitSha = requireGitShaInput(sha, "github.checkRun", "commit SHA");
    const raw = await this.#requestAllPagesFromObject(
      `/repos/${this.repository.owner}/${this.repository.name}/commits/${commitSha}/check-runs`,
      new URLSearchParams(),
      "getCheckRuns",
      "github.checkRun",
      "check_runs",
    );
    return raw.map(normalizeCheckRun);
  }

  async getBranchRules(branch: string): Promise<GitHubBranchRules> {
    const branchName = requireNonEmptyInput(branch, "github.branchRules", "branch name");
    await this.getBranch(branchName);
    let raw: unknown;
    try {
      raw = await this.request(
        "GET",
        `/repos/${this.repository.owner}/${this.repository.name}/branches/${encodeURIComponent(branchName)}/protection`,
        undefined,
        "getBranchRules",
      );
    } catch (error) {
      if (error instanceof GitHubError && error.code === "GITHUB_NOT_FOUND") {
        return {
          branch: branchName,
          protected: false,
          requiredChecks: [],
          strict: false,
          requiredApprovingReviewCount: 0,
          enforceAdmins: false,
        };
      }
      throw error;
    }
    const record = requireRecord(raw, "github.branchRules");
    const requiredStatusChecks = optionalRecord(
      record,
      "required_status_checks",
      "github.branchRules",
    );
    const requiredChecks: string[] = [];
    if (requiredStatusChecks) {
      const contexts = requiredStatusChecks.contexts;
      if (contexts !== undefined && contexts !== null) {
        if (!Array.isArray(contexts)) {
          throw invalidResponse(
            "github.branchRules.required_status_checks.contexts",
            "required status check contexts must be an array of strings",
          );
        }
        for (const context of contexts) {
          if (typeof context !== "string") {
            throw invalidResponse(
              "github.branchRules.required_status_checks.contexts",
              "required status check contexts must be strings",
            );
          }
          if (!requiredChecks.includes(context)) {
            requiredChecks.push(context);
          }
        }
      }
      const checks = requiredStatusChecks.checks;
      if (checks !== undefined && checks !== null) {
        if (!Array.isArray(checks)) {
          throw invalidResponse(
            "github.branchRules.required_status_checks.checks",
            "required status check checks must be an array",
          );
        }
        for (const check of checks) {
          const checkRecord = requireRecord(
            check,
            "github.branchRules.required_status_checks.checks",
          );
          const context = requireString(
            checkRecord,
            "context",
            "github.branchRules.required_status_checks.checks",
          );
          if (!requiredChecks.includes(context)) {
            requiredChecks.push(context);
          }
        }
      }
    }
    const strict =
      requiredStatusChecks === null
        ? false
        : (optionalBoolean(
            requiredStatusChecks,
            "strict",
            "github.branchRules.required_status_checks",
            false,
          ) ?? false);
    const reviewRules = optionalRecord(
      record,
      "required_pull_request_reviews",
      "github.branchRules",
    );
    const requiredApprovingReviewCount = reviewRules
      ? optionalNumber(
          reviewRules,
          "required_approving_review_count",
          "github.branchRules.required_pull_request_reviews",
          0,
        )
      : 0;
    const enforceAdminsRecord = optionalRecord(record, "enforce_admins", "github.branchRules");
    const enforceAdmins = enforceAdminsRecord
      ? (optionalBoolean(
          enforceAdminsRecord,
          "enabled",
          "github.branchRules.enforce_admins",
          false,
        ) ?? false)
      : false;
    return {
      branch: branchName,
      protected: true,
      requiredChecks,
      strict,
      requiredApprovingReviewCount,
      enforceAdmins,
    };
  }

  async getRequiredChecks(branch: string): Promise<GitHubRequiredChecks> {
    const rules = await this.getBranchRules(branch);
    return { branch: rules.branch, checks: rules.requiredChecks, strict: rules.strict };
  }

  async getMergeability(number: number): Promise<GitHubMergeability> {
    const pull = await this.getPullRequest(number);
    return {
      number: pull.number,
      mergeable: pull.mergeable,
      mergeableState: pull.mergeableState,
      draft: pull.draft,
      merged: pull.merged,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
      mergeCommitSha: pull.mergeCommitSha,
    };
  }

  async getMergeState(number: number): Promise<GitHubMergeState> {
    const pull = await this.getPullRequest(number);
    return {
      number: pull.number,
      state: pull.state,
      merged: pull.merged,
      mergedAt: pull.merged ? pull.mergedAt : null,
      mergeCommitSha: pull.merged ? pull.mergeCommitSha : null,
      mergeable: pull.mergeable,
      mergeableState: pull.mergeableState,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
    };
  }

  async mergePullRequest(number: number, method: GitHubMergeMethod): Promise<GitHubMergeResult> {
    const pullNumber = requirePositiveIntegerInput(number, "github.merge", "pull request number");
    if (!MERGE_METHODS.has(method)) {
      throw invalidRequest("github.merge.method", "merge method must be merge, squash, or rebase");
    }
    const current = await this.getPullRequest(pullNumber);
    if (current.merged) {
      return {
        number: pullNumber,
        merged: true,
        mergeCommitSha: current.mergeCommitSha,
        message: null,
      };
    }
    if (current.state !== "open") {
      throw new GitHubError("Pull request is not open and cannot be merged", {
        code: "GITHUB_MERGE_BLOCKED",
        path: "github.merge",
        nextAction: "Reopen the pull request or resolve why it was closed before merging.",
        status: 405,
      });
    }
    let raw: unknown;
    try {
      raw = await this.request(
        "PUT",
        `/repos/${this.repository.owner}/${this.repository.name}/pulls/${pullNumber}/merge`,
        { merge_method: method },
        "mergePullRequest",
      );
    } catch (error) {
      if (error instanceof GitHubError && error.status === 405) {
        const reconciled = await this.getPullRequest(pullNumber);
        if (reconciled.merged) {
          return {
            number: pullNumber,
            merged: true,
            mergeCommitSha: reconciled.mergeCommitSha,
            message: null,
          };
        }
      }
      throw error;
    }
    const record = requireRecord(raw, "github.merge");
    const merged = optionalBoolean(record, "merged", "github.merge", false) ?? false;
    if (!merged) {
      throw new GitHubError("GitHub did not confirm the pull request merge", {
        code: "GITHUB_MERGE_BLOCKED",
        path: "github.merge",
        nextAction: "Check branch protection, required checks, and mergeability, then retry.",
        status: 405,
      });
    }
    return {
      number: pullNumber,
      merged: true,
      mergeCommitSha: optionalString(record, "sha", "github.merge"),
      message: optionalString(record, "message", "github.merge"),
    };
  }

  async #readTagObject(sha: string, expectedName: string): Promise<GitHubTag> {
    const raw = await this.request(
      "GET",
      `/repos/${this.repository.owner}/${this.repository.name}/git/tags/${sha}`,
      undefined,
      "readTag",
    );
    return normalizeTagObject(raw, expectedName);
  }

  async #tagFromRef(ref: { name: string; sha: string; type: string }): Promise<GitHubTag> {
    if (ref.type === "tag") {
      return this.#readTagObject(ref.sha, ref.name);
    }
    if (ref.type === "commit") {
      return {
        name: ref.name,
        commitSha: ref.sha,
        annotated: false,
        message: null,
        tagObjectSha: null,
      };
    }
    throw invalidResponse("github.tagRef.object.type", `Unsupported tag object type ${ref.type}`);
  }

  async readTag(name: string): Promise<GitHubTag | null> {
    const tagName = requireNonEmptyInput(name, "github.tag", "tag name");
    let raw: unknown;
    try {
      raw = await this.request(
        "GET",
        `/repos/${this.repository.owner}/${this.repository.name}/git/ref/tags/${encodeURIComponent(tagName)}`,
        undefined,
        "readTag",
      );
    } catch (error) {
      if (error instanceof GitHubError && error.code === "GITHUB_NOT_FOUND") {
        return null;
      }
      throw error;
    }
    return this.#tagFromRef(parseTagRef(raw));
  }

  async listTags(): Promise<GitHubTag[]> {
    const raw = await this.request(
      "GET",
      `/repos/${this.repository.owner}/${this.repository.name}/git/matching-refs/tags`,
      undefined,
      "listTags",
    );
    const refs = requireArray(raw, "github.tags").map(parseTagRef);
    const tags = await Promise.all(refs.map((ref) => this.#tagFromRef(ref)));
    return tags.sort((left, right) => left.name.localeCompare(right.name));
  }

  async #reconcileTagConflict(
    input: GitHubTagCreateInput,
    error: unknown,
  ): Promise<GitHubTag | null> {
    if (
      !(error instanceof GitHubError) ||
      !(error.status === 422 || error.status === 409 || error.code === "GITHUB_CONFLICT")
    ) {
      return null;
    }
    const existing = await this.readTag(input.name);
    if (!existing) {
      return null;
    }
    if (existing.commitSha === input.commitSha) {
      return existing;
    }
    throw new GitHubError(`Tag ${input.name} already exists on a different commit`, {
      code: "GITHUB_TAG_CONFLICT",
      path: "github.tag",
      nextAction: "Use a new version tag or resolve the conflicting tag before retrying.",
      status: 409,
    });
  }

  async createTag(input: GitHubTagCreateInput): Promise<GitHubTag> {
    if (!isRecord(input)) {
      throw invalidRequest("github.tag", "tag input must be an object");
    }
    const name = requireNonEmptyInput(input.name, "github.tag.name", "tag name");
    const commitSha = requireGitShaInput(input.commitSha, "github.tag.commitSha", "commit SHA");
    if (input.message !== undefined && typeof input.message !== "string") {
      throw invalidRequest("github.tag.message", "tag message must be a string");
    }
    if (input.annotated !== undefined && typeof input.annotated !== "boolean") {
      throw invalidRequest("github.tag.annotated", "annotated must be a boolean");
    }
    if (input.tagger !== undefined) {
      if (!isRecord(input.tagger)) {
        throw invalidRequest("github.tag.tagger", "tagger must be an object");
      }
      requireNonEmptyInput(input.tagger.name, "github.tag.tagger.name", "tagger name");
      requireNonEmptyInput(input.tagger.email, "github.tag.tagger.email", "tagger email");
      if (input.tagger.date !== undefined && typeof input.tagger.date !== "string") {
        throw invalidRequest("github.tag.tagger.date", "tagger date must be a string");
      }
    }
    const annotated = input.annotated ?? input.message !== undefined;
    if (annotated && (input.message === undefined || input.message.trim().length === 0)) {
      throw invalidRequest("github.tag.message", "annotated tags require a non-empty message");
    }
    const existing = await this.readTag(name);
    if (existing) {
      if (existing.commitSha === commitSha) {
        return existing;
      }
      throw new GitHubError(`Tag ${name} already exists on a different commit`, {
        code: "GITHUB_TAG_CONFLICT",
        path: "github.tag",
        nextAction: "Use a new version tag or resolve the conflicting tag before retrying.",
        status: 409,
      });
    }
    if (annotated) {
      const tagPayload: Record<string, unknown> = {
        tag: name,
        message: input.message,
        object: commitSha,
        type: "commit",
      };
      if (input.tagger !== undefined) {
        tagPayload.tagger = input.tagger;
      }
      const tagObject = normalizeTagObject(
        await this.request(
          "POST",
          `/repos/${this.repository.owner}/${this.repository.name}/git/tags`,
          tagPayload,
          "createTag",
        ),
        name,
      );
      const tagObjectSha = tagObject.tagObjectSha;
      try {
        await this.request(
          "POST",
          `/repos/${this.repository.owner}/${this.repository.name}/git/refs`,
          { ref: `refs/tags/${name}`, sha: tagObjectSha },
          "createTag",
        );
      } catch (error) {
        const reconciled = await this.#reconcileTagConflict({ ...input, name, commitSha }, error);
        if (reconciled) {
          return reconciled;
        }
        throw error;
      }
      return {
        name,
        commitSha,
        annotated: true,
        message: input.message ?? "",
        tagObjectSha,
      };
    }
    try {
      await this.request(
        "POST",
        `/repos/${this.repository.owner}/${this.repository.name}/git/refs`,
        { ref: `refs/tags/${name}`, sha: commitSha },
        "createTag",
      );
    } catch (error) {
      const reconciled = await this.#reconcileTagConflict({ ...input, name, commitSha }, error);
      if (reconciled) {
        return reconciled;
      }
      throw error;
    }
    return {
      name,
      commitSha,
      annotated: false,
      message: null,
      tagObjectSha: null,
    };
  }
}
