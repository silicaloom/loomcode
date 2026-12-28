import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { GitPort, GitRemote } from "../ports/git.ts";

interface GitRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runGit(args: string[], cwd: string): Promise<GitRunResult> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ code: 0, stdout, stderr });
        return;
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (typeof code === "number") {
        resolve({ code, stdout, stderr });
        return;
      }
      reject(error);
    });
  });
}

async function hasGitMarker(start: string): Promise<boolean> {
  let current = resolve(start);
  for (;;) {
    try {
      await lstat(join(current, ".git"));
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
}

function failureDetail(result: GitRunResult): string {
  const stderr = result.stderr.trim();
  if (stderr.length > 0) {
    return stderr;
  }
  const stdout = result.stdout.trim();
  return stdout.length > 0 ? stdout : `git exited with code ${result.code}`;
}

export class GitCli implements GitPort {
  async getRepositoryRoot(cwd: string): Promise<string | null> {
    const result = await runGit(["rev-parse", "--show-toplevel"], cwd);
    if (result.code !== 0) {
      if (!(await hasGitMarker(cwd))) {
        return null;
      }
      throw new Error(`git rev-parse failed: ${failureDetail(result)}`);
    }
    const root = result.stdout.trim();
    return root.length > 0 ? root : null;
  }

  async getRemoteUrls(cwd: string): Promise<string[]> {
    const result = await runGit(["remote", "-v"], cwd);
    if (result.code !== 0) {
      throw new Error(`git remote -v failed: ${result.stderr.trim()}`);
    }
    const urls = new Set<string>();
    for (const line of result.stdout.split(/\r?\n/)) {
      const match = /^\S+\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
      if (match?.[1] !== undefined) {
        urls.add(match[1]);
      }
    }
    return [...urls];
  }

  async getRemotes(cwd: string): Promise<GitRemote[]> {
    const repo = await runGit(["rev-parse", "--git-dir"], cwd);
    if (repo.code !== 0) {
      throw new Error(`git config failed: ${failureDetail(repo)}`);
    }
    const result = await runGit(
      ["config", "--includes", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"],
      cwd,
    );
    if (result.code === 1 && result.stderr.trim().length === 0) {
      return [];
    }
    if (result.code !== 0) {
      throw new Error(`git config failed: ${failureDetail(result)}`);
    }
    const remotes = new Map<string, { urls: string[]; pushUrls: string[] }>();
    for (const rawLine of result.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      const space = line.indexOf(" ");
      if (space === -1) continue;
      const key = line.slice(0, space);
      const value = line.slice(space + 1).trim();
      const match = /^remote\.(.+)\.(url|pushurl)$/.exec(key);
      if (match === null) continue;
      const name = match[1] as string;
      const entry = remotes.get(name) ?? { urls: [], pushUrls: [] };
      if (match[2] === "url") {
        entry.urls.push(value);
      } else {
        entry.pushUrls.push(value);
      }
      remotes.set(name, entry);
    }
    return [...remotes.entries()].map(([name, configured]) => ({
      name,
      fetchUrls: configured.urls.length > 0 ? configured.urls : configured.pushUrls,
      pushUrls: configured.pushUrls.length > 0 ? configured.pushUrls : configured.urls,
    }));
  }

  async getCurrentBranch(cwd: string): Promise<string | null> {
    const result = await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
    if (result.code !== 0) {
      return null;
    }
    const branch = result.stdout.trim();
    return branch.length > 0 ? branch : null;
  }

  async getBranchNames(cwd: string, remote?: string): Promise<string[]> {
    const remotesRef = remote === undefined ? "refs/remotes" : `refs/remotes/${remote}`;
    const result = await runGit(
      ["for-each-ref", "--format=%(refname)", "refs/heads", remotesRef],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git for-each-ref failed: ${failureDetail(result)}`);
    }
    const names = new Set<string>();
    for (const rawLine of result.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("refs/heads/")) {
        names.add(line.slice("refs/heads/".length));
      } else if (line.startsWith("refs/remotes/")) {
        const rest = line.slice("refs/remotes/".length);
        if (remote !== undefined) {
          const prefix = `${remote}/`;
          if (rest.startsWith(prefix)) {
            const branch = rest.slice(prefix.length);
            if (branch.length > 0 && branch !== "HEAD") {
              names.add(branch);
            }
          }
        } else {
          const slash = rest.indexOf("/");
          if (slash !== -1) {
            const branch = rest.slice(slash + 1);
            if (branch.length > 0 && branch !== "HEAD") {
              names.add(branch);
            }
          }
        }
      }
    }
    return [...names].sort();
  }

  async fetchRemote(cwd: string, remote: string): Promise<void> {
    const result = await runGit(
      ["fetch", "--prune", remote, `+refs/heads/*:refs/remotes/${remote}/*`],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git fetch ${remote} failed: ${failureDetail(result)}`);
    }
  }

  async isWorkingTreeClean(cwd: string): Promise<boolean> {
    const result = await runGit(["status", "--porcelain", "--untracked-files=all"], cwd);
    if (result.code !== 0) {
      throw new Error(`git status failed: ${failureDetail(result)}`);
    }
    return result.stdout.trim().length === 0;
  }

  async isFileTracked(cwd: string, relativePath: string): Promise<boolean> {
    const result = await runGit(["ls-files", "--error-unmatch", "--", relativePath], cwd);
    if (result.code === 0) {
      return true;
    }
    if (result.code === 1) {
      return false;
    }
    throw new Error(`git ls-files failed: ${failureDetail(result)}`);
  }

  async isFileCommittedClean(cwd: string, relativePath: string): Promise<boolean> {
    if (!(await this.isFileTracked(cwd, relativePath))) {
      return false;
    }
    const committed = await runGit(
      ["rev-parse", "--verify", "--quiet", `HEAD:${relativePath}`],
      cwd,
    );
    if (committed.code !== 0) {
      return false;
    }
    const worktree = await runGit(
      ["hash-object", `--path=${relativePath}`, "--", relativePath],
      cwd,
    );
    if (worktree.code !== 0) {
      return false;
    }
    return committed.stdout.trim() === worktree.stdout.trim();
  }

  async commitFile(cwd: string, relativePath: string, message: string): Promise<void> {
    const added = await runGit(["add", "--", relativePath], cwd);
    if (added.code !== 0) {
      throw new Error(`git add ${relativePath} failed: ${failureDetail(added)}`);
    }
    const committed = await runGit(["commit", "-m", message, "--", relativePath], cwd);
    if (committed.code !== 0) {
      const reset = await runGit(["reset", "-q", "HEAD", "--", relativePath], cwd);
      if (reset.code !== 0) {
        await runGit(["rm", "--cached", "-q", "--force", "--", relativePath], cwd);
      }
      throw new Error(`git commit failed: ${failureDetail(committed)}`);
    }
  }

  async pushBranch(cwd: string, remote: string, branch: string): Promise<void> {
    const result = await runGit(["push", remote, branch], cwd);
    if (result.code !== 0) {
      throw new Error(`git push ${remote} ${branch} failed: ${failureDetail(result)}`);
    }
  }
}
