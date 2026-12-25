export interface GitPort {
  getCurrentBranch(cwd: string): Promise<string | undefined>;
}
