import { execFile } from "node:child_process";
import type {
  AddPullRequestCommentInput,
  CreatePullRequestInput,
  FindOpenPullRequestInput,
  GitHubPort,
  MergePullRequestInput,
  PullRequestRef,
  UpdatePullRequestInput,
} from "../ports/github.ts";

interface GhRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const GH_MAX_BUFFER = 64 * 1024 * 1024;
const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);

function runGh(args: string[], cwd: string, stdin?: string): Promise<GhRunResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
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
    if (stdin !== undefined) {
      child.stdin?.on("error", () => {});
      child.stdin?.end(stdin, "utf8");
    }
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
  isCrossRepository: unknown;
}

function parsePullRequest(value: unknown, repository: string): PullRequestRef {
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
  if (!pullRequestUrlMatchesRepository(entry.url, repository)) {
    throw new Error(`gh returned a pull request URL outside ${repository}: ${entry.url}`);
  }
  if (!pullRequestUrlMatchesRepository(entry.url, repository, entry.number)) {
    throw new Error(
      `gh returned a pull request URL that does not match ${repository}#${entry.number}: ${entry.url}`,
    );
  }
  return { number: entry.number, url: entry.url };
}

function pullRequestUrlMatchesRepository(
  url: string,
  repository: string,
  expectedNumber?: number,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    !GITHUB_HOSTS.has(parsed.hostname.toLowerCase())
  ) {
    return false;
  }
  const segments = parsed.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.length !== 4 || segments[2] !== "pull") {
    return false;
  }
  if (expectedNumber !== undefined && segments[3] !== String(expectedNumber)) {
    return false;
  }
  const actual = `${segments[0] ?? ""}/${segments[1] ?? ""}`;
  return actual.toLowerCase() === repository.toLowerCase();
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
        "--repo",
        input.repository,
        "--head",
        input.head,
        "--base",
        input.base,
        "--state",
        "open",
        "--json",
        "number,url,headRefName,baseRefName,isCrossRepository",
        "--limit",
        "1000",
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
      if (typeof entry.isCrossRepository !== "boolean") {
        throw new Error("gh returned an unexpected pull request shape");
      }
      if (entry.headRefName !== input.head || entry.baseRefName !== input.base) {
        continue;
      }
      if (entry.isCrossRepository) {
        continue;
      }
      matches.push(parsePullRequest(item, input.repository));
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
        "--repo",
        input.repository,
        "--base",
        input.base,
        "--head",
        input.head,
        "--title",
        input.title,
        "--body-file",
        "-",
      ],
      cwd,
      input.body,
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
    if (!pullRequestUrlMatchesRepository(match[1], input.repository, number)) {
      throw new Error(
        `gh pr create returned a pull request URL outside ${input.repository}: ${match[1]}`,
      );
    }
    return { number, url: match[1] };
  }

  async updatePullRequest(cwd: string, input: UpdatePullRequestInput): Promise<void> {
    const result = await runGh(
      [
        "pr",
        "edit",
        String(input.number),
        "--repo",
        input.repository,
        "--title",
        input.title,
        "--body-file",
        "-",
      ],
      cwd,
      input.body,
    );
    if (result.code !== 0) {
      throw new Error(`gh pr edit ${input.number} failed: ${failureDetail(result)}`);
    }
  }

  async mergePullRequest(cwd: string, input: MergePullRequestInput): Promise<void> {
    const result = await runGh(
      [
        "pr",
        "merge",
        String(input.number),
        "--repo",
        input.repository,
        "--merge",
        "--match-head-commit",
        input.expectedHeadOid,
      ],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`gh pr merge ${input.number} failed: ${failureDetail(result)}`);
    }
  }

  async addPullRequestComment(cwd: string, input: AddPullRequestCommentInput): Promise<void> {
    const result = await runGh(
      ["pr", "comment", String(input.number), "--repo", input.repository, "--body-file", "-"],
      cwd,
      input.body,
    );
    if (result.code !== 0) {
      throw new Error(`gh pr comment ${input.number} failed: ${failureDetail(result)}`);
    }
  }
}
