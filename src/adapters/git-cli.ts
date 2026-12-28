import { execFile } from "node:child_process";
import type { GitPort } from "../ports/git.ts";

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

function failureDetail(result: GitRunResult): string {
  const stderr = result.stderr.trim();
  return stderr.length > 0 ? stderr : `git exited with code ${result.code}`;
}

export class GitCli implements GitPort {
  async getRepositoryRoot(cwd: string): Promise<string | null> {
    const result = await runGit(["rev-parse", "--show-toplevel"], cwd);
    if (result.code !== 0) {
      return null;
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

  async getCurrentBranch(cwd: string): Promise<string | null> {
    const result = await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
    if (result.code !== 0) {
      return null;
    }
    const branch = result.stdout.trim();
    return branch.length > 0 ? branch : null;
  }

  async getBranchNames(cwd: string): Promise<string[]> {
    const result = await runGit(
      ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"],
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
        const slash = rest.indexOf("/");
        if (slash !== -1) {
          const branch = rest.slice(slash + 1);
          if (branch.length > 0 && branch !== "HEAD") {
            names.add(branch);
          }
        }
      }
    }
    return [...names].sort();
  }

  async isWorkingTreeClean(cwd: string): Promise<boolean> {
    const result = await runGit(["status", "--porcelain"], cwd);
    if (result.code !== 0) {
      throw new Error(`git status failed: ${failureDetail(result)}`);
    }
    return result.stdout.trim().length === 0;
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
