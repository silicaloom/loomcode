import type { FsEntryKind, FsPort } from "../../src/ports/fs.ts";
import type { GitPort, GitRemote } from "../../src/ports/git.ts";

function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

export class InMemoryFs implements FsPort {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  readonly symlinks = new Map<string, string>();
  readonly writeLog: string[] = [];

  seedFile(path: string, content: string): void {
    const normalized = stripTrailingSlash(path);
    this.symlinks.delete(normalized);
    this.files.set(normalized, content);
    this.seedDir(normalized.split("/").slice(0, -1).join("/") || "/");
  }

  seedSymlink(path: string, target: string): void {
    const normalized = stripTrailingSlash(path);
    this.files.delete(normalized);
    this.symlinks.set(normalized, target);
    this.seedDir(normalized.split("/").slice(0, -1).join("/") || "/");
  }

  removeFile(path: string): void {
    const normalized = stripTrailingSlash(path);
    this.files.delete(normalized);
    this.symlinks.delete(normalized);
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
    return this.files.has(normalized) || this.dirs.has(normalized) || this.symlinks.has(normalized);
  }

  async entryKind(path: string): Promise<FsEntryKind> {
    const normalized = stripTrailingSlash(path);
    if (this.symlinks.has(normalized)) return "symlink";
    if (this.files.has(normalized)) return "file";
    if (this.dirs.has(normalized)) return "directory";
    return "missing";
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
    this.symlinks.delete(normalized);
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
  remotes?: GitRemote[];
  trackedFiles?: string[];
}

export interface InMemoryGitCalls {
  getRepositoryRoot: string[];
  getRemoteUrls: string[];
  getRemotes: string[];
  getCurrentBranch: string[];
  getBranchNames: Array<{ cwd: string; remote: string | null }>;
  fetchRemote: Array<{ cwd: string; remote: string }>;
  isWorkingTreeClean: string[];
  isFileTracked: Array<{ cwd: string; path: string }>;
  isFileCommittedClean: Array<{ cwd: string; path: string }>;
  commitFile: Array<{ cwd: string; path: string; message: string }>;
  pushBranch: Array<{ cwd: string; remote: string; branch: string }>;
}

export class InMemoryGit implements GitPort {
  readonly root: string | null;
  readonly remoteUrls: string[];
  readonly remotes: GitRemote[];
  readonly trackedFiles: Set<string>;
  readonly dirtyFiles = new Set<string>();
  currentBranch: string | null;
  branchNames: string[];
  workingTreeClean: boolean;
  commitError: string | null = null;
  fetchError: string | null = null;
  pushError: string | null = null;
  readonly calls: InMemoryGitCalls = {
    getRepositoryRoot: [],
    getRemoteUrls: [],
    getRemotes: [],
    getCurrentBranch: [],
    getBranchNames: [],
    fetchRemote: [],
    isWorkingTreeClean: [],
    isFileTracked: [],
    isFileCommittedClean: [],
    commitFile: [],
    pushBranch: [],
  };

  constructor(root: string | null, remoteUrls: string[], options: InMemoryGitOptions = {}) {
    this.root = root;
    this.remoteUrls = remoteUrls;
    this.remotes =
      options.remotes ??
      remoteUrls.map((url, index) => ({
        name: index === 0 ? "origin" : `remote${index}`,
        fetchUrls: [url],
        pushUrls: [url],
      }));
    this.trackedFiles = new Set(options.trackedFiles ?? []);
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

  async getRemotes(cwd: string): Promise<GitRemote[]> {
    this.calls.getRemotes.push(cwd);
    return this.remotes.map((remote) => ({ ...remote }));
  }

  async getCurrentBranch(cwd: string): Promise<string | null> {
    this.calls.getCurrentBranch.push(cwd);
    return this.currentBranch;
  }

  async getBranchNames(cwd: string, remote?: string): Promise<string[]> {
    this.calls.getBranchNames.push({ cwd, remote: remote ?? null });
    return [...this.branchNames];
  }

  async fetchRemote(cwd: string, remote: string): Promise<void> {
    this.calls.fetchRemote.push({ cwd, remote });
    if (this.fetchError !== null) {
      throw new Error(this.fetchError);
    }
  }

  async isWorkingTreeClean(cwd: string): Promise<boolean> {
    this.calls.isWorkingTreeClean.push(cwd);
    return this.workingTreeClean;
  }

  async isFileTracked(cwd: string, relativePath: string): Promise<boolean> {
    this.calls.isFileTracked.push({ cwd, path: relativePath });
    return this.trackedFiles.has(relativePath);
  }

  async isFileCommittedClean(cwd: string, relativePath: string): Promise<boolean> {
    this.calls.isFileCommittedClean.push({ cwd, path: relativePath });
    return this.trackedFiles.has(relativePath) && !this.dirtyFiles.has(relativePath);
  }

  async commitFile(cwd: string, relativePath: string, message: string): Promise<void> {
    this.calls.commitFile.push({ cwd, path: relativePath, message });
    if (this.commitError !== null) {
      throw new Error(this.commitError);
    }
    this.trackedFiles.add(relativePath);
  }

  async pushBranch(cwd: string, remote: string, branch: string): Promise<void> {
    this.calls.pushBranch.push({ cwd, remote, branch });
    if (this.pushError !== null) {
      throw new Error(this.pushError);
    }
  }
}
