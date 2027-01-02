export interface PullRequestRef {
  number: number;
  url: string;
}

export interface FindOpenPullRequestInput {
  repository: string;
  head: string;
  base: string;
}

export interface CreatePullRequestInput {
  repository: string;
  head: string;
  base: string;
  title: string;
  body: string;
}

export interface UpdatePullRequestInput {
  repository: string;
  number: number;
  title: string;
  body: string;
}

export interface MergePullRequestInput {
  repository: string;
  number: number;
  expectedHeadOid: string;
}

export interface AddPullRequestCommentInput {
  repository: string;
  number: number;
  body: string;
}

export type PullRequestState = "OPEN" | "MERGED" | "CLOSED";

export interface GetPullRequestInput {
  repository: string;
  number: number;
}

export interface PullRequestDetails extends PullRequestRef {
  state: PullRequestState;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  isCrossRepository: boolean;
  mergeCommitOid: string | null;
}

export interface ListMergedPullRequestsInput {
  repository: string;
  base: string;
}

export interface MergedPullRequest extends PullRequestRef {
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  mergeCommitOid: string | null;
}

export interface GitHubPort {
  findOpenPullRequest(cwd: string, input: FindOpenPullRequestInput): Promise<PullRequestRef | null>;
  getPullRequest(cwd: string, input: GetPullRequestInput): Promise<PullRequestDetails>;
  listMergedPullRequests(
    cwd: string,
    input: ListMergedPullRequestsInput,
  ): Promise<MergedPullRequest[]>;
  createPullRequest(cwd: string, input: CreatePullRequestInput): Promise<PullRequestRef>;
  updatePullRequest(cwd: string, input: UpdatePullRequestInput): Promise<void>;
  mergePullRequest(cwd: string, input: MergePullRequestInput): Promise<void>;
  addPullRequestComment(cwd: string, input: AddPullRequestCommentInput): Promise<void>;
}
