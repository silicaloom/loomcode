import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitPort } from "../ports/git.ts";

const execFileAsync = promisify(execFile);

export function createGitCliAdapter(): GitPort {
  return {
    async getCurrentBranch(cwd: string): Promise<string | undefined> {
      try {
        const { stdout } = await execFileAsync(
          "git",
          ["rev-parse", "--abbrev-ref", "HEAD"],
          { cwd, timeout: 3000, encoding: "utf8" },
        );
        const branch = stdout.trim();
        if (branch === "" || branch === "HEAD") {
          return undefined;
        }
        return branch;
      } catch {
        return undefined;
      }
    },
  };
}
