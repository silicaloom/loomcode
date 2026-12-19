import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { loadCoreModule } from "./fixtures.ts";

export interface GitHubErrorLike extends Error {
  code: string;
  status?: number;
  path: string;
  nextAction: string;
  context?: Record<string, unknown>;
}

export interface GitHubCoreModule {
  GITHUB_REVIEW_MARKER_PREFIX: string;
  parseGitHubRepository(repository: string): { owner: string; name: string; fullName: string };
  computeReviewMarker(prNumber: number, round: number, subjectTreeSha: string): string;
  computeReviewCommitMarker(commitSha: string): string;
  buildReviewPost(input: {
    prNumber: number;
    round: number;
    subjectTreeSha: string;
    commitSha: string;
    body: string;
  }): { marker: string; body: string; bodyDigest: string };
  findMatchingReviewPost(
    identity: { marker: string; commitSha: string; bodyDigest: string },
    authoritative: {
      reviews: Array<{ id: string; body: string; commitSha?: string | null }>;
      comments: Array<{ id: string; body: string }>;
    },
  ): {
    review: { id: string; body: string; commitSha?: string | null } | null;
    comment: { id: string; body: string } | null;
  };
  verifyAuthoritativeReviewPost(
    claim: {
      marker: string;
      commitSha: string;
      bodyDigest: string;
      reviewId: string;
      commentId: string;
    },
    authoritative: {
      reviews: Array<{ id: string; body: string; commitSha?: string | null }>;
      comments: Array<{ id: string; body: string }>;
    },
  ): {
    review: { id: string; body: string; commitSha?: string | null };
    comment: { id: string; body: string };
  };
  redactGitHubSecrets(input: string, secrets?: readonly (string | undefined)[]): string;
}

export interface GitHubPermissions {
  admin: boolean;
  maintain: boolean;
  push: boolean;
  triage: boolean;
  pull: boolean;
}

export interface GitHubAuthValidation {
  identity: { login: string; id: number | null; name: string | null };
  permissions: GitHubPermissions;
  repository: string;
  canWrite: boolean;
}

export interface GitHubRepository {
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string | null;
}

export interface GitHubBranch {
  name: string;
  commitSha: string;
  protected: boolean;
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  baseBranch: string;
  baseSha: string;
  headBranch: string;
  headSha: string;
  authorLogin: string | null;
  htmlUrl: string | null;
  mergeable: boolean | null;
  mergeableState: string;
}

export interface GitHubReview {
  id: string;
  body: string;
  state: string;
  commitSha: string | null;
  authorLogin: string | null;
  submittedAt: string | null;
}

