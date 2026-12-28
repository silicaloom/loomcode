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
}
