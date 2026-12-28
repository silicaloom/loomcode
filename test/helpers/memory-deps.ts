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

  file(path: string): string | undefined {
    return this.files.get(stripTrailingSlash(path));
  }
}

export class InMemoryGit implements GitPort {
  readonly root: string | null;
  readonly remoteUrls: string[];
  readonly calls: { getRepositoryRoot: string[]; getRemoteUrls: string[] };

  constructor(
    root: string | null,
    remoteUrls: string[],
    calls: { getRepositoryRoot: string[]; getRemoteUrls: string[] } = {
      getRepositoryRoot: [],
      getRemoteUrls: [],
    },
  ) {
    this.root = root;
    this.remoteUrls = remoteUrls;
    this.calls = calls;
  }

  async getRepositoryRoot(cwd: string): Promise<string | null> {
    this.calls.getRepositoryRoot.push(cwd);
    return this.root;
  }

  async getRemoteUrls(cwd: string): Promise<string[]> {
    this.calls.getRemoteUrls.push(cwd);
    return [...this.remoteUrls];
  }
}
