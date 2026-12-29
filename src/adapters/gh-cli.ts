import { execFile } from "node:child_process";
import type {
  CreatePullRequestInput,
  FindOpenPullRequestInput,
  GitHubPort,
  PullRequestRef,
} from "../ports/github.ts";

interface GhRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const GH_MAX_BUFFER = 64 * 1024 * 1024;

function runGh(args: string[], cwd: string): Promise<GhRunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "gh",
      args,
      { cwd, encoding: "utf8", maxBuffer: GH_MAX_BUFFER },
      (error, stdout, stderr) => {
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
      },
    );
  });
}

function failureDetail(result: GhRunResult): string {
  const stderr = result.stderr.trim();
  if (stderr.length > 0) {
    return stderr;
  }
  const stdout = result.stdout.trim();
  return stdout.length > 0 ? stdout : `gh exited with code ${result.code}`;
}

interface ListedPullRequest {
  number: unknown;
  url: unknown;
  headRefName: unknown;
  baseRefName: unknown;
}

function parsePullRequest(value: unknown): PullRequestRef {
  if (typeof value !== "object" || value === null) {
    throw new Error("gh returned an unexpected pull request shape");
  }
  const entry = value as ListedPullRequest;
  if (
    typeof entry.number !== "number" ||
    !Number.isInteger(entry.number) ||
    entry.number <= 0 ||
    typeof entry.url !== "string" ||
    entry.url.length === 0
  ) {
    throw new Error("gh returned an unexpected pull request shape");
  }
  return { number: entry.number, url: entry.url };
}

export class GhCli implements GitHubPort {
  async findOpenPullRequest(
    cwd: string,
    input: FindOpenPullRequestInput,
  ): Promise<PullRequestRef | null> {
    const result = await runGh(
      [
        "pr",
        "list",
        "--head",
        input.head,
        "--base",
        input.base,
        "--state",
        "open",
        "--json",
        "number,url,headRefName,baseRefName",
        "--limit",
        "100",
      ],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`gh pr list failed: ${failureDetail(result)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout);
    } catch (error) {
      throw new Error(
        `gh pr list returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!Array.isArray(parsed)) {
      throw new Error("gh pr list returned an unexpected payload");
    }
    const matches: PullRequestRef[] = [];
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) {
        throw new Error("gh returned an unexpected pull request shape");
      }
      const entry = item as ListedPullRequest;
      if (entry.headRefName !== input.head || entry.baseRefName !== input.base) {
        continue;
      }
      matches.push(parsePullRequest(item));
    }
    if (matches.length > 1) {
      throw new Error(
        `Multiple open pull requests found for ${input.head} -> ${input.base}; refusing to choose one.`,
      );
    }
    return matches[0] ?? null;
  }

  async createPullRequest(cwd: string, input: CreatePullRequestInput): Promise<PullRequestRef> {
    const result = await runGh(
      [
        "pr",
        "create",
        "--base",
        input.base,
        "--head",
        input.head,
        "--title",
        input.title,
        "--body",
        input.body,
      ],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`gh pr create failed: ${failureDetail(result)}`);
    }
    const match = /(https?:\/\/\S+\/pull\/(\d+))/.exec(result.stdout);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error(`gh pr create returned an unexpected URL: ${result.stdout.trim()}`);
    }
    const number = Number(match[2]);
    if (!Number.isInteger(number) || number <= 0) {
      throw new Error(`gh pr create returned an unexpected pull request number: ${match[2]}`);
    }
    return { number, url: match[1] };
  }

  async mergePullRequest(cwd: string, number: number, expectedHeadOid: string): Promise<void> {
    const result = await runGh(
      ["pr", "merge", String(number), "--merge", "--match-head-commit", expectedHeadOid],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`gh pr merge ${number} failed: ${failureDetail(result)}`);
    }
  }
}
