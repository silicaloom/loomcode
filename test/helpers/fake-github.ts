import { createHash } from "node:crypto";

import type {
  GitHubAuthValidation,
  GitHubBranch,
  GitHubBranchRules,
  GitHubCheckRun,
  GitHubComment,
  GitHubCommitStatus,
  GitHubErrorLike,
  GitHubGatewayLike,
  GitHubMergeResult,
  GitHubMergeState,
  GitHubMergeability,
  GitHubPermissions,
  GitHubPostReviewResult,
  GitHubPullRequest,
  GitHubRepository,
  GitHubRequiredChecks,
  GitHubReview,
  GitHubTag,
} from "./github.ts";

interface FakeErrorOptions {
  code?: string;
  status?: number;
  path?: string;
  nextAction?: string;
}

class FakeGitHubError extends Error implements GitHubErrorLike {
  readonly code: string;
  readonly status?: number;
  readonly path: string;
  readonly nextAction: string;

  constructor(message: string, options: FakeErrorOptions = {}) {
    super(message);
    this.name = "GitHubError";
    this.code = options.code ?? "GITHUB_ERROR";
    this.path = options.path ?? "github.fake";
    this.nextAction =
      options.nextAction ?? "Inspect the fake GitHub failure and adjust the test scenario.";
    if (options.status !== undefined) {
      this.status = options.status;
    }
  }
}

function fakeError(message: string, options: FakeErrorOptions = {}): FakeGitHubError {
  return new FakeGitHubError(message, options);
}

function localSha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const MARKER_INJECTION = /<!--\s*loomcode:review(?:-commit)?:/i;

interface FakeFailure {
  method: string;
  error: Error;
  stage: "before" | "afterEffect" | "afterReview" | "afterComment";
  remaining: number;
}

interface FakeRace {
  method: string;
  handler: () => void | Promise<void>;
}

export interface FakeGitHubGatewayOptions {
  repository?: string;
  login?: string;
  permissions?: Partial<GitHubPermissions>;
  authFailure?: { code?: string; message?: string; status?: number };
  branches?: Record<string, { commitSha: string; protected?: boolean }>;
  statuses?: Record<string, GitHubCommitStatus[]>;
  checkRuns?: Record<string, GitHubCheckRun[]>;
  requiredChecks?: Record<string, GitHubRequiredChecks>;
  branchRules?: Record<string, GitHubBranchRules>;
  pullRequests?: GitHubPullRequest[];
  reviews?: Record<number, GitHubReview[]>;
  comments?: Record<number, GitHubComment[]>;
  tags?: GitHubTag[];
  mergeCommitSha?: string;
}

export class FakeGitHubGateway implements GitHubGatewayLike {
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  readonly repository: string;
  readonly #owner: string;
  readonly #login: string;
  readonly #permissions: GitHubPermissions;
  readonly #authFailure?: { code?: string; message?: string; status?: number };
  readonly #branches = new Map<string, GitHubBranch>();
  readonly #requiredChecks = new Map<string, GitHubRequiredChecks>();
  readonly #branchRules = new Map<string, GitHubBranchRules>();
  readonly #pullRequests = new Map<number, GitHubPullRequest>();
  readonly #reviews = new Map<number, GitHubReview[]>();
  readonly #comments = new Map<number, GitHubComment[]>();
  readonly #statuses = new Map<string, GitHubCommitStatus[]>();
  readonly #checkRuns = new Map<string, GitHubCheckRun[]>();
  readonly #tags = new Map<string, GitHubTag>();
  readonly #failures: FakeFailure[] = [];
  readonly #races: FakeRace[] = [];
  readonly #reviewQueues = new Map<number, Promise<void>>();
  readonly #mergeCommitSha: string;
  #nextPullNumber = 1;
  #nextReviewId = 1001;
  #nextCommentId = 6001;

