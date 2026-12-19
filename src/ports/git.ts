export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface GitRunOptions {
  cwd?: string;
  input?: string;
  env?: Record<string, string>;
  allowExitCodes?: number[];
}

export interface WorktreeAddOptions {
  branch?: string;
  createBranch?: boolean;
  detach?: boolean;
  startPoint?: string;
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch?: string;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface GitTagInfo {
  name: string;
  commitSha: string;
  annotated: boolean;
  message?: string;
}

export interface GitTagCreateOptions {
  message?: string;
  target?: string;
}

export interface GitLogOptions {
  range?: string;
  maxCount?: number;
  format?: string;
  paths?: string[];
}

export interface GitDiffOptions {
  from?: string;
  to?: string;
  paths?: string[];
  nameOnly?: boolean;
  cached?: boolean;
}

export interface GitFetchOptions {
  remote?: string;
  refspecs?: string[];
  prune?: boolean;
  tags?: boolean;
}

export interface GitBranchDeleteOptions {
  force?: boolean;
  missingOk?: boolean;
}

export interface GitRemoteBranchDeleteOptions {
  remote?: string;
  missingOk?: boolean;
}

export interface GitPushOptions {
  remote?: string;
  force?: false;
  maxAttempts?: number;
}

export interface GitPushResult {
  ref: string;
  remote: string;
  sha: string;
  attempts: number;
  reconciled: boolean;
}

export interface GitLsRemoteEntry {
  sha: string;
  ref: string;
}

export interface GitLsRemoteOptions {
  remote?: string;
  headsOnly?: boolean;
  tagsOnly?: boolean;
}

export interface GitPort {
  run(args: string[], options?: GitRunOptions): Promise<GitResult>;
  init(repoDir: string, options?: { bare?: boolean; initialBranch?: string }): Promise<void>;
  add(repoDir: string, paths: string[]): Promise<void>;
  commit(repoDir: string, message: string): Promise<string>;
  revParse(repoDir: string, ref: string): Promise<string>;
  branch(
    repoDir: string,
    name: string,
    options?: { startPoint?: string; checkout?: boolean },
  ): Promise<void>;
  branchDelete(repoDir: string, name: string, options?: GitBranchDeleteOptions): Promise<boolean>;
  remoteBranchDelete(
    repoDir: string,
    branch: string,
    options?: GitRemoteBranchDeleteOptions,
  ): Promise<boolean>;
  checkout(repoDir: string, ref: string, options?: { detach?: boolean }): Promise<void>;
  merge(
    repoDir: string,
    ref: string,
    options?: { noFf?: boolean; message?: string },
  ): Promise<string>;
  mergeBase(repoDir: string, a: string, b: string): Promise<string>;
  isAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean>;
  log(repoDir: string, options?: GitLogOptions): Promise<string[]>;
  diff(repoDir: string, options?: GitDiffOptions): Promise<string>;
  status(repoDir: string, options?: { porcelain?: boolean }): Promise<string>;
  worktreeAdd(repoDir: string, worktreePath: string, options?: WorktreeAddOptions): Promise<void>;
  worktreeRemove(
    repoDir: string,
    worktreePath: string,
    options?: { force?: boolean },
  ): Promise<void>;
  worktreeList(repoDir: string): Promise<WorktreeInfo[]>;
  tagCreate(repoDir: string, name: string, options?: GitTagCreateOptions): Promise<string>;
  tagRead(repoDir: string, name: string): Promise<GitTagInfo>;
  tagList(repoDir: string): Promise<string[]>;
  fetch(repoDir: string, options?: GitFetchOptions): Promise<{ stdout: string; stderr: string }>;
  push(repoDir: string, ref: string, options?: GitPushOptions): Promise<GitPushResult>;
  lsRemote(
    repoDir: string,
    pattern?: string,
    options?: GitLsRemoteOptions,
  ): Promise<GitLsRemoteEntry[]>;
  subjectTreeSha(repoDir: string, commit: string): Promise<string>;
  candidateTreeSha(repoDir: string, commit: string, version: string): Promise<string>;
}