export interface GitHubComment {
  id: string;
  body: string;
  authorLogin: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface GitHubPostReviewResult {
  reviewId: string;
  commentId: string;
  githubReviewId: string;
  githubCommentId: string;
  marker: string;
  bodyDigest: string;
}

export interface GitHubCommitStatus {
  context: string;
  state: string;
  description: string;
  targetUrl: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface GitHubCheckRun {
  id: string;
  name: string;
  status: string;
  conclusion: string | null;
  headSha: string;
  startedAt: string | null;
  completedAt: string | null;
  detailsUrl: string | null;
  outputTitle: string | null;
  outputSummary: string | null;
}

export interface GitHubRequiredChecks {
  branch: string;
  checks: string[];
  strict: boolean;
}

export interface GitHubBranchRules {
  branch: string;
  protected: boolean;
  requiredChecks: string[];
  strict: boolean;
  requiredApprovingReviewCount: number;
  enforceAdmins: boolean;
}

export interface GitHubMergeability {
  number: number;
  mergeable: boolean | null;
  mergeableState: string;
  draft: boolean;
  merged: boolean;
  baseSha: string;
  headSha: string;
  mergeCommitSha: string | null;
}

export interface GitHubMergeState {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  mergedAt: string | null;
  mergeCommitSha: string | null;
  mergeable: boolean | null;
  mergeableState: string;
  baseSha: string;
  headSha: string;
}

export interface GitHubMergeResult {
  number: number;
  merged: boolean;
  mergeCommitSha: string | null;
  message?: string | null;
}

export interface GitHubTag {
  name: string;
  commitSha: string;
  annotated: boolean;
  message: string | null;
  tagObjectSha: string | null;
}

export interface GitHubGatewayLike {
  validateAuth(): Promise<GitHubAuthValidation>;
  getRepo(): Promise<GitHubRepository>;
  getBranch(name: string): Promise<GitHubBranch>;
  getPullRequest(number: number): Promise<GitHubPullRequest>;
  createPullRequest(input: {
    title: string;
    body?: string;
    head: string;
    base: string;
    draft?: boolean;
  }): Promise<GitHubPullRequest>;
  updatePullRequest(
    number: number,
    input: { title?: string; body?: string; state?: "open" | "closed"; base?: string },
  ): Promise<GitHubPullRequest>;
  listPullRequests(filters?: {
    state?: "open" | "closed" | "all";
    base?: string;
    head?: string;
  }): Promise<GitHubPullRequest[]>;
  getPullRequestReviews(number: number): Promise<GitHubReview[]>;
  getPullRequestComments(number: number): Promise<GitHubComment[]>;
  postReview(
    number: number,
    input: {
      round: number;
      subjectTreeSha: string;
      commitSha: string;
      verdict: "approved" | "changes_requested";
      body: string;
    },
  ): Promise<GitHubPostReviewResult>;
  getCommitStatuses(sha: string): Promise<GitHubCommitStatus[]>;
  getCheckRuns(sha: string): Promise<GitHubCheckRun[]>;
  getRequiredChecks(branch: string): Promise<GitHubRequiredChecks>;
  getBranchRules(branch: string): Promise<GitHubBranchRules>;
  getMergeability(number: number): Promise<GitHubMergeability>;
  getMergeState(number: number): Promise<GitHubMergeState>;
  mergePullRequest(
    number: number,
    method: "merge" | "squash" | "rebase",
  ): Promise<GitHubMergeResult>;
  createTag(input: {
    name: string;
    commitSha: string;
    message?: string;
    annotated?: boolean;
    tagger?: { name: string; email: string; date?: string };
  }): Promise<GitHubTag>;
  readTag(name: string): Promise<GitHubTag | null>;
  listTags(): Promise<GitHubTag[]>;
}

export interface GitHubIntegrationCredentialProviderLike {
  resolveActiveCredential(): Promise<
    | { status: "none" }
    | { status: "invalid"; reason?: string }
    | {
        status: "resolved";
        credential:
          | {
              type: "oauth";
              methodID?: string;
              refresh?: string;
              access: string;
              expires: number;
              metadata?: Record<string, unknown>;
            }
          | { type: "key"; key: string; metadata?: Record<string, unknown> }
          | { type: "external"; methodID: string; metadata?: Record<string, unknown> };
      }
  >;
}

export interface GitHubGatewayFactoryLike {
  createRest(options: {
    repository: string;
    token: string;
    apiBaseUrl?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }): GitHubGatewayLike;
  createGh(options: {
    repository: string;
    ghBinary?: string;
    environment?: Record<string, string | undefined>;
    timeoutMs?: number;
  }): GitHubGatewayLike;
}

export interface GitHubAuthResolverOptionsLike {
  repository: string;
  environment?: Record<string, string | undefined>;
  integration?: GitHubIntegrationCredentialProviderLike;
  ghBinary?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  gatewayFactory?: GitHubGatewayFactoryLike;
  now?: () => number;
}

export interface GitHubAuthResolutionLike {
  source: "github-token" | "opencode-integration" | "gh-cli";
  gateway: GitHubGatewayLike;
  auth: GitHubAuthValidation;
}

export interface GitHubRestGatewayOptionsLike {
  repository: string;
  token: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface GitHubGhGatewayOptionsLike {
  repository: string;
  ghBinary?: string;
  environment?: Record<string, string | undefined>;
  timeoutMs?: number;
}

export interface GitHubModules {
  coreGithub: GitHubCoreModule;
  errors: {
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
  };
  githubRest: {
    GitHubRestGateway: new (options: GitHubRestGatewayOptionsLike) => GitHubGatewayLike;
  };
  githubGh: {
    GhCliGateway: new (options: GitHubGhGatewayOptionsLike) => GitHubGatewayLike;
  };
  githubAuth: {
    DefaultGitHubAuthResolver: new (options: GitHubAuthResolverOptionsLike) => {
      resolve(): Promise<GitHubAuthResolutionLike>;
    };
  };
}

export async function loadGitHubCoreModule(): Promise<GitHubCoreModule> {
  return loadCoreModule<GitHubCoreModule>("src/core/github.ts");
}

export async function loadGitHubModules(): Promise<GitHubModules> {
  const [coreGithub, errors, githubRest, githubGh, githubAuth] = await Promise.all([
    loadCoreModule<GitHubCoreModule>("src/core/github.ts"),
    loadCoreModule<GitHubModules["errors"]>("src/core/errors.ts"),
    loadCoreModule<GitHubModules["githubRest"]>("src/adapters/github-rest.ts"),
    loadCoreModule<GitHubModules["githubGh"]>("src/adapters/github-gh.ts"),
    loadCoreModule<GitHubModules["githubAuth"]>("src/adapters/github-auth-resolver.ts"),
  ]);
  return { coreGithub, errors, githubRest, githubGh, githubAuth };
}

export function assertGitHubError(
  error: unknown,
  expectedCode?: string,
  expectedStatus?: number,
): boolean {
  const githubError = error as GitHubErrorLike;
  assert.ok(githubError instanceof Error, "expected an Error");
  assert.equal(typeof githubError.code, "string");
  assert.ok(githubError.code.length > 0);
  assert.equal(typeof githubError.path, "string");
  assert.ok(githubError.path.length > 0);
  assert.equal(typeof githubError.nextAction, "string");
  assert.ok(githubError.nextAction.length > 0);
  if (expectedCode !== undefined) {
    assert.equal(githubError.code, expectedCode);
  }
  if (expectedStatus !== undefined) {
    assert.equal(githubError.status, expectedStatus);
  }
  return true;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function makeGitSha(seed: string): string {
  return sha256(seed).slice(0, 40);
}

export const GIT_MAIN_SHA = makeGitSha("main-branch");
export const GIT_RELEASE_SHA = makeGitSha("release-branch");
export const GIT_HEAD_SHA = makeGitSha("task-head");
export const GIT_MERGE_SHA = makeGitSha("merge-commit");
export const GIT_SUBJECT_A = makeGitSha("subject-tree-a");
export const GIT_SUBJECT_B = makeGitSha("subject-tree-b");
export const GIT_COMMIT_A = makeGitSha("review-commit-a");
export const GIT_COMMIT_B = makeGitSha("review-commit-b");
export const GIT_TAG_LIGHTWEIGHT = makeGitSha("tag-lightweight-target");
export const GIT_TAG_ANNOTATED = makeGitSha("tag-annotated-target");

export interface FakeServerPermissions {
  admin?: boolean;
  maintain?: boolean;
  push?: boolean;
  triage?: boolean;
  pull?: boolean;
}

export interface FakeServerToken {
  login: string;
  id?: number;
  permissions?: FakeServerPermissions;
}

export interface FakeServerBranchConfig {
  sha?: string;
  protected?: boolean;
  requiredChecks?: string[];
  strict?: boolean;
  requiredApprovingReviewCount?: number;
  enforceAdmins?: boolean;
}

export interface FakeGitHubServerOptions {
  repository?: string;
  tokens?: Record<string, FakeServerToken>;
  branches?: Record<string, FakeServerBranchConfig>;
  statuses?: Record<string, Array<Record<string, unknown>>>;
  checkRuns?: Record<string, Array<Record<string, unknown>>>;
  mergeCommitSha?: string;
}

export interface FakeServerState {
  repository: { owner: string; name: string };
  branches: Map<string, { name: string; sha: string; protected: boolean }>;
  branchProtection: Map<
    string,
    {
      requiredChecks: string[];
      strict: boolean;
      requiredApprovingReviewCount: number;
      enforceAdmins: boolean;
    }
  >;
  pullRequests: Map<number, Record<string, unknown>>;
  reviews: Map<number, Array<Record<string, unknown>>>;
  comments: Map<number, Array<Record<string, unknown>>>;
  statuses: Map<string, Array<Record<string, unknown>>>;
  checkRuns: Map<string, Array<Record<string, unknown>>>;
  tagRefs: Map<string, { sha: string; type: "commit" | "tag" }>;
  tagObjects: Map<string, Record<string, unknown>>;
  nextPullNumber: number;
  nextReviewId: number;
  nextCommentId: number;
  mergeCommitSha: string;
}

export interface FakeServerRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
}

export interface FakeGitHubServerHandle {
  url: string;
  repository: string;
  state: FakeServerState;
  requests: FakeServerRequest[];
  injectNext(
    method: string,
    path: string | RegExp,
    response: {
      status: number;
      body?: unknown;
      rawBody?: string;
      headers?: Record<string, string>;
    },
  ): void;
  addReview(
    number: number,
    review: {
      id?: string | number;
      body: string;
      state?: string;
      commitSha?: string;
      authorLogin?: string | null;
    },
  ): void;
  addComment(number: number, comment: { id?: string | number; body: string }): void;
  addTag(input: {
    name: string;
    commitSha: string;
    annotated?: boolean;
    message?: string;
    tagObjectSha?: string;
  }): void;
  close(): Promise<void>;
}

const DEFAULT_TOKENS: Record<string, FakeServerToken> = {
  "rest-token": { login: "rest-user", id: 101 },
  "env-token": { login: "env-user", id: 102 },
  "integration-token": { login: "integration-user", id: 103 },
  "fake-gh-token": { login: "gh-user", id: 104 },
  "readonly-token": {
    login: "readonly-user",
    id: 105,
    permissions: { admin: false, maintain: false, push: false, triage: true, pull: true },
  },
};

function defaultPermissions(): GitHubPermissions {
  return { admin: false, maintain: false, push: true, triage: true, pull: true };
}

function normalizePermissions(raw?: FakeServerPermissions): GitHubPermissions {
  const base = defaultPermissions();
  return {
    admin: raw?.admin ?? base.admin,
    maintain: raw?.maintain ?? base.maintain,
    push: raw?.push ?? base.push,
    triage: raw?.triage ?? base.triage,
    pull: raw?.pull ?? base.pull,
  };
}

function nowIso(): string {
  return "2026-12-19T12:00:00.000Z";
}

function tagObjectSha(name: string, commitSha: string, message: string): string {
  return sha256(`${name}:${commitSha}:${message}`).slice(0, 40);
}

export async function startFakeGitHubServer(
  cleanup: { after(fn: () => unknown): void },
  options: FakeGitHubServerOptions = {},
): Promise<FakeGitHubServerHandle> {
  const repository = options.repository ?? "silicaloom/loomcode";
  const [owner, name] = repository.split("/");
  const tokens: Record<string, FakeServerToken> = {
    ...DEFAULT_TOKENS,
    ...(options.tokens ?? {}),
  };
  const state: FakeServerState = {
    repository: { owner, name },
    branches: new Map(),
    branchProtection: new Map(),
    pullRequests: new Map(),
    reviews: new Map(),
    comments: new Map(),
    statuses: new Map(),
    checkRuns: new Map(),
    tagRefs: new Map(),
    tagObjects: new Map(),
    nextPullNumber: 1,
    nextReviewId: 1001,
    nextCommentId: 5001,
    mergeCommitSha: options.mergeCommitSha ?? GIT_MERGE_SHA,
  };
  const branches = options.branches ?? {
    main: { sha: GIT_MAIN_SHA },
    "release/v0.1.0": { sha: GIT_RELEASE_SHA },
  };
  for (const [branchName, config] of Object.entries(branches)) {
    state.branches.set(branchName, {
      name: branchName,
      sha: config.sha ?? makeGitSha(`branch:${branchName}`),
      protected: config.protected ?? false,
    });
    if (
      config.protected ||
      config.requiredChecks !== undefined ||
      config.requiredApprovingReviewCount !== undefined ||
      config.enforceAdmins !== undefined ||
      config.strict !== undefined
    ) {
      state.branchProtection.set(branchName, {
        requiredChecks: config.requiredChecks ?? [],
        strict: config.strict ?? false,
        requiredApprovingReviewCount: config.requiredApprovingReviewCount ?? 0,
        enforceAdmins: config.enforceAdmins ?? false,
      });
    }
  }
  for (const [sha, statuses] of Object.entries(options.statuses ?? {})) {
    state.statuses.set(
      sha,
      statuses.map((entry) => ({ ...entry })),
    );
  }
  for (const [sha, runs] of Object.entries(options.checkRuns ?? {})) {
    state.checkRuns.set(
      sha,
      runs.map((entry) => ({ ...entry })),
    );
  }

  const requests: FakeServerRequest[] = [];
  const injections: Array<{
    method: string;
    matcher: string | RegExp;
    response: {
      status: number;
      body?: unknown;
      rawBody?: string;
      headers?: Record<string, string>;
    };
  }> = [];

  const jsonResponse = (
    response: import("node:http").ServerResponse,
    status: number,
    body: unknown,
    headers?: Record<string, string>,
  ): void => {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
      ...(headers ?? {}),
    });
    response.end(payload);
  };

