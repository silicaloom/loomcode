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

export interface MergePullRequestInput {
  repository: string;
  number: number;
  expectedHeadOid: string;
}

export interface GitHubPort {
  findOpenPullRequest(cwd: string, input: FindOpenPullRequestInput): Promise<PullRequestRef | null>;
  createPullRequest(cwd: string, input: CreatePullRequestInput): Promise<PullRequestRef>;
  mergePullRequest(cwd: string, input: MergePullRequestInput): Promise<void>;
}
