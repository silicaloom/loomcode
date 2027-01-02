export interface GitRemote {
  name: string;
  fetchUrls: string[];
  pushUrls: string[];
}

export interface GitTag {
  name: string;
  commit: string;
}

export interface GitCommit {
  sha: string;
  parents: string[];
  message: string;
}

export type WorkingTreeChangeKind = "modified" | "deleted" | "untracked" | "added" | "conflicted";

export interface WorkingTreeChange {
  path: string;
  kind: WorkingTreeChangeKind;
}

export interface GitPort {
  getRepositoryRoot(cwd: string): Promise<string | null>;
  getRemotes(cwd: string): Promise<GitRemote[]>;
  getCurrentBranch(cwd: string): Promise<string | null>;
  getBranchNames(cwd: string, remote?: string): Promise<string[]>;
  fetchRemote(cwd: string, remote: string): Promise<void>;
  isWorkingTreeClean(cwd: string): Promise<boolean>;
  getWorkingTreeChanges(cwd: string): Promise<WorkingTreeChange[]>;
  isFileTracked(cwd: string, relativePath: string): Promise<boolean>;
  isFileCommittedClean(cwd: string, relativePath: string): Promise<boolean>;
  commitFile(cwd: string, relativePath: string, message: string): Promise<void>;
  commitPaths(cwd: string, relativePaths: string[], message: string): Promise<void>;
  pushBranch(cwd: string, remote: string, branch: string): Promise<void>;
  deleteRemoteBranch(cwd: string, remote: string, branch: string): Promise<void>;
  getRemoteTags(cwd: string, remote: string): Promise<GitTag[]>;
  getRemoteBranchSha(cwd: string, remote: string, branch: string): Promise<string | null>;
  readFileAtRef(cwd: string, ref: string, relativePath: string): Promise<string | null>;
  resolveRef(cwd: string, ref: string): Promise<string | null>;
  isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean>;
  getFirstParentCommits(cwd: string, toRef: string, excludeRef?: string): Promise<GitCommit[]>;
  getChangedPaths(cwd: string, fromRef: string, toRef: string): Promise<string[]>;
  getDiff(cwd: string, fromRef: string, toRef: string): Promise<string>;
  createLocalBranch(cwd: string, branch: string, startRef: string): Promise<void>;
  createAndSwitchBranch(cwd: string, branch: string, startRef: string): Promise<void>;
  switchBranch(cwd: string, branch: string): Promise<void>;
  forceSwitchBranch(cwd: string, branch: string): Promise<void>;
  deleteLocalBranch(cwd: string, branch: string): Promise<void>;
  syncBranchFromRemote(cwd: string, remote: string, branch: string): Promise<void>;
}
