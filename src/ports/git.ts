export interface GitPort {
  getRepositoryRoot(cwd: string): Promise<string | null>;
  getRemoteUrls(cwd: string): Promise<string[]>;
}