  constructor(options: FakeGitHubGatewayOptions = {}) {
    this.repository = options.repository ?? "silicaloom/loomcode";
    const [owner] = this.repository.split("/");
    this.#owner = owner;
    this.#login = options.login ?? "codingpotato";
    this.#permissions = {
      admin: options.permissions?.admin ?? false,
      maintain: options.permissions?.maintain ?? false,
      push: options.permissions?.push ?? true,
      triage: options.permissions?.triage ?? true,
      pull: options.permissions?.pull ?? true,
    };
    this.#authFailure = options.authFailure;
    this.#mergeCommitSha = options.mergeCommitSha ?? "9".repeat(40);
    for (const [name, branch] of Object.entries(
      options.branches ?? {
        main: { commitSha: "a".repeat(40) },
        "release/v0.1.0": { commitSha: "b".repeat(40) },
      },
    )) {
      this.#branches.set(name, {
        name,
        commitSha: branch.commitSha,
        protected: branch.protected ?? false,
      });
    }
    for (const [name, rules] of Object.entries(options.branchRules ?? {})) {
      this.#branchRules.set(name, structuredClone(rules));
      if (rules.protected && !this.#branches.has(name)) {
        this.#branches.set(name, {
          name,
          commitSha: localSha256(`branch:${name}`).slice(0, 40),
          protected: true,
        });
      }
    }
    for (const [name, checks] of Object.entries(options.requiredChecks ?? {})) {
      this.#requiredChecks.set(name, structuredClone(checks));
    }
    for (const pull of options.pullRequests ?? []) {
      this.#pullRequests.set(pull.number, structuredClone(pull));
      this.#nextPullNumber = Math.max(this.#nextPullNumber, pull.number + 1);
    }
    for (const [number, reviews] of Object.entries(options.reviews ?? {})) {
      this.#reviews.set(Number(number), structuredClone(reviews));
      for (const review of reviews) {
        const numeric = Number(review.id);
        if (Number.isInteger(numeric) && numeric >= this.#nextReviewId) {
          this.#nextReviewId = numeric + 1;
        }
      }
    }
    for (const [number, comments] of Object.entries(options.comments ?? {})) {
      this.#comments.set(Number(number), structuredClone(comments));
      for (const comment of comments) {
        const numeric = Number(comment.id);
        if (Number.isInteger(numeric) && numeric >= this.#nextCommentId) {
          this.#nextCommentId = numeric + 1;
        }
      }
    }
    for (const [sha, statuses] of Object.entries(options.statuses ?? {})) {
      this.#statuses.set(sha, structuredClone(statuses));
    }
    for (const [sha, runs] of Object.entries(options.checkRuns ?? {})) {
      this.#checkRuns.set(sha, structuredClone(runs));
    }
    for (const tag of options.tags ?? []) {
      this.#tags.set(tag.name, structuredClone(tag));
    }
  }

  injectFailure(
    method: string,
    error: Error | string,
    options: {
      times?: number;
      stage?: FakeFailure["stage"];
    } = {},
  ): void {
    const failure = typeof error === "string" ? fakeError(error) : error;
    this.#failures.push({
      method,
      error: failure,
      stage: options.stage ?? "before",
      remaining: options.times ?? 1,
    });
  }

  injectRace(method: string, handler: () => void | Promise<void>): void {
    this.#races.push({ method, handler });
  }

  addReview(
    number: number,
    review: Pick<GitHubReview, "id" | "body"> & Partial<GitHubReview>,
  ): void {
    const list = this.#reviews.get(number) ?? [];
    list.push({
      state: "COMMENTED",
      commitSha: null,
      authorLogin: null,
      submittedAt: null,
      ...structuredClone(review),
    });
    this.#reviews.set(number, list);
  }

  addComment(
    number: number,
    comment: Pick<GitHubComment, "id" | "body"> & Partial<GitHubComment>,
  ): void {
    const list = this.#comments.get(number) ?? [];
    list.push({
      authorLogin: null,
      createdAt: null,
      updatedAt: null,
      ...structuredClone(comment),
    });
    this.#comments.set(number, list);
  }

  async #start(method: string, args: unknown[]): Promise<void> {
    this.calls.push({ method, args });
    const raceIndex = this.#races.findIndex((entry) => entry.method === method);
    if (raceIndex >= 0) {
      const [race] = this.#races.splice(raceIndex, 1);
      await race.handler();
    }
    this.#maybeFail(method, "before");
  }

  #finish(method: string): void {
    this.#maybeFail(method, "afterEffect");
  }

  #maybeFail(method: string, stage: FakeFailure["stage"]): void {
    const failureIndex = this.#failures.findIndex(
      (entry) => entry.method === method && entry.stage === stage && entry.remaining > 0,
    );
    if (failureIndex < 0) {
      return;
    }
    const failure = this.#failures[failureIndex];
    failure.remaining -= 1;
    if (failure.remaining <= 0) {
      this.#failures.splice(failureIndex, 1);
    }
    throw failure.error;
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

  #pullRequest(number: number): GitHubPullRequest {
    const pull = this.#pullRequests.get(number);
    if (!pull) {
      throw fakeError(`Pull request ${number} not found`, {
        code: "GITHUB_NOT_FOUND",
        status: 404,
        path: "github.pullRequest",
      });
    }
    return pull;
  }

  #prepareReviewPost(
    number: number,
    input: {
      round: number;
      subjectTreeSha: string;
      commitSha: string;
      verdict: "approved" | "changes_requested";
      body: string;
    },
  ): { marker: string; body: string; bodyDigest: string } {
    if (!Number.isInteger(number) || number < 1) {
      throw fakeError("number must be positive", {
        code: "GITHUB_INVALID_REQUEST",
        path: "github.review.number",
      });
    }
    if (!Number.isInteger(input.round) || input.round < 1) {
      throw fakeError("round must be positive", {
        code: "GITHUB_INVALID_REQUEST",
        path: "github.review.round",
      });
    }
    if (!/^[0-9a-f]{40}$/.test(input.subjectTreeSha)) {
      throw fakeError("subjectTreeSha must be a 40-character lowercase Git SHA", {
        code: "GITHUB_INVALID_REQUEST",
        path: "github.review.subjectTreeSha",
      });
    }
    if (!/^[0-9a-f]{40}$/.test(input.commitSha)) {
      throw fakeError("commitSha must be a 40-character lowercase Git SHA", {
        code: "GITHUB_INVALID_REQUEST",
        path: "github.review.commitSha",
      });
    }
    if (typeof input.body !== "string") {
      throw fakeError("body must be a string", {
        code: "GITHUB_INVALID_REQUEST",
        path: "github.review.body",
      });
    }
    if (MARKER_INJECTION.test(input.body)) {
      throw fakeError("review body must not contain loomcode markers", {
        code: "GITHUB_INVALID_REQUEST",
        path: "github.review.body",
      });
    }
    const marker = `<!-- loomcode:review:${number}:${input.round}:${input.subjectTreeSha} -->`;
    const commitMarker = `<!-- loomcode:review-commit:${input.commitSha} -->`;
    const trimmed = input.body.trimEnd();
    const body =
      trimmed.length > 0
        ? `${trimmed}\n\n${marker}\n${commitMarker}`
        : `${marker}\n${commitMarker}`;
    return { marker, body, bodyDigest: localSha256(body) };
  }

  #reviewMatches(
    review: GitHubReview,
    marker: string,
    bodyDigest: string,
    commitSha: string,
  ): void {
    if (!review.id || review.id.trim().length === 0) {
      throw fakeError("Review record is missing an id", {
        code: "GITHUB_RECONCILIATION_CONFLICT",
        status: 409,
        path: "github.review.id",
      });
    }
    if (review.commitSha !== commitSha) {
      throw fakeError("Review commit SHA does not match authoritative record", {
        code: "GITHUB_RECONCILIATION_CONFLICT",
        status: 409,
        path: "github.review.commitSha",
      });
    }
    if (localSha256(review.body) !== bodyDigest || !review.body.split(/\r?\n/).includes(marker)) {
      throw fakeError("Review body digest or marker does not match authoritative record", {
        code: "GITHUB_RECONCILIATION_CONFLICT",
        status: 409,
        path: "github.review.bodyDigest",
      });
    }
  }

  #commentMatches(
    comment: GitHubComment,
    marker: string,
    bodyDigest: string,
    commitSha: string,
  ): void {
    if (!comment.id || comment.id.trim().length === 0) {
      throw fakeError("Comment record is missing an id", {
        code: "GITHUB_RECONCILIATION_CONFLICT",
        status: 409,
        path: "github.comment.id",
      });
    }
    const lines = comment.body.split(/\r?\n/);
    if (
      localSha256(comment.body) !== bodyDigest ||
      !lines.includes(marker) ||
      !lines.includes(`<!-- loomcode:review-commit:${commitSha} -->`)
    ) {
      throw fakeError("Comment body digest or marker does not match authoritative record", {
        code: "GITHUB_RECONCILIATION_CONFLICT",
        status: 409,
        path: "github.comment.bodyDigest",
      });
    }
  }

  async validateAuth(): Promise<GitHubAuthValidation> {
    await this.#start("validateAuth", []);
    if (this.#authFailure) {
      throw fakeError(this.#authFailure.message ?? "Authentication failed", {
        code: this.#authFailure.code ?? "GITHUB_AUTH_INVALID",
        status: this.#authFailure.status ?? 401,
        path: "github.auth",
      });
    }
    if (!(this.#permissions.admin || this.#permissions.maintain || this.#permissions.push)) {
      throw fakeError("GitHub credentials lack write permission", {
        code: "GITHUB_PERMISSION_DENIED",
        status: 403,
        path: "github.auth.permissions",
      });
    }
    this.#finish("validateAuth");
    return {
      identity: { login: this.#login, id: 1, name: this.#login },
      permissions: { ...this.#permissions },
      repository: this.repository,
      canWrite: true,
    };
  }

  async getRepo(): Promise<GitHubRepository> {
    await this.#start("getRepo", []);
    this.#finish("getRepo");
    return {
      owner: this.#owner,
      name: this.repository.slice(this.#owner.length + 1),
      fullName: this.repository,
      defaultBranch: "main",
      private: false,
      htmlUrl: `https://github.com/${this.repository}`,
    };
  }

  async getBranch(name: string): Promise<GitHubBranch> {
    await this.#start("getBranch", [name]);
    const branch = this.#branches.get(name);
    if (!branch) {
      throw fakeError(`Branch ${name} not found`, {
        code: "GITHUB_NOT_FOUND",
        status: 404,
        path: "github.branch",
      });
    }
    this.#finish("getBranch");
    return { ...branch };
  }

  async getPullRequest(number: number): Promise<GitHubPullRequest> {
    await this.#start("getPullRequest", [number]);
    this.#finish("getPullRequest");
    return structuredClone(this.#pullRequest(number));
  }

  async createPullRequest(input: {
    title: string;
    body?: string;
    head: string;
    base: string;
    draft?: boolean;
  }): Promise<GitHubPullRequest> {
    await this.#start("createPullRequest", [input]);
    const number = this.#nextPullNumber;
    this.#nextPullNumber += 1;
    const branchHead =
      this.#branches.get(input.head)?.commitSha ?? localSha256(`head:${input.head}`).slice(0, 40);
    const branchBase = this.#branches.get(input.base)?.commitSha ?? "1".repeat(40);
    const pull: GitHubPullRequest = {
      number,
      title: input.title,
      body: input.body ?? "",
      state: "open",
      draft: input.draft ?? false,
      merged: false,
      mergedAt: null,
      mergeCommitSha: null,
      baseBranch: input.base,
      baseSha: branchBase,
      headBranch: input.head,
      headSha: branchHead,
      authorLogin: this.#login,
      htmlUrl: `https://github.com/${this.repository}/pull/${number}`,
      mergeable: true,
      mergeableState: "clean",
    };
    this.#pullRequests.set(number, pull);
    this.#finish("createPullRequest");
    return structuredClone(pull);
  }

  async updatePullRequest(
    number: number,
    input: { title?: string; body?: string; state?: "open" | "closed"; base?: string },
  ): Promise<GitHubPullRequest> {
    await this.#start("updatePullRequest", [number, input]);
    const pull = this.#pullRequest(number);
    if (input.title !== undefined) {
      pull.title = input.title;
    }
    if (input.body !== undefined) {
      pull.body = input.body;
    }
    if (input.state !== undefined) {
      pull.state = input.state;
    }
    if (input.base !== undefined) {
      pull.baseBranch = input.base;
      pull.baseSha = this.#branches.get(input.base)?.commitSha ?? "1".repeat(40);
    }
    this.#finish("updatePullRequest");
    return structuredClone(pull);
  }

  async listPullRequests(filters?: {
    state?: "open" | "closed" | "all";
    base?: string;
    head?: string;
  }): Promise<GitHubPullRequest[]> {
    await this.#start("listPullRequests", [filters]);
    const state = filters?.state ?? "open";
    const results = [...this.#pullRequests.values()]
      .filter((pull) => state === "all" || pull.state === state)
      .filter((pull) => filters?.base === undefined || pull.baseBranch === filters.base)
      .filter((pull) => {
        if (filters?.head === undefined) {
          return true;
        }
        return (
          pull.headBranch === filters.head || `${this.#owner}:${pull.headBranch}` === filters.head
        );
      })
      .map((pull) => structuredClone(pull));
    this.#finish("listPullRequests");
    return results;
  }

  async getPullRequestReviews(number: number): Promise<GitHubReview[]> {
    await this.#start("getPullRequestReviews", [number]);
    this.#finish("getPullRequestReviews");
    return structuredClone(this.#reviews.get(number) ?? []);
  }

  async getPullRequestComments(number: number): Promise<GitHubComment[]> {
    await this.#start("getPullRequestComments", [number]);
    this.#finish("getPullRequestComments");
    return structuredClone(this.#comments.get(number) ?? []);
  }

  async postReview(
    number: number,
    input: {
      round: number;
      subjectTreeSha: string;
      commitSha: string;
      verdict: "approved" | "changes_requested";
      body: string;
    },
  ): Promise<GitHubPostReviewResult> {
    await this.#start("postReview", [number, input]);
    return this.#withReviewLock(number, async () => {
      this.#pullRequest(number);
      const prepared = this.#prepareReviewPost(number, input);
      const reviews = this.#reviews.get(number) ?? [];
      const comments = this.#comments.get(number) ?? [];
      const matchingReviews = reviews.filter((review) =>
        review.body.split(/\r?\n/).includes(prepared.marker),
      );
      if (matchingReviews.length > 1) {
        throw fakeError("Multiple reviews match the deterministic marker", {
          code: "GITHUB_RECONCILIATION_CONFLICT",
          status: 409,
          path: "github.review.marker",
        });
      }
      const existingReview = matchingReviews[0] ?? null;
      if (existingReview) {
        this.#reviewMatches(existingReview, prepared.marker, prepared.bodyDigest, input.commitSha);
      }
      const matchingComments = comments.filter((comment) =>
        comment.body.split(/\r?\n/).includes(prepared.marker),
      );
      if (matchingComments.length > 1) {
        throw fakeError("Multiple comments match the deterministic marker", {
          code: "GITHUB_RECONCILIATION_CONFLICT",
          status: 409,
          path: "github.comment.marker",
        });
      }
      const existingComment = matchingComments[0] ?? null;
      if (existingComment) {
        this.#commentMatches(
          existingComment,
          prepared.marker,
          prepared.bodyDigest,
          input.commitSha,
        );
      }
      let review = existingReview;
      if (!review) {
        review = {
          id: String(this.#nextReviewId),
          body: prepared.body,
          state: input.verdict === "approved" ? "APPROVED" : "CHANGES_REQUESTED",
          commitSha: input.commitSha,
          authorLogin: this.#login,
          submittedAt: "2026-12-19T12:00:00.000Z",
        };
        this.#nextReviewId += 1;
        reviews.push(review);
        this.#reviews.set(number, reviews);
      }
      this.#maybeFail("postReview", "afterReview");
      let comment = existingComment;
      if (!comment) {
        comment = {
          id: String(this.#nextCommentId),
          body: prepared.body,
          authorLogin: this.#login,
          createdAt: "2026-12-19T12:00:00.000Z",
          updatedAt: "2026-12-19T12:00:00.000Z",
        };
        this.#nextCommentId += 1;
        comments.push(comment);
        this.#comments.set(number, comments);
      }
      this.#maybeFail("postReview", "afterComment");
      this.#finish("postReview");
      return {
        reviewId: review.id,
        commentId: comment.id,
        githubReviewId: review.id,
        githubCommentId: comment.id,
        marker: prepared.marker,
        bodyDigest: prepared.bodyDigest,
      };
    });
  }

  async getCommitStatuses(sha: string): Promise<GitHubCommitStatus[]> {
    await this.#start("getCommitStatuses", [sha]);
    this.#finish("getCommitStatuses");
    return structuredClone(this.#statuses.get(sha) ?? []);
  }

  async getCheckRuns(sha: string): Promise<GitHubCheckRun[]> {
    await this.#start("getCheckRuns", [sha]);
    this.#finish("getCheckRuns");
    return structuredClone(this.#checkRuns.get(sha) ?? []);
  }

  async getRequiredChecks(branch: string): Promise<GitHubRequiredChecks> {
    await this.#start("getRequiredChecks", [branch]);
    const rules = this.#branchRules.get(branch);
    const configured = this.#requiredChecks.get(branch);
    const result: GitHubRequiredChecks =
      configured ??
      (rules
        ? { branch, checks: [...rules.requiredChecks], strict: rules.strict }
        : { branch, checks: [], strict: false });
    this.#finish("getRequiredChecks");
    return structuredClone(result);
  }

  async getBranchRules(branch: string): Promise<GitHubBranchRules> {
    await this.#start("getBranchRules", [branch]);
    const rules = this.#branchRules.get(branch);
    const result: GitHubBranchRules = rules
      ? structuredClone(rules)
      : {
          branch,
          protected: false,
          requiredChecks: [],
          strict: false,
          requiredApprovingReviewCount: 0,
          enforceAdmins: false,
        };
    this.#finish("getBranchRules");
    return result;
  }

  async getMergeability(number: number): Promise<GitHubMergeability> {
    await this.#start("getMergeability", [number]);
    const pull = this.#pullRequest(number);
    this.#finish("getMergeability");
    return {
      number,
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
    await this.#start("getMergeState", [number]);
    const pull = this.#pullRequest(number);
    this.#finish("getMergeState");
    return {
      number,
      state: pull.state,
      merged: pull.merged,
      mergedAt: pull.mergedAt,
      mergeCommitSha: pull.merged ? pull.mergeCommitSha : null,
      mergeable: pull.mergeable,
      mergeableState: pull.mergeableState,
      baseSha: pull.baseSha,
      headSha: pull.headSha,
    };
  }

  async mergePullRequest(
    number: number,
    method: "merge" | "squash" | "rebase",
  ): Promise<GitHubMergeResult> {
    await this.#start("mergePullRequest", [number, method]);
    if (method !== "merge" && method !== "squash" && method !== "rebase") {
      throw fakeError("merge method must be merge, squash, or rebase", {
        code: "GITHUB_INVALID_REQUEST",
        status: 422,
        path: "github.merge.method",
      });
    }
    const pull = this.#pullRequest(number);
    if (pull.merged) {
      this.#finish("mergePullRequest");
      return {
        number,
        merged: true,
        mergeCommitSha: pull.mergeCommitSha,
        message: null,
      };
    }
    if (pull.state !== "open") {
      throw fakeError("Pull request is not mergeable", {
        code: "GITHUB_MERGE_BLOCKED",
        status: 405,
        path: "github.merge",
      });
    }
    pull.merged = true;
    pull.state = "closed";
    pull.mergedAt = "2026-12-19T12:00:00.000Z";
    pull.mergeCommitSha = this.#mergeCommitSha;
    this.#finish("mergePullRequest");
    return {
      number,
      merged: true,
      mergeCommitSha: pull.mergeCommitSha,
      message: "Pull Request successfully merged",
    };
  }

  async createTag(input: {
    name: string;
    commitSha: string;
    message?: string;
    annotated?: boolean;
    tagger?: { name: string; email: string; date?: string };
  }): Promise<GitHubTag> {
    await this.#start("createTag", [input]);
    const annotated = input.annotated ?? input.message !== undefined;
    const existing = this.#tags.get(input.name);
    if (existing) {
      if (existing.commitSha === input.commitSha) {
        this.#finish("createTag");
        return structuredClone(existing);
      }
      throw fakeError(`Tag ${input.name} already exists on a different commit`, {
        code: "GITHUB_TAG_CONFLICT",
        status: 409,
        path: "github.tag",
      });
    }
    if (annotated && (input.message === undefined || input.message.trim().length === 0)) {
      throw fakeError("Annotated tags require a non-empty message", {
        code: "GITHUB_INVALID_REQUEST",
        path: "github.tag.message",
      });
    }
    const tagObjectSha = annotated
      ? localSha256(`${input.name}:${input.commitSha}:${input.message}`).slice(0, 40)
      : null;
    const tag: GitHubTag = {
      name: input.name,
      commitSha: input.commitSha,
      annotated,
      message: annotated ? (input.message ?? "") : null,
      tagObjectSha,
    };
    this.#tags.set(input.name, tag);
    this.#finish("createTag");
    return structuredClone(tag);
  }

  async readTag(name: string): Promise<GitHubTag | null> {
    await this.#start("readTag", [name]);
    const tag = this.#tags.get(name);
    this.#finish("readTag");
    return tag ? structuredClone(tag) : null;
  }

  async listTags(): Promise<GitHubTag[]> {
    await this.#start("listTags", []);
    this.#finish("listTags");
    return [...this.#tags.values()]
      .map((tag) => structuredClone(tag))
      .sort((left, right) => left.name.localeCompare(right.name));
  }
}
