export interface GitPort {
  getCurrentBranch(cwd: string): Promise<string | undefined>;
  findRepositoryRoot(cwd: string): Promise<string | undefined>;
  getRemoteUrls(cwd: string): Promise<string[] | undefined>;
}
