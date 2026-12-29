export interface PullRequestRef {
  number: number;
  url: string;
}

export interface FindOpenPullRequestInput {
  head: string;
  base: string;
}

export interface CreatePullRequestInput {
  head: string;
  base: string;
  title: string;
  body: string;
}

export interface GitHubPort {
  findOpenPullRequest(cwd: string, input: FindOpenPullRequestInput): Promise<PullRequestRef | null>;
  createPullRequest(cwd: string, input: CreatePullRequestInput): Promise<PullRequestRef>;
  mergePullRequest(cwd: string, number: number, expectedHeadOid: string): Promise<void>;
}
