import type { FsPort } from "../../src/ports/fs.ts";
import type { GitPort } from "../../src/ports/git.ts";

function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

export class InMemoryFs implements FsPort {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  readonly writeLog: string[] = [];

  seedFile(path: string, content: string): void {
    this.files.set(stripTrailingSlash(path), content);
    this.seedDir(stripTrailingSlash(path).split("/").slice(0, -1).join("/") || "/");
  }

  removeFile(path: string): void {
    this.files.delete(stripTrailingSlash(path));
  }

  seedDir(path: string): void {
    let current = stripTrailingSlash(path);
    while (current.length > 0) {
      this.dirs.add(current);
      if (current === "/") break;
      current = current.split("/").slice(0, -1).join("/");
    }
  }

  async exists(path: string): Promise<boolean> {
    const normalized = stripTrailingSlash(path);
    return this.files.has(normalized) || this.dirs.has(normalized);
  }

  async readFile(path: string): Promise<string> {
    const normalized = stripTrailingSlash(path);
    const content = this.files.get(normalized);
    if (content === undefined) {
      throw new Error(`ENOENT: no such file or directory '${path}'`);
    }
    return content;
  }

  async writeFile(path: string, content: string): Promise<void> {
    const normalized = stripTrailingSlash(path);
    this.files.set(normalized, content);
    this.writeLog.push(normalized);
    this.seedDir(normalized.split("/").slice(0, -1).join("/") || "/");
  }

  async mkdir(path: string): Promise<void> {
    this.seedDir(path);
  }

  async remove(path: string): Promise<void> {
    this.removeFile(path);
  }

  file(path: string): string | undefined {
    return this.files.get(stripTrailingSlash(path));
  }
}

export interface InMemoryGitOptions {
  currentBranch?: string | null;
  branchNames?: string[];
  workingTreeClean?: boolean;
}

export interface InMemoryGitCalls {
  getRepositoryRoot: string[];
  getRemoteUrls: string[];
  getCurrentBranch: string[];
  getBranchNames: string[];
  isWorkingTreeClean: string[];
  commitFile: Array<{ cwd: string; path: string; message: string }>;
  pushBranch: Array<{ cwd: string; remote: string; branch: string }>;
}

export class InMemoryGit implements GitPort {
  readonly root: string | null;
  readonly remoteUrls: string[];
  currentBranch: string | null;
  branchNames: string[];
  workingTreeClean: boolean;
  commitError: string | null = null;
  pushError: string | null = null;
  readonly calls: InMemoryGitCalls = {
    getRepositoryRoot: [],
    getRemoteUrls: [],
    getCurrentBranch: [],
    getBranchNames: [],
    isWorkingTreeClean: [],
    commitFile: [],
    pushBranch: [],
  };

  constructor(root: string | null, remoteUrls: string[], options: InMemoryGitOptions = {}) {
    this.root = root;
    this.remoteUrls = remoteUrls;
    this.currentBranch = options.currentBranch === undefined ? "main" : options.currentBranch;
    this.branchNames = options.branchNames ?? ["main"];
    this.workingTreeClean = options.workingTreeClean ?? true;
  }

  async getRepositoryRoot(cwd: string): Promise<string | null> {
    this.calls.getRepositoryRoot.push(cwd);
    return this.root;
  }

  async getRemoteUrls(cwd: string): Promise<string[]> {
    this.calls.getRemoteUrls.push(cwd);
    return [...this.remoteUrls];
  }

  async getCurrentBranch(cwd: string): Promise<string | null> {
    this.calls.getCurrentBranch.push(cwd);
    return this.currentBranch;
  }

  async getBranchNames(cwd: string): Promise<string[]> {
    this.calls.getBranchNames.push(cwd);
    return [...this.branchNames];
  }

  async isWorkingTreeClean(cwd: string): Promise<boolean> {
    this.calls.isWorkingTreeClean.push(cwd);
    return this.workingTreeClean;
  }

  async commitFile(cwd: string, relativePath: string, message: string): Promise<void> {
    this.calls.commitFile.push({ cwd, path: relativePath, message });
    if (this.commitError !== null) {
      throw new Error(this.commitError);
    }
  }

  async pushBranch(cwd: string, remote: string, branch: string): Promise<void> {
    this.calls.pushBranch.push({ cwd, remote, branch });
    if (this.pushError !== null) {
      throw new Error(this.pushError);
    }
  }
}
