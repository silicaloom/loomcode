import { GitHubError } from "../core/errors.ts";
import { parseGitHubRepository, redactGitHubSecrets } from "../core/github.ts";
import type {
  GitHubAuthResolution,
  GitHubAuthResolver,
  GitHubAuthSource,
  GitHubGatewayFactory,
  GitHubIntegrationCredentialProvider,
} from "../ports/github-auth.ts";
import { GhCliGateway } from "./github-gh.ts";
import { GitHubRestGateway } from "./github-rest.ts";

export interface GitHubAuthResolverOptions {
  repository: string;
  environment?: Record<string, string | undefined>;
  integration?: GitHubIntegrationCredentialProvider;
  ghBinary?: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  gatewayFactory?: GitHubGatewayFactory;
  now?: () => number;
}

function defaultGatewayFactory(): GitHubGatewayFactory {
  return {
    createRest(options) {
      return new GitHubRestGateway(options);
    },
    createGh(options) {
      return new GhCliGateway(options);
    },
  };
}

function authFailure(message: string, secrets: readonly (string | undefined)[]): GitHubError {
  return new GitHubError(redactGitHubSecrets(message, secrets), {
    code: "GITHUB_AUTH_INVALID",
    path: "github.auth",
    nextAction:
      "Verify the configured GitHub token, OpenCode GitHub integration credential, or gh CLI login, then retry.",
    status: 401,
  });
}

function environmentSecrets(environment: Record<string, string | undefined>): string[] {
  return Object.entries(environment)
    .filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" &&
        entry[1].length > 0 &&
        /(?:TOKEN|SECRET|KEY)/i.test(entry[0]),
    )
    .map(([, value]) => value);
}

export class DefaultGitHubAuthResolver implements GitHubAuthResolver {
  readonly #repository: string;
  readonly #environment: Record<string, string | undefined>;
  readonly #integration?: GitHubIntegrationCredentialProvider;
  readonly #ghBinary?: string;
  readonly #apiBaseUrl?: string;
  readonly #fetchImpl?: typeof fetch;
  readonly #timeoutMs?: number;
  readonly #gatewayFactory: GitHubGatewayFactory;
  readonly #now: () => number;
  readonly #environmentSecrets: string[];

  constructor(options: GitHubAuthResolverOptions) {
    parseGitHubRepository(options.repository);
    this.#repository = options.repository;
    this.#environment = options.environment ?? process.env;
    this.#integration = options.integration;
    this.#ghBinary = options.ghBinary;
    this.#apiBaseUrl = options.apiBaseUrl;
    this.#fetchImpl = options.fetchImpl;
    this.#timeoutMs = options.timeoutMs;
    this.#gatewayFactory = options.gatewayFactory ?? defaultGatewayFactory();
    this.#now = options.now ?? (() => Date.now());
    this.#environmentSecrets = environmentSecrets(this.#environment);
  }

