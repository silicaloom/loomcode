import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadCoreModule } from "./fixtures.ts";

export const SHA_A = "a".repeat(64);
export const SHA_B = "b".repeat(64);
export const SHA_C = "c".repeat(64);
export const SHA_D = "d".repeat(64);
export const GIT_A = "1".repeat(40);
export const GIT_B = "2".repeat(40);
export const GIT_C = "3".repeat(40);
export const GIT_D = "4".repeat(40);
export const FP = "f".repeat(64);
export const NONCE = "0123456789abcdef0123456789abcdef";
export const ISSUED_AT = "2026-12-19T09:59:00.000Z";
export const EXPIRES_AT = "2026-12-19T10:04:00.000Z";
export const CONFIRMED_AT = "2026-12-19T09:59:30.000Z";
export const NOW = "2026-12-19T10:00:00.000Z";

export interface CleanupContext {
  after(fn: () => unknown): void;
}

export interface DecisionTarget {
  kind: string;
  [key: string]: unknown;
}

export interface DeveloperIdentity {
  id: string;
  keyFingerprint: string;
}

export interface SignedEnvelope<T = unknown> {
  version: 1;
  domain: string;
  signer: { kind: string; fingerprint: string };
  payload: T;
  signature: string;
}

export interface DeveloperAuthorizationProof {
  proofId: string;
  purpose: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  target: DecisionTarget;
  session: Record<string, unknown>;
  origin: string;
  confirmation: Record<string, unknown>;
  developerIdentity: DeveloperIdentity;
  proofSignature: string;
  toolCallId?: unknown;
}

export interface ProofValidationContext {
  now: string | Date;
  purpose: string;
  expectedTarget: DecisionTarget;
  authoritativeDeveloperIdentity: DeveloperIdentity;
  interactiveDeveloperAgents: string[];
  orchestrationSessionIds: string[];
  adapterSessionMetadata: Record<string, unknown> | null;
  pluginFingerprint: string;
  verifyPluginSignature(
    domain: string,
    payload: unknown,
    signature: string,
    fingerprint: string,
  ): boolean;
}

export interface ProofValidationResult {
  proof: DeveloperAuthorizationProof;
  proofWithoutSignature: Record<string, unknown>;
  proofDigest: string;
  domain: string;
}

export interface EvidenceModule {
  DOMAINS: Record<string, string>;
  SIGNING_DOMAINS: string[];
  canonicalJson(value: unknown): string;
  sha256Hex(value: string | Uint8Array): string;
  signaturePreimage(
    domain: string,
    signer: { kind: string; fingerprint: string },
    payload: unknown,
  ): string;
  computeTargetDigest(target: DecisionTarget): string;
  computeProofDigest(proofWithoutSignature: unknown): string;
  validateSignedEnvelope(envelope: unknown, options?: Record<string, unknown>): unknown;
  verifySignedEnvelope(
    envelope: unknown,
    verifier: (domain: string, payload: unknown, signature: string, fingerprint: string) => boolean,
    options?: Record<string, unknown>,
  ): unknown;
  validateDeveloperAuthorizationProof(
    proof: unknown,
    context: ProofValidationContext,
  ): ProofValidationResult;
  validateApprovalPayload(value: unknown): Record<string, unknown>;
  validateAcceptancePayload(value: unknown): Record<string, unknown>;
  validateTagPayload(value: unknown): Record<string, unknown>;
  validateTagAnnotation(value: unknown): Record<string, unknown>;
  validateVerificationPayload(value: unknown): Record<string, unknown>;
}

export interface GeneratedKeyPair {
  publicKeyPem: string;
  fingerprint: string;
}

export interface CredentialStorePort {
  generateKeyPair(reference: string): Promise<GeneratedKeyPair>;
  importPrivateKey(reference: string, privateKeyPem: string): Promise<GeneratedKeyPair>;
  loadPrivateKey(reference: string): Promise<string | null>;
  deleteKey(reference: string): Promise<void>;
  hasKey?(reference: string): Promise<boolean>;
}

