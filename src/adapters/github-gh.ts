import { execFile } from "node:child_process";

import { GitHubError } from "../core/errors.ts";
import { redactGitHubSecrets } from "../core/github.ts";
import { GitHubGatewayBase } from "./github-common.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 16 * 1024 * 1024;

export interface GhCliGatewayOptions {
  repository: string;
  ghBinary?: string;
  environment?: Record<string, string | undefined>;
  timeoutMs?: number;
}

interface GhExecFailure extends Error {
  code?: string | number;
  killed?: boolean;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
}

interface GhExecResult {
  stdout: string;
  stderr: string;
}

function invalidOptions(path: string, message: string): GitHubError {
  return new GitHubError(message, {
    code: "GITHUB_INVALID_REQUEST",
    path,
    nextAction: "Fix the gh CLI gateway options and retry the operation.",
    status: 422,
  });
}

function errorCodeForStatus(status: number): string {
  switch (status) {
    case 401:
      return "GITHUB_AUTH_INVALID";
    case 403:
      return "GITHUB_PERMISSION_DENIED";
    case 404:
      return "GITHUB_NOT_FOUND";
    case 409:
      return "GITHUB_CONFLICT";
    case 422:
      return "GITHUB_INVALID_REQUEST";
    case 429:
      return "GITHUB_RATE_LIMITED";
    default:
      if (status >= 500) {
        return "GITHUB_SERVER_ERROR";
      }
      return "GITHUB_REQUEST_FAILED";
  }
}

function nextActionForStatus(status: number): string {
  if (status === 401) {
    return "Run gh auth login or refresh the configured GitHub credential, then retry.";
  }
  if (status === 403) {
    return "Grant the gh account repository write access or check rate limits, then retry.";
  }
  if (status === 404) {
    return "Verify the repository, branch, pull request, or tag exists and retry.";
  }
  if (status === 409 || status === 422) {
    return "Inspect the GitHub conflict or validation error, reconcile the remote state, and retry.";
  }
  if (status === 429 || status >= 500) {
    return "Wait for GitHub rate limits or service availability to recover, then retry.";
  }
  return "Inspect the gh CLI error output and retry the operation.";
}

function parseHttpStatus(output: string): number | undefined {
  const match = output.match(/\(HTTP (\d{3})\)/) ?? output.match(/\bHTTP[:\s]+(\d{3})\b/);
  if (!match) {
    return undefined;
  }
  const status = Number(match[1]);
  return Number.isInteger(status) ? status : undefined;
}

function environmentSecrets(environment: Record<string, string>): string[] {
  return Object.entries(environment)
    .filter(([key, value]) => /(?:TOKEN|SECRET|KEY)/i.test(key) && value.length > 0)
    .map(([, value]) => value);
}

export class GhCliGateway extends GitHubGatewayBase {
  readonly #ghBinary: string;
  readonly #environment: Record<string, string>;
  readonly #secrets: string[];
  readonly #timeoutMs: number;

  constructor(options: GhCliGatewayOptions) {
    super(options.repository);
    let ghBinary = "gh";
    if (options.ghBinary !== undefined) {
      if (typeof options.ghBinary !== "string") {
        throw invalidOptions("github.ghBinary", "ghBinary must be a non-empty string");
      }
      const trimmed = options.ghBinary.trim();
      if (trimmed.length > 0) {
        ghBinary = trimmed;
      }
    }
    this.#ghBinary = ghBinary;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw invalidOptions("github.timeoutMs", "timeoutMs must be a positive finite number");
    }
    this.#timeoutMs = timeoutMs;
    const sourceEnvironment = options.environment ?? process.env;
    const environment: Record<string, string> = {};
    for (const [key, value] of Object.entries(sourceEnvironment)) {
      if (typeof value === "string") {
        environment[key] = value;
      }
    }
    this.#environment = environment;
    this.#secrets = environmentSecrets(environment);
  }

  #redact(input: string): string {
    return redactGitHubSecrets(input, this.#secrets);
  }

  async #run(args: string[], input?: string): Promise<GhExecResult> {
    return new Promise<GhExecResult>((resolve, reject) => {
      const child = execFile(
        this.#ghBinary,
        args,
        {
          env: this.#environment,
          timeout: this.#timeoutMs,
          maxBuffer: MAX_BUFFER,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          if (error) {
            const failure = error as GhExecFailure;
            failure.stdout = stdout;
            failure.stderr = stderr;
            reject(failure);
            return;
          }
          resolve({ stdout, stderr });
        },
      );
      if (input !== undefined) {
        child.stdin?.end(input);
      } else {
        child.stdin?.end();
      }
    });
  }

  #normalizeExecError(error: unknown, operation: string, authStatus = false): GitHubError {
    const failure = error as GhExecFailure;
    if (failure && typeof failure === "object" && failure.code === "ENOENT") {
      return new GitHubError(`gh CLI binary was not found: ${this.#ghBinary}`, {
        code: "GITHUB_CLI_UNAVAILABLE",
        path: `github.${operation}`,
        nextAction: "Install the GitHub CLI (gh) or configure GITHUB_TOKEN, then retry.",
      });
    }
    if (failure && typeof failure === "object" && failure.killed === true) {
      return new GitHubError(`gh ${operation} timed out after ${this.#timeoutMs}ms`, {
        code: "GITHUB_TIMEOUT",
        path: `github.${operation}`,
        nextAction: "Check GitHub connectivity and retry with a longer timeout if needed.",
      });
    }
    const combined = this.#redact(
      `${failure?.stderr ?? ""}\n${failure?.stdout ?? ""}`.trim() ||
        (error instanceof Error ? error.message : String(error)),
    );
    if (authStatus) {
      return new GitHubError(`gh auth status failed: ${combined}`, {
        code: "GITHUB_AUTH_INVALID",
        path: "github.auth",
        nextAction: "Run gh auth login to authenticate the GitHub CLI, then retry.",
        status: 401,
      });
    }
    const status = parseHttpStatus(combined);
    if (status !== undefined) {
      return new GitHubError(combined, {
        code: errorCodeForStatus(status),
        path: `github.${operation}`,
        nextAction: nextActionForStatus(status),
        status,
        context: { status },
      });
    }
    return new GitHubError(`gh ${operation} failed: ${combined}`, {
      code: "GITHUB_CLI_FAILED",
      path: `github.${operation}`,
      nextAction: "Inspect the gh CLI error output and retry the operation.",
    });
  }

  protected async prepareAuthValidation(): Promise<void> {
    try {
      await this.#run(["auth", "status"]);
    } catch (error) {
      throw this.#normalizeExecError(error, "authStatus", true);
    }
  }

  protected async request(
    method: "GET" | "POST" | "PATCH" | "PUT",
    path: string,
    body: unknown | undefined,
    operation: string,
  ): Promise<unknown> {
    const args = [
      "api",
      "--method",
      method,
      "--header",
      "Accept: application/vnd.github+json",
      path,
    ];
    let input: string | undefined;
    if (body !== undefined) {
      args.push("--input", "-");
      input = JSON.stringify(body);
    }
    let result: GhExecResult;
    try {
      result = await this.#run(args, input);
    } catch (error) {
      throw this.#normalizeExecError(error, operation);
    }
    if (result.stdout.trim().length === 0) {
      return {};
    }
    try {
      return JSON.parse(result.stdout) as unknown;
    } catch {
      throw new GitHubError(`gh ${operation} returned malformed JSON`, {
        code: "GITHUB_INVALID_RESPONSE",
        path: `github.${operation}`,
        nextAction: "Upgrade gh or inspect the CLI output and retry the operation.",
      });
    }
  }
}
