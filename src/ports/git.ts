export interface GitRemote {
  name: string;
  fetchUrls: string[];
  pushUrls: string[];
}

export interface GitPort {
  getRepositoryRoot(cwd: string): Promise<string | null>;
  getRemoteUrls(cwd: string): Promise<string[]>;
  getRemotes(cwd: string): Promise<GitRemote[]>;
  getCurrentBranch(cwd: string): Promise<string | null>;
  getBranchNames(cwd: string, remote?: string): Promise<string[]>;
  fetchRemote(cwd: string, remote: string): Promise<void>;
  isWorkingTreeClean(cwd: string): Promise<boolean>;
  isFileTracked(cwd: string, relativePath: string): Promise<boolean>;
  isFileCommittedClean(cwd: string, relativePath: string): Promise<boolean>;
  commitFile(cwd: string, relativePath: string, message: string): Promise<void>;
  pushBranch(cwd: string, remote: string, branch: string): Promise<void>;
}