  const server = createServer(async (request, response) => {
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    const parsePositiveInt = (value: string | null, fallback: number): number => {
      if (value === null) {
        return fallback;
      }
      const parsed = Number(value);
      return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
    };
    const paginate = <T>(items: T[]): T[] => {
      const perPage = Math.min(parsePositiveInt(url.searchParams.get("per_page"), 30), 100);
      const page = parsePositiveInt(url.searchParams.get("page"), 1);
      const start = (page - 1) * perPage;
      return items.slice(start, start + perPage);
    };
    let rawBody = "";
    for await (const chunk of request) {
      rawBody += chunk;
    }
    let parsedBody: unknown = undefined;
    if (rawBody.length > 0) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        jsonResponse(response, 400, { message: "Invalid JSON body" });
        return;
      }
    }
    const authorization = request.headers.authorization ?? null;
    requests.push({ method, path: `${path}${url.search}`, authorization, body: parsedBody });

    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
    const tokenUser = tokens[token];
    if (!token || !tokenUser) {
      jsonResponse(response, 401, {
        message: token
          ? `Bad credentials for ${token} (ghp_exampleSecretTokenValue)`
          : "Requires authentication",
      });
      return;
    }
    for (let index = 0; index < injections.length; index += 1) {
      const injection = injections[index];
      const matches =
        injection.method === method &&
        (typeof injection.matcher === "string"
          ? `${path}${url.search}` === injection.matcher || path === injection.matcher
          : injection.matcher.test(`${path}${url.search}`));
      if (!matches) {
        continue;
      }
      injections.splice(index, 1);
      if (injection.response.rawBody !== undefined) {
        response.writeHead(injection.response.status, {
          "content-type": "application/json",
          ...(injection.response.headers ?? {}),
        });
        response.end(injection.response.rawBody);
      } else {
        jsonResponse(
          response,
          injection.response.status,
          injection.response.body ?? {},
          injection.response.headers,
        );
      }
      return;
    }

