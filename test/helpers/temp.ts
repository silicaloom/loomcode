import { execFile, spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function makeTempDir(prefix = "loomcode-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  return realpath(dir);
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export async function runProcess(
  command: string,
  args: string[],
  cwd: string,
): Promise<ProcessResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { cwd });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const err = error as { code?: number | string; stdout?: string; stderr?: string };
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? "",
    };
  }
}

export async function runProcessWithInput(
  command: string,
  args: string[],
  cwd: string,
  input: string,
  env?: NodeJS.ProcessEnv,
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      ...(env === undefined ? {} : { env }),
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

export async function runGit(args: string[], cwd: string): Promise<ProcessResult> {
  return runProcess("git", args, cwd);
}

export async function initGitRepo(
  dir: string,
  remotes: Record<string, string> = {},
): Promise<void> {
  const init = await runGit(["init", "-q"], dir);
  if (init.code !== 0) {
    throw new Error(`git init failed: ${init.stderr}`);
  }
  for (const [name, url] of Object.entries(remotes)) {
    const added = await runGit(["remote", "add", name, url], dir);
    if (added.code !== 0) {
      throw new Error(`git remote add failed: ${added.stderr}`);
    }
  }
}
