import type {
  DeveloperAuthorizationProof,
  DeveloperIdentity,
  SignedEnvelope,
} from "../core/evidence.ts";

export interface KeyStorageReference {
  provider: "keychain" | "credential-store" | "in-process-broker";
  reference: string;
}

export interface TrustKeyRecord {
  kind: "developer" | "plugin";
  algorithm: "ed25519";
  publicKeyPem: string;
  createdAt: string;
  rotatedFrom?: string;
  retiredAt?: string;
  revokedAt?: string;
}

export interface TrustConfig {
  version: 1;
  developerIdentity: DeveloperIdentity;
  keys: Record<string, TrustKeyRecord>;
  activeKeys: { developer: string; plugin: string };
  interactiveDeveloperAgents: string[];
  keyStorage: {
    developer: KeyStorageReference;
    plugin: KeyStorageReference;
  };
  worktreeRoot: string;
}

export interface KeyProvider {
  verifyDeveloper(
    domain: string,
    payload: unknown,
    signature: string,
    fingerprint: string,
  ): boolean;
  signDeveloper(
    domain: string,
    payload: unknown,
    proof: DeveloperAuthorizationProof,
  ): Promise<SignedEnvelope<unknown>>;
  signPlugin(domain: string, payload: unknown): Promise<SignedEnvelope<unknown>>;
  verifyPlugin(domain: string, payload: unknown, signature: string, fingerprint: string): boolean;
  authoritativeDeveloperIdentity(): DeveloperIdentity;
  pluginKeyFingerprint(): string;
}