  async resolve(): Promise<GitHubAuthResolution> {
    const rawToken = this.#environment.GITHUB_TOKEN;
    if (typeof rawToken === "string" && rawToken.trim().length > 0) {
      const token = rawToken.trim();
      return this.#resolveRest("github-token", token, [token, rawToken]);
    }

    if (this.#integration) {
      let result;
      try {
        result = await this.#integration.resolveActiveCredential();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw authFailure(
          `OpenCode GitHub integration credential resolution failed: ${message}`,
          this.#environmentSecrets,
        );
      }
      if (!result || typeof result !== "object") {
        throw authFailure(
          "OpenCode GitHub integration credential provider returned an invalid result",
          this.#environmentSecrets,
        );
      }
      if (result.status === "invalid") {
        const reason =
          typeof result.reason === "string" && result.reason.trim().length > 0
            ? `: ${result.reason}`
            : "";
        throw authFailure(
          `OpenCode GitHub integration credential is invalid${reason}`,
          this.#environmentSecrets,
        );
      }
      if (result.status === "resolved") {
        const credential = result.credential;
        if (!credential || typeof credential !== "object") {
          throw authFailure(
            "OpenCode GitHub integration credential is malformed",
            this.#environmentSecrets,
          );
        }
        if (credential.type === "external") {
          return this.#resolveGh();
        }
        if (credential.type === "oauth") {
          if (typeof credential.access !== "string" || credential.access.trim().length === 0) {
            throw authFailure(
              "OpenCode GitHub integration oauth credential has no access token",
              this.#environmentSecrets,
            );
          }
          if (typeof credential.expires !== "number" || !Number.isFinite(credential.expires)) {
            throw authFailure(
              "OpenCode GitHub integration oauth credential has an invalid expiry",
              this.#environmentSecrets,
            );
          }
          if (credential.expires <= this.#now()) {
            throw authFailure("OpenCode GitHub integration oauth credential is expired", [
              credential.access,
              credential.refresh,
              ...this.#environmentSecrets,
            ]);
          }
          const token = credential.access.trim();
          return this.#resolveRest("opencode-integration", token, [
            token,
            credential.access,
            credential.refresh,
            ...this.#environmentSecrets,
          ]);
        }
        if (credential.type === "key") {
          if (typeof credential.key !== "string" || credential.key.trim().length === 0) {
            throw authFailure(
              "OpenCode GitHub integration key credential is empty",
              this.#environmentSecrets,
            );
          }
          const token = credential.key.trim();
          return this.#resolveRest("opencode-integration", token, [
            token,
            credential.key,
            ...this.#environmentSecrets,
          ]);
        }
        throw authFailure(
          `OpenCode GitHub integration credential type is unsupported: ${String((credential as { type?: unknown }).type)}`,
          this.#environmentSecrets,
        );
      }
      if (result.status !== "none") {
        throw authFailure(
          "OpenCode GitHub integration credential provider returned an unknown status",
          this.#environmentSecrets,
        );
      }
    }

    return this.#resolveGh();
  }

  async #resolveRest(
    source: GitHubAuthSource,
    token: string,
    secrets: readonly (string | undefined)[],
  ): Promise<GitHubAuthResolution> {
    try {
      const gateway = this.#gatewayFactory.createRest({
        repository: this.#repository,
        token,
        ...(this.#apiBaseUrl !== undefined ? { apiBaseUrl: this.#apiBaseUrl } : {}),
        ...(this.#fetchImpl !== undefined ? { fetchImpl: this.#fetchImpl } : {}),
        ...(this.#timeoutMs !== undefined ? { timeoutMs: this.#timeoutMs } : {}),
      });
      const auth = await gateway.validateAuth();
      return { source, gateway, auth };
    } catch (error) {
      throw this.#normalizeAuthError(error, secrets);
    }
  }

  async #resolveGh(): Promise<GitHubAuthResolution> {
    try {
      const gateway = this.#gatewayFactory.createGh({
        repository: this.#repository,
        ...(this.#ghBinary !== undefined ? { ghBinary: this.#ghBinary } : {}),
        environment: this.#environment,
        ...(this.#timeoutMs !== undefined ? { timeoutMs: this.#timeoutMs } : {}),
      });
      const auth = await gateway.validateAuth();
      return { source: "gh-cli", gateway, auth };
    } catch (error) {
      throw this.#normalizeAuthError(error, this.#environmentSecrets);
    }
  }

  #normalizeAuthError(error: unknown, secrets: readonly (string | undefined)[]): GitHubError {
    if (error instanceof GitHubError) {
      const message = redactGitHubSecrets(error.message, secrets);
      if (
        error.code === "GITHUB_PERMISSION_DENIED" ||
        error.code === "GITHUB_AUTH_INVALID" ||
        error.code === "GITHUB_CLI_UNAVAILABLE" ||
        error.code === "GITHUB_TIMEOUT"
      ) {
        return new GitHubError(message, {
          code: error.code,
          path: error.path,
          nextAction: error.nextAction,
          ...(error.status !== undefined ? { status: error.status } : {}),
        });
      }
      return authFailure(message, secrets);
    }
    const message = error instanceof Error ? error.message : String(error);
    return authFailure(message, secrets);
  }
}