export interface CredentialStoreModule {
  InMemoryCredentialStore: new () => CredentialStorePort;
  publicKeyFingerprint(publicKeyPem: string): string;
}

export interface TrustKeyRecord {
  kind: string;
  algorithm: string;
  publicKeyPem: string;
  createdAt: string;
  rotatedFrom?: string;
  retiredAt?: string;
  revokedAt?: string;
}

export interface TrustConfig {
  version: number;
  developerIdentity: DeveloperIdentity;
  keys: Record<string, TrustKeyRecord>;
  activeKeys: { developer: string; plugin: string };
  interactiveDeveloperAgents: string[];
  keyStorage: {
    developer: { provider: string; reference: string };
    plugin: { provider: string; reference: string };
  };
  worktreeRoot: string;
}

export interface ProtectedKeyProvider {
  trustConfig(): TrustConfig;
  signPlugin(domain: string, payload: unknown): Promise<SignedEnvelope>;
  verifyPlugin(domain: string, payload: unknown, signature: string, fingerprint: string): boolean;
  signDeveloper(
    domain: string,
    payload: unknown,
    proof: DeveloperAuthorizationProof,
  ): Promise<SignedEnvelope>;
  verifyDeveloper(
    domain: string,
    payload: unknown,
    signature: string,
    fingerprint: string,
  ): boolean;
  authoritativeDeveloperIdentity(): DeveloperIdentity;
  pluginKeyFingerprint(): string;
  provisionDeveloperKey(input: { id: string; privateKeyPem?: string }): Promise<TrustConfig>;
  rotatePluginKey(): Promise<TrustConfig>;
  rotateDeveloperKey(): Promise<TrustConfig>;
  retireKey(fingerprint: string): Promise<TrustConfig>;
  revokeKey(fingerprint: string): Promise<TrustConfig>;
}

export interface ProtectedKeysModule {
  ProtectedKeyProvider: {
    initialize(options: Record<string, unknown>): Promise<ProtectedKeyProvider>;
    open(options: Record<string, unknown>): Promise<ProtectedKeyProvider>;
  };
  validateTrustConfig(raw: unknown): TrustConfig;
  readTrustConfig(path: string): Promise<TrustConfig>;
  writeTrustConfig(path: string, config: TrustConfig): Promise<void>;
}

export interface NonceStore {
  consume(nonce: string, record: Record<string, unknown>): Promise<boolean>;
  has(nonce: string): Promise<boolean>;
  list(): Promise<Record<string, Record<string, unknown>>>;
}

export interface NonceStoreModule {
  FileNonceStore: new (options: Record<string, unknown>) => NonceStore;
  validateAndConsumeDeveloperProof(
    proof: unknown,
    context: ProofValidationContext,
    store: NonceStore,
  ): Promise<ProofValidationResult>;
}

export interface KeyModules {
  evidence: EvidenceModule;
  credentialStore: CredentialStoreModule;
  protectedKeys: ProtectedKeysModule;
  nonceStore: NonceStoreModule;
}

export async function loadEvidenceModule(): Promise<EvidenceModule> {
  return loadCoreModule<EvidenceModule>("src/core/evidence.ts");
}

export async function loadKeyModules(): Promise<KeyModules> {
  const [evidence, credentialStore, protectedKeys, nonceStore] = await Promise.all([
    loadEvidenceModule(),
    loadCoreModule<CredentialStoreModule>("src/adapters/credential-store.ts"),
    loadCoreModule<ProtectedKeysModule>("src/adapters/protected-keys.ts"),
    loadCoreModule<NonceStoreModule>("src/adapters/nonce-store.ts"),
  ]);
  return { evidence, credentialStore, protectedKeys, nonceStore };
}

