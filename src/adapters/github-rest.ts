import { GitHubError } from "../core/errors.ts";
import { redactGitHubSecrets } from "../core/github.ts";
import { GitHubGatewayBase } from "./github-common.ts";

const DEFAULT_API_BASE_URL = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 30_000;

export interface GitHubRestGatewayOptions {
  repository: string;
  token: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function invalidOptions(path: string, message: string): GitHubError {
  return new GitHubError(message, {
    code: "GITHUB_INVALID_REQUEST",
    path,
    nextAction: "Fix the GitHub REST gateway options and retry the operation.",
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
    return "Refresh or replace the GitHub credential, verify write access, and retry.";
  }
  if (status === 403) {
    return "Grant the credential repository write access or check rate limits, then retry.";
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
  return "Inspect the GitHub API error response and retry the operation.";
}

function parseApiBaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw invalidOptions("github.apiBaseUrl", "apiBaseUrl must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw invalidOptions("github.apiBaseUrl", "apiBaseUrl must use http or https");
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw invalidOptions("github.apiBaseUrl", "apiBaseUrl must not include query or hash segments");
  }
  return value.replace(/\/+$/, "");
}

function extractErrorMessage(text: string): string {
  if (text.trim().length === 0) {
    return "GitHub API request failed";
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).message === "string"
    ) {
      const message = (parsed as Record<string, unknown>).message as string;
      if (message.trim().length > 0) {
        return message;
      }
    }
  } catch {
    // Fall back to raw response text below.
  }
  return text.trim().slice(0, 1000);
}

export class GitHubRestGateway extends GitHubGatewayBase {
  readonly #token: string;
  readonly #apiBaseUrl: string;
  readonly #fetchImpl: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: GitHubRestGatewayOptions) {
    super(options.repository);
    if (typeof options.token !== "string" || options.token.trim().length === 0) {
      throw invalidOptions("github.token", "token must be a non-empty string");
    }
    this.#token = options.token.trim();
    this.#apiBaseUrl = parseApiBaseUrl(options.apiBaseUrl ?? DEFAULT_API_BASE_URL);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw invalidOptions("github.timeoutMs", "timeoutMs must be a positive finite number");
    }
    this.#timeoutMs = timeoutMs;
    if (options.fetchImpl !== undefined && typeof options.fetchImpl !== "function") {
      throw invalidOptions("github.fetchImpl", "fetchImpl must be a function");
    }
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  protected async request(
    method: "GET" | "POST" | "PATCH" | "PUT",
    path: string,
    body: unknown | undefined,
    operation: string,
  ): Promise<unknown> {
    const url = `${this.#apiBaseUrl}${path.startsWith("/") ? path : `/${path}`}`;
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${this.#token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "loomcode",
    };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    try {
      const timeoutError = (): GitHubError =>
        new GitHubError(`GitHub ${operation} request timed out after ${this.#timeoutMs}ms`, {
          code: "GITHUB_TIMEOUT",
          path: `github.${operation}`,
          nextAction:
            "Check GitHub connectivity and retry the operation with a longer timeout if needed.",
        });
      const networkError = (error: unknown): GitHubError => {
        const message = error instanceof Error ? error.message : String(error);
        return new GitHubError(
          `GitHub ${operation} network error: ${redactGitHubSecrets(message, [this.#token])}`,
          {
            code: "GITHUB_NETWORK_ERROR",
            path: `github.${operation}`,
            nextAction: "Check network connectivity and GitHub API availability, then retry.",
          },
        );
      };
      let response: Response;
      try {
        response = await this.#fetchImpl(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          throw timeoutError();
        }
        throw networkError(error);
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        if (controller.signal.aborted) {
          throw timeoutError();
        }
        throw networkError(error);
      }
      if (!response.ok) {
        const rawMessage = extractErrorMessage(text);
        const message = redactGitHubSecrets(rawMessage, [this.#token]);
        throw new GitHubError(message, {
          code: errorCodeForStatus(response.status),
          path: `github.${operation}`,
          nextAction: nextActionForStatus(response.status),
          status: response.status,
          context: { status: response.status },
        });
      }
      if (text.trim().length === 0) {
        return {};
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new GitHubError(`GitHub ${operation} returned malformed JSON`, {
          code: "GITHUB_INVALID_RESPONSE",
          path: `github.${operation}`,
          nextAction: "Check the GitHub API response or proxy configuration and retry.",
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
