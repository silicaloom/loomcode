export interface GitHubPermissions {
  admin: boolean;
  maintain: boolean;
  push: boolean;
  triage: boolean;
  pull: boolean;
}

export interface GitHubIdentity {
  login: string;
  id: number | null;
  name: string | null;
}

export interface GitHubAuthValidation {
  identity: GitHubIdentity;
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

export interface GitHubPullRequestCreateInput {
  title: string;
  body?: string;
  head: string;
  base: string;
  draft?: boolean;
}

export interface GitHubPullRequestUpdateInput {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  base?: string;
}

export interface GitHubPullRequestFilters {
  state?: "open" | "closed" | "all";
  base?: string;
  head?: string;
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

export interface GitHubReviewPostInput {
  round: number;
  subjectTreeSha: string;
  commitSha: string;
  verdict: "approved" | "changes_requested";
  body: string;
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

export type GitHubMergeMethod = "merge" | "squash" | "rebase";

export interface GitHubMergeResult {
  number: number;
  merged: boolean;
  mergeCommitSha: string | null;
  message?: string | null;
}

export interface GitHubTagCreateInput {
  name: string;
  commitSha: string;
  message?: string;
  annotated?: boolean;
  tagger?: { name: string; email: string; date?: string };
}

export interface GitHubTag {
  name: string;
  commitSha: string;
  annotated: boolean;
  message: string | null;
  tagObjectSha: string | null;
}

export interface GitHubGateway {
  validateAuth(): Promise<GitHubAuthValidation>;
  getRepo(): Promise<GitHubRepository>;
  getBranch(name: string): Promise<GitHubBranch>;
  getPullRequest(number: number): Promise<GitHubPullRequest>;
  createPullRequest(input: GitHubPullRequestCreateInput): Promise<GitHubPullRequest>;
  updatePullRequest(
    number: number,
    input: GitHubPullRequestUpdateInput,
  ): Promise<GitHubPullRequest>;
  listPullRequests(filters?: GitHubPullRequestFilters): Promise<GitHubPullRequest[]>;
  getPullRequestReviews(number: number): Promise<GitHubReview[]>;
  getPullRequestComments(number: number): Promise<GitHubComment[]>;
  postReview(number: number, input: GitHubReviewPostInput): Promise<GitHubPostReviewResult>;
  getCommitStatuses(sha: string): Promise<GitHubCommitStatus[]>;
  getCheckRuns(sha: string): Promise<GitHubCheckRun[]>;
  getRequiredChecks(branch: string): Promise<GitHubRequiredChecks>;
  getBranchRules(branch: string): Promise<GitHubBranchRules>;
  getMergeability(number: number): Promise<GitHubMergeability>;
  getMergeState(number: number): Promise<GitHubMergeState>;
  mergePullRequest(number: number, method: GitHubMergeMethod): Promise<GitHubMergeResult>;
  createTag(input: GitHubTagCreateInput): Promise<GitHubTag>;
  readTag(name: string): Promise<GitHubTag | null>;
  listTags(): Promise<GitHubTag[]>;
}