export async function makeTempDir(
  t: CleanupContext,
  prefix = "loomcode-task-002-",
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

export interface TestProviderSetup {
  provider: ProtectedKeyProvider;
  store: CredentialStorePort;
  nonceStore: NonceStore;
  trustConfigPath: string;
  worktreeRoot: string;
  options: Record<string, unknown>;
}

export async function initializeTestProvider(
  modules: KeyModules,
  dir: string,
  overrides: Record<string, unknown> = {},
): Promise<TestProviderSetup> {
  const store = new modules.credentialStore.InMemoryCredentialStore();
  const trustConfigPath = join(dir, "home/.config/opencode/loomcode/trust.json");
  const worktreeRoot = join(dir, "worktrees");
  const nonceStore =
    (overrides.nonceStore as NonceStore | undefined) ??
    new modules.nonceStore.FileNonceStore({
      filePath: join(dir, "home/.local/share/opencode/loomcode/nonces/loomcode-test.json"),
      now: () => new Date(NOW),
    });
  const options: Record<string, unknown> = {
    trustConfigPath,
    credentialStore: store,
    nonceStore,
    projectId: "loomcode-test",
    developerIdentityId: "codingpotato",
    worktreeRoot,
    now: () => new Date(NOW),
    ...overrides,
  };
  const provider = await modules.protectedKeys.ProtectedKeyProvider.initialize(options);
  return { provider, store, nonceStore, trustConfigPath, worktreeRoot, options };
}

export function approvalTarget(): DecisionTarget {
  return {
    kind: "approval",
    artifact: ".loom/requirements/requirements.md",
    documentId: "requirements",
    revision: 5,
    contentSha256: SHA_A,
  };
}

export function acceptanceTarget(): DecisionTarget {
  return {
    kind: "acceptance",
    version: "v0.1.0",
    candidateTreeSha: GIT_A,
    releaseBranchHead: GIT_B,
  };
}

export interface ProofOptions {
  target?: DecisionTarget;
  session?: Record<string, unknown>;
  proofId?: string;
  nonce?: string;
  issuedAt?: string;
  expiresAt?: string;
  confirmation?: Record<string, unknown>;
  developerIdentity?: DeveloperIdentity;
  origin?: string;
  purpose?: string;
  signDomain?: string;
  extra?: Record<string, unknown>;
}

export interface BuiltProof {
  proof: DeveloperAuthorizationProof;
  proofWithoutSignature: Record<string, unknown>;
  proofDigest: string;
  domain: string;
}

async function buildProof(
  evidence: EvidenceModule,
  provider: ProtectedKeyProvider,
  base: {
    purpose: "approval" | "acceptance";
    domain: string;
    target: DecisionTarget;
    session: Record<string, unknown>;
    confirmationMethod: string;
    proofId: string;
  },
  options: ProofOptions,
): Promise<BuiltProof> {
  const target = options.target ?? base.target;
  const nonce = options.nonce ?? NONCE;
  const confirmation: Record<string, unknown> = {
    method: base.confirmationMethod,
    confirmed: true,
    confirmedAt: CONFIRMED_AT,
    nonce,
    targetDigest: evidence.computeTargetDigest(target),
    ...options.confirmation,
  };
  const proofWithoutSignature: Record<string, unknown> = {
    proofId: options.proofId ?? base.proofId,
    purpose: options.purpose ?? base.purpose,
    nonce,
    issuedAt: options.issuedAt ?? ISSUED_AT,
    expiresAt: options.expiresAt ?? EXPIRES_AT,
    target,
    session: options.session ?? base.session,
    origin: options.origin ?? "interactive-command",
    confirmation,
    developerIdentity: options.developerIdentity ?? provider.authoritativeDeveloperIdentity(),
    ...options.extra,
  };
  const envelope = await provider.signPlugin(
    options.signDomain ?? base.domain,
    proofWithoutSignature,
  );
  const proof = {
    ...proofWithoutSignature,
    proofSignature: envelope.signature,
  } as DeveloperAuthorizationProof;
  return {
    proof,
    proofWithoutSignature,
    proofDigest: evidence.computeProofDigest(proofWithoutSignature),
    domain: base.domain,
  };
}

export async function makeApprovalProof(
  evidence: EvidenceModule,
  provider: ProtectedKeyProvider,
  options: ProofOptions = {},
): Promise<BuiltProof> {
  return buildProof(
    evidence,
    provider,
    {
      purpose: "approval",
      domain: evidence.DOMAINS.developerApproval,
      target: approvalTarget(),
      session: {
        sessionID: "ses_dev",
        agent: "build",
        origin: "interactive-tui",
        metadataInteractive: true,
      },
      confirmationMethod: "permission-assert",
      proofId: "proof-1",
    },
    options,
  );
}

export async function makeAcceptanceProof(
  evidence: EvidenceModule,
  provider: ProtectedKeyProvider,
  options: ProofOptions = {},
): Promise<BuiltProof> {
  return buildProof(
    evidence,
    provider,
    {
      purpose: "acceptance",
      domain: evidence.DOMAINS.developerAcceptance,
      target: acceptanceTarget(),
      session: {
        sessionID: "ses_dev_cli",
        agent: "plan",
        origin: "interactive-cli",
        metadataInteractive: true,
      },
      confirmationMethod: "form",
      proofId: "proof-2",
    },
    options,
  );
}

export function approvalPayloadFor(
  proof: DeveloperAuthorizationProof,
  proofDigest: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const target = proof.target;
  return {
    artifact: target.artifact,
    documentId: target.documentId,
    revision: target.revision,
    contentSha256: target.contentSha256,
    commitSha: GIT_A,
    baseCommitSha: GIT_B,
    prNumber: 5,
    approver: { ...proof.developerIdentity },
    proofId: proof.proofId,
    nonce: proof.nonce,
    proofDigest,
    approvedAt: "2026-12-19T10:00:01.000Z",
    ...overrides,
  };
}

export function acceptancePayloadFor(
  proof: DeveloperAuthorizationProof,
  proofDigest: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const target = proof.target;
  return {
    version: target.version,
    candidateTreeSha: target.candidateTreeSha,
    releaseBranchHead: target.releaseBranchHead,
    baseCommitSha: GIT_B,
    approver: { ...proof.developerIdentity },
    proofId: proof.proofId,
    nonce: proof.nonce,
    proofDigest,
    acceptedAt: "2026-12-19T10:05:01.000Z",
    scenarios: [{ id: "US-01", result: "passed" }],
    prNumber: 12,
    ...overrides,
  };
}

export function proofContextFor(
  evidence: EvidenceModule,
  proof: DeveloperAuthorizationProof,
  overrides: Partial<ProofValidationContext> = {},
): ProofValidationContext {
  return {
    now: NOW,
    purpose: proof.purpose,
    expectedTarget: proof.target,
    authoritativeDeveloperIdentity: proof.developerIdentity,
    interactiveDeveloperAgents: ["build", "plan"],
    orchestrationSessionIds: [],
    adapterSessionMetadata: { ...proof.session },
    pluginFingerprint: FP,
    verifyPluginSignature: () => true,
    ...overrides,
    // Keep the evidence module parameter in the signature for callers that need it.
    ...(evidence ? {} : {}),
  };
}

export function defaultInteractiveCallbacks(): {
  adapterSessionMetadata: (sessionID: string) => Record<string, unknown> | null;
  orchestrationSessionIds: () => string[];
} {
  return {
    adapterSessionMetadata: (sessionID: string) => {
      if (sessionID === "ses_dev") {
        return {
          sessionID,
          agent: "build",
          origin: "interactive-tui",
          metadataInteractive: true,
        };
      }
      if (sessionID === "ses_dev_cli") {
        return {
          sessionID,
          agent: "plan",
          origin: "interactive-cli",
          metadataInteractive: true,
        };
      }
      return null;
    },
    orchestrationSessionIds: () => [],
  };
}
