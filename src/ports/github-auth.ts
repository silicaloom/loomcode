import type { GitHubAuthValidation, GitHubGateway } from "./github.ts";

export interface GitHubOAuthCredential {
  type: "oauth";
  methodID?: string;
  refresh?: string;
  access: string;
  expires: number;
  metadata?: Record<string, unknown>;
}

export interface GitHubKeyCredential {
  type: "key";
  key: string;
  metadata?: Record<string, unknown>;
}

export interface GitHubExternalCredential {
  type: "external";
  methodID: string;
  metadata?: Record<string, unknown>;
}

export type GitHubIntegrationCredential =
  GitHubOAuthCredential | GitHubKeyCredential | GitHubExternalCredential;

export type GitHubIntegrationCredentialResult =
  | { status: "none" }
  | { status: "invalid"; reason?: string }
  | { status: "resolved"; credential: GitHubIntegrationCredential };

export interface GitHubIntegrationCredentialProvider {
  resolveActiveCredential(): Promise<GitHubIntegrationCredentialResult>;
}

export type GitHubAuthSource = "github-token" | "opencode-integration" | "gh-cli";

export interface GitHubAuthResolution {
  source: GitHubAuthSource;
  gateway: GitHubGateway;
  auth: GitHubAuthValidation;
}

export interface GitHubRestGatewayFactoryOptions {
  repository: string;
  token: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface GitHubGhGatewayFactoryOptions {
  repository: string;
  ghBinary?: string;
  environment?: Record<string, string | undefined>;
  timeoutMs?: number;
}

export interface GitHubGatewayFactory {
  createRest(options: GitHubRestGatewayFactoryOptions): GitHubGateway;
  createGh(options: GitHubGhGatewayFactoryOptions): GitHubGateway;
}

export interface GitHubAuthResolver {
  resolve(): Promise<GitHubAuthResolution>;
}