    const segments = path
      .split("/")
      .filter((segment) => segment.length > 0)
      .map(decodeURIComponent);
    if (segments[0] === "user" && method === "GET") {
      jsonResponse(response, 200, {
        login: tokenUser.login,
        id: tokenUser.id ?? 1,
        name: tokenUser.login,
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      method === "GET" &&
      segments.length === 3
    ) {
      jsonResponse(response, 200, {
        name,
        full_name: repository,
        owner: { login: owner },
        default_branch: "main",
        private: false,
        html_url: `https://github.com/${repository}`,
        permissions: normalizePermissions(tokenUser.permissions),
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "branches" &&
      segments.length === 5 &&
      method === "GET"
    ) {
      const branch = state.branches.get(segments[4]);
      if (!branch) {
        jsonResponse(response, 404, { message: "Branch not found" });
        return;
      }
      jsonResponse(response, 200, {
        name: branch.name,
        commit: { sha: branch.sha },
        protected: branch.protected,
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "pulls" &&
      segments.length === 4 &&
      method === "GET"
    ) {
      const filterState = url.searchParams.get("state") ?? "open";
      const filterBase = url.searchParams.get("base");
      const filterHead = url.searchParams.get("head");
      const pullRequests = [...state.pullRequests.values()].filter((pull) => {
        const stateValue = String(pull.state);
        if (filterState !== "all" && stateValue !== filterState) {
          return false;
        }
        const base = pull.base as { ref: string };
        const head = pull.head as { ref: string };
        if (filterBase && base.ref !== filterBase) {
          return false;
        }
        if (filterHead && filterHead.includes(":")) {
          const actualHead = head.ref.includes(":") ? head.ref : `${owner}:${head.ref}`;
          if (actualHead !== filterHead) {
            return false;
          }
        }
        return true;
      });
      jsonResponse(response, 200, paginate(pullRequests));
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "pulls" &&
      segments.length === 4 &&
      method === "POST"
    ) {
      const input = parsedBody as Record<string, unknown>;
      const number = state.nextPullNumber;
      state.nextPullNumber += 1;
      const baseRef = String(input.base);
      const headRef = String(input.head);
      const baseSha = state.branches.get(baseRef)?.sha ?? "1".repeat(40);
      const headSha = state.branches.get(headRef)?.sha ?? GIT_HEAD_SHA;
      const pull = {
        number,
        title: String(input.title),
        body: input.body === undefined ? "" : String(input.body),
        state: "open",
        draft: Boolean(input.draft ?? false),
        merged: false,
        merged_at: null,
        merge_commit_sha: null,
        mergeable: true,
        mergeable_state: "clean",
        base: { ref: baseRef, sha: baseSha },
        head: { ref: headRef, sha: headSha },
        user: { login: tokenUser.login },
        html_url: `https://github.com/${repository}/pull/${number}`,
      };
      state.pullRequests.set(number, pull);
      jsonResponse(response, 201, pull);
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "pulls" &&
      segments.length === 5 &&
      /^\d+$/.test(segments[4])
    ) {
      const number = Number(segments[4]);
      const pull = state.pullRequests.get(number);
      if (!pull) {
        jsonResponse(response, 404, { message: "Not Found" });
        return;
      }
      if (method === "GET") {
        jsonResponse(response, 200, pull);
        return;
      }
      if (method === "PATCH") {
        const input = parsedBody as Record<string, unknown>;
        for (const key of ["title", "body", "state", "draft"] as const) {
          if (input[key] !== undefined) {
            pull[key] = input[key];
          }
        }
        if (input.base !== undefined) {
          const baseRef = String(input.base);
          pull.base = {
            ref: baseRef,
            sha: state.branches.get(baseRef)?.sha ?? "1".repeat(40),
          };
        }
        jsonResponse(response, 200, pull);
        return;
      }
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "pulls" &&
      segments.length === 6 &&
      /^\d+$/.test(segments[4])
    ) {
      const number = Number(segments[4]);
      const pull = state.pullRequests.get(number);
      if (!pull) {
        jsonResponse(response, 404, { message: "Not Found" });
        return;
      }
      if (segments[5] === "reviews" && method === "GET") {
        jsonResponse(response, 200, paginate(state.reviews.get(number) ?? []));
        return;
      }
      if (segments[5] === "reviews" && method === "POST") {
        const input = parsedBody as Record<string, unknown>;
        const id = state.nextReviewId;
        state.nextReviewId += 1;
        const event = String(input.event ?? "COMMENT");
        const reviewState =
          event === "APPROVE"
            ? "APPROVED"
            : event === "REQUEST_CHANGES"
              ? "CHANGES_REQUESTED"
              : "COMMENTED";
        const review = {
          id,
          body: String(input.body ?? ""),
          state: reviewState,
          commit_id: input.commit_id === undefined ? null : String(input.commit_id),
          user: { login: tokenUser.login },
          submitted_at: nowIso(),
        };
        const existing = state.reviews.get(number) ?? [];
        existing.push(review);
        state.reviews.set(number, existing);
        jsonResponse(response, 200, review);
        return;
      }
      if (segments[5] === "merge" && method === "PUT") {
        if (pull.merged === true) {
          jsonResponse(response, 405, { message: "Pull Request is already merged" });
          return;
        }
        if (pull.state !== "open") {
          jsonResponse(response, 405, { message: "Pull Request is not mergeable" });
          return;
        }
        pull.merged = true;
        pull.state = "closed";
        pull.merged_at = nowIso();
        pull.merge_commit_sha = state.mergeCommitSha;
        jsonResponse(response, 200, {
          sha: state.mergeCommitSha,
          merged: true,
          message: "Pull Request successfully merged",
        });
        return;
      }
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "issues" &&
      segments.length === 6 &&
      /^\d+$/.test(segments[4]) &&
      segments[5] === "comments"
    ) {
      const number = Number(segments[4]);
      if (method === "GET") {
        jsonResponse(response, 200, paginate(state.comments.get(number) ?? []));
        return;
      }
      if (method === "POST") {
        if (!state.pullRequests.has(number)) {
          jsonResponse(response, 404, { message: "Not Found" });
          return;
        }
        const input = parsedBody as Record<string, unknown>;
        const id = state.nextCommentId;
        state.nextCommentId += 1;
        const comment = {
          id,
          body: String(input.body ?? ""),
          user: { login: tokenUser.login },
          created_at: nowIso(),
          updated_at: nowIso(),
        };
        const existing = state.comments.get(number) ?? [];
        existing.push(comment);
        state.comments.set(number, existing);
        jsonResponse(response, 201, comment);
        return;
      }
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "commits" &&
      segments.length === 6 &&
      segments[5] === "status" &&
      method === "GET"
    ) {
      const statuses = state.statuses.get(segments[4]) ?? [];
      jsonResponse(response, 200, {
        state: statuses.length === 0 ? "pending" : "success",
        sha: segments[4],
        total_count: statuses.length,
        statuses: paginate(statuses),
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "commits" &&
      segments.length === 6 &&
      segments[5] === "check-runs" &&
      method === "GET"
    ) {
      const runs = state.checkRuns.get(segments[4]) ?? [];
      jsonResponse(response, 200, {
        total_count: runs.length,
        check_runs: paginate(runs),
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "branches" &&
      segments.length === 6 &&
      segments[5] === "protection" &&
      method === "GET"
    ) {
      const protection = state.branchProtection.get(segments[4]);
      if (!protection) {
        jsonResponse(response, 404, { message: "Branch not protected" });
        return;
      }
      jsonResponse(response, 200, {
        required_status_checks: {
          strict: protection.strict,
          contexts: protection.requiredChecks,
          checks: protection.requiredChecks.map((context) => ({ context, app_id: null })),
        },
        required_pull_request_reviews:
          protection.requiredApprovingReviewCount > 0
            ? { required_approving_review_count: protection.requiredApprovingReviewCount }
            : null,
        enforce_admins: { enabled: protection.enforceAdmins },
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "git" &&
      segments[4] === "tags" &&
      segments.length === 6 &&
      method === "GET"
    ) {
      const tagObject = state.tagObjects.get(segments[5]);
      if (!tagObject) {
        jsonResponse(response, 404, { message: "Not Found" });
        return;
      }
      jsonResponse(response, 200, tagObject);
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "git" &&
      segments[4] === "tags" &&
      segments.length === 5 &&
      method === "POST"
    ) {
      const input = parsedBody as Record<string, unknown>;
      const tagName = String(input.tag);
      const message = String(input.message);
      const commitSha = String(input.object);
      const sha = tagObjectSha(tagName, commitSha, message);
      const tagObject = {
        sha,
        tag: tagName,
        message,
        object: { sha: commitSha, type: "commit" },
        ...(input.tagger ? { tagger: input.tagger } : {}),
      };
      state.tagObjects.set(sha, tagObject);
      jsonResponse(response, 201, tagObject);
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "git" &&
      segments[4] === "refs" &&
      segments.length === 5 &&
      method === "POST"
    ) {
      const input = parsedBody as Record<string, unknown>;
      const ref = String(input.ref);
      const sha = String(input.sha);
      if (!ref.startsWith("refs/tags/")) {
        jsonResponse(response, 422, { message: "Unsupported ref" });
        return;
      }
      const tagName = ref.slice("refs/tags/".length);
      if (state.tagRefs.has(tagName)) {
        jsonResponse(response, 422, { message: "Reference already exists" });
        return;
      }
      const objectType = state.tagObjects.has(sha) ? "tag" : "commit";
      state.tagRefs.set(tagName, { sha, type: objectType });
      jsonResponse(response, 201, {
        ref,
        object: { sha, type: objectType },
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "git" &&
      segments[4] === "ref" &&
      segments[5] === "tags" &&
      segments.length === 7 &&
      method === "GET"
    ) {
      const tag = state.tagRefs.get(segments[6]);
      if (!tag) {
        jsonResponse(response, 404, { message: "Not Found" });
        return;
      }
      jsonResponse(response, 200, {
        ref: `refs/tags/${segments[6]}`,
        object: { sha: tag.sha, type: tag.type },
      });
      return;
    }
    if (
      segments[0] === "repos" &&
      segments[1] === owner &&
      segments[2] === name &&
      segments[3] === "git" &&
      segments[4] === "matching-refs" &&
      segments[5] === "tags" &&
      method === "GET"
    ) {
      const refs = [...state.tagRefs.entries()].map(([tagName, tag]) => ({
        ref: `refs/tags/${tagName}`,
        object: { sha: tag.sha, type: tag.type },
      }));
      jsonResponse(response, 200, refs);
      return;
    }
    jsonResponse(response, 404, { message: `No route for ${method} ${path}` });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  const handle: FakeGitHubServerHandle = {
    url,
    repository,
    state,
    requests,
    injectNext(method, pathMatcher, injected) {
      injections.push({ method, matcher: pathMatcher, response: injected });
    },
    addReview(number, review) {
      const id = Number(review.id ?? state.nextReviewId);
      if (review.id === undefined) {
        state.nextReviewId += 1;
      }
      const list = state.reviews.get(number) ?? [];
      list.push({
        id,
        body: review.body,
        state: review.state ?? "COMMENTED",
        commit_id: review.commitSha ?? null,
        user: { login: review.authorLogin ?? "reviewer" },
        submitted_at: nowIso(),
      });
      state.reviews.set(number, list);
    },
    addComment(number, comment) {
      const id = Number(comment.id ?? state.nextCommentId);
      if (comment.id === undefined) {
        state.nextCommentId += 1;
      }
      const list = state.comments.get(number) ?? [];
      list.push({
        id,
        body: comment.body,
        user: { login: "commenter" },
        created_at: nowIso(),
        updated_at: nowIso(),
      });
      state.comments.set(number, list);
    },
    addTag(input) {
      if (input.annotated) {
        const message = input.message ?? "";
        const tagSha = input.tagObjectSha ?? tagObjectSha(input.name, input.commitSha, message);
        state.tagObjects.set(tagSha, {
          sha: tagSha,
          tag: input.name,
          message,
          object: { sha: input.commitSha, type: "commit" },
        });
        state.tagRefs.set(input.name, { sha: tagSha, type: "tag" });
      } else {
        state.tagRefs.set(input.name, { sha: input.commitSha, type: "commit" });
      }
    },
    async close() {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
  cleanup.after(async () => {
    await handle.close();
  });
  return handle;
}

export interface GhShimHandle {
  ghBinary: string;
  logPath: string;
  readLog(): Promise<Array<{ args: string[]; hasStdin: boolean }>>;
}

export async function createGhShim(
  baseDir: string,
  options: { apiUrl?: string } = {},
): Promise<GhShimHandle> {
  const shimDir = join(baseDir, "gh-shim");
  await mkdir(shimDir, { recursive: true });
  const ghBinary = join(shimDir, "gh");
  const logPath = join(shimDir, "gh.log");
  const scriptPath = join(shimDir, "gh.mjs");
  const script = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const logPath = process.env.GH_FAKE_LOG;
const hasStdin = args.includes("--input");
if (logPath) {
  appendFileSync(logPath, JSON.stringify({ args, hasStdin }) + "\\n", "utf8");
}
if (args[0] === "auth" && args[1] === "status") {
  if (process.env.GH_FAKE_AUTH_FAIL === "1") {
    process.stderr.write("You are not logged into any GitHub hosts. Run gh auth login to authenticate.\\n");
    process.exit(1);
  }
  process.stdout.write("github.com\\n  ✓ Logged in to github.com account gh-user (keyring)\\n");
  process.exit(0);
}
if (args[0] !== "api") {
  process.stderr.write("unsupported gh command\\n");
  process.exit(2);
}
let method = "GET";
let path = "";
let input = false;
for (let index = 1; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--method") {
    method = args[index + 1];
    index += 1;
  } else if (arg === "--input") {
    input = true;
    index += 1;
  } else if (arg === "--header") {
    index += 1;
  } else if (path === "") {
    path = arg;
  }
}
const apiUrl = process.env.GH_FAKE_API_URL ?? ${JSON.stringify(options.apiUrl ?? "")};
const token = process.env.GH_FAKE_TOKEN ?? "fake-gh-token";
const body = input ? readFileSync(0, "utf8") : undefined;
let response;
try {
  response = await fetch(apiUrl + path, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined && body.length > 0 ? body : undefined,
  });
} catch (error) {
  process.stderr.write("gh: request failed: " + (error instanceof Error ? error.message : String(error)) + "\\n");
  process.exit(1);
}
const text = await response.text();
if (!response.ok) {
  let message = text;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed.message === "string") {
      message = parsed.message;
    }
  } catch {
    // keep raw error text
  }
  process.stderr.write("gh: " + message + " (HTTP " + response.status + ")\\n");
  process.exit(1);
}
if (text.length > 0) {
  process.stdout.write(text);
}
`;
  await writeFile(scriptPath, script, "utf8");
  await chmod(scriptPath, 0o755);
  const wrapper = `#!${process.execPath}\nimport(${JSON.stringify(scriptPath)});\n`;
  await writeFile(ghBinary, wrapper, "utf8");
  await chmod(ghBinary, 0o755);
  return {
    ghBinary,
    logPath,
    async readLog() {
      try {
        const content = await (await import("node:fs/promises")).readFile(logPath, "utf8");
        return content
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as { args: string[]; hasStdin: boolean });
      } catch {
        return [];
      }
    },
  };
}

export function ghEnvironment(
  apiUrl: string,
  logPath: string,
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    ...process.env,
    GH_FAKE_API_URL: apiUrl,
    GH_FAKE_LOG: logPath,
    ...overrides,
  };
}
