export interface GitPort {
  getRepositoryRoot(cwd: string): Promise<string | null>;
  getRemoteUrls(cwd: string): Promise<string[]>;
  getCurrentBranch(cwd: string): Promise<string | null>;
  getBranchNames(cwd: string): Promise<string[]>;
  isWorkingTreeClean(cwd: string): Promise<boolean>;
  commitFile(cwd: string, relativePath: string, message: string): Promise<void>;
  pushBranch(cwd: string, remote: string, branch: string): Promise<void>;
}
