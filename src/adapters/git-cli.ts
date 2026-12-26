import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitPort } from "../ports/git.ts";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 3000;

async function runGit(
  args: readonly string[],
  cwd: string,
): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", [...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      encoding: "utf8",
    });
    return stdout;
  } catch {
    return undefined;
  }
}

export function createGitCliAdapter(): GitPort {
  return {
    async getCurrentBranch(cwd: string): Promise<string | undefined> {
      const stdout = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
      if (stdout === undefined) {
        return undefined;
      }
      const branch = stdout.trim();
      if (branch === "" || branch === "HEAD") {
        return undefined;
      }
      return branch;
    },

    async findRepositoryRoot(cwd: string): Promise<string | undefined> {
      const stdout = await runGit(["rev-parse", "--show-toplevel"], cwd);
      if (stdout === undefined) {
        return undefined;
      }
      const root = stdout.trim();
      return root === "" ? undefined : root;
    },

    async getRemoteUrls(cwd: string): Promise<string[] | undefined> {
      const stdout = await runGit(["remote", "-v"], cwd);
      if (stdout === undefined) {
        return undefined;
      }
      const urls = new Set<string>();
      for (const line of stdout.split("\n")) {
        const tabIndex = line.indexOf("\t");
        if (tabIndex === -1) {
          continue;
        }
        const rawUrl = line
          .slice(tabIndex + 1)
          .trim()
          .replace(/\s+\((?:fetch|push)\)$/, "");
        if (rawUrl.length > 0) {
          urls.add(rawUrl);
        }
      }
      return [...urls];
    },
  };
}
