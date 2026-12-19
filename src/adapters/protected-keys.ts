import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import { EvidenceError, KeyError } from "../core/errors.ts";
import {
  DOMAINS,
  SIGNING_DOMAINS,
  signaturePreimage,
  validateAcceptancePayload,
  validateApprovalPayload,
  validateDeveloperAuthorizationProof,
  type DecisionTarget,
  type DeveloperAuthorizationProof,
  type DeveloperIdentity,
  type SignedEnvelope,
} from "../core/evidence.ts";
import type { CredentialStorePort } from "../ports/credential-store.ts";
import type { KeyProvider, TrustConfig, TrustKeyRecord } from "../ports/keys.ts";
import type { NonceStorePort } from "../ports/nonce-store.ts";
import { publicKeyFingerprint } from "./credential-store.ts";

const SIGNING_DOMAIN_SET = new Set(SIGNING_DOMAINS);
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const STORAGE_PROVIDERS = new Set(["keychain", "credential-store", "in-process-broker"]);
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface ProtectedKeyProviderOptions {
  trustConfigPath: string;
  credentialStore: CredentialStorePort;
  nonceStore?: NonceStorePort;
  now?: () => Date;
  orchestrationSessionIds?: () => string[] | Promise<string[]>;
  adapterSessionMetadata?: (
    sessionID: string,
  ) => Record<string, unknown> | null | Promise<Record<string, unknown> | null>;
}

export interface InitializeProtectedKeyOptions extends ProtectedKeyProviderOptions {
  projectId: string;
  developerIdentityId: string;
  developerPrivateKeyPem?: string;
  interactiveDeveloperAgents?: string[];
  worktreeRoot: string;
  pluginReference?: string;
  developerReference?: string;
  keyStorageProvider?: "keychain" | "credential-store" | "in-process-broker";
  createdAt?: string;
}

function trustFail(path: string, message: string): never {
  throw new KeyError(`${path}: ${message}`, {
    code: "KEY_INVALID",
    path,
    nextAction:
      "Fix the local trust config at ~/.config/opencode/loomcode/trust.json or re-provision the local keys.",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function expectTrustRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    trustFail(path, "must be an object");
  }
  return value;
}

function expectTrustExactKeys(
  value: Record<string, unknown>,
  path: string,
  required: string[],
  optional: string[] = [],
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      trustFail(path, `unknown field ${key}`);
    }
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      trustFail(`${path}.${key}`, `missing required field ${key}`);
    }
  }
}

function expectTrustString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    trustFail(path, "must be a non-empty string");
  }
  return value;
}

function expectTrustSha256(value: unknown, path: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    trustFail(path, "must be a 64-character lowercase SHA-256 hex digest");
  }
  return value;
}

function expectTrustTimestamp(value: unknown, path: string): string {
  if (typeof value !== "string" || !ISO_TIMESTAMP_PATTERN.test(value)) {
    trustFail(path, "must be an ISO-8601 UTC timestamp");
  }
  if (Number.isNaN(Date.parse(value))) {
    trustFail(path, "must be a valid ISO-8601 UTC timestamp");
  }
  return value;
}

function expectStorageReference(value: unknown, path: string): void {
  const reference = expectTrustRecord(value, path);
  expectTrustExactKeys(reference, path, ["provider", "reference"]);
  if (typeof reference.provider !== "string" || !STORAGE_PROVIDERS.has(reference.provider)) {
    trustFail(`${path}.provider`, "must be keychain, credential-store, or in-process-broker");
  }
  expectTrustString(reference.reference, `${path}.reference`);
}

export function validateTrustConfig(raw: unknown): TrustConfig {
  const trust = expectTrustRecord(raw, "trust");
  expectTrustExactKeys(trust, "trust", [
    "version",
    "developerIdentity",
    "keys",
    "activeKeys",
    "interactiveDeveloperAgents",
    "keyStorage",
    "worktreeRoot",
  ]);
  if (trust.version !== 1) {
    trustFail("trust.version", "must be 1");
  }
  const developerIdentity = expectTrustRecord(trust.developerIdentity, "trust.developerIdentity");
  expectTrustExactKeys(developerIdentity, "trust.developerIdentity", ["id", "keyFingerprint"]);
  expectTrustString(developerIdentity.id, "trust.developerIdentity.id");
  expectTrustSha256(developerIdentity.keyFingerprint, "trust.developerIdentity.keyFingerprint");

  const keys = expectTrustRecord(trust.keys, "trust.keys");
  for (const [fingerprint, rawRecord] of Object.entries(keys)) {
    const path = `trust.keys.${fingerprint}`;
    expectTrustSha256(fingerprint, path);
    const record = expectTrustRecord(rawRecord, path);
    expectTrustExactKeys(
      record,
      path,
      ["kind", "algorithm", "publicKeyPem", "createdAt"],
      ["rotatedFrom", "retiredAt", "revokedAt"],
    );
    if (record.kind !== "developer" && record.kind !== "plugin") {
      trustFail(`${path}.kind`, "must be developer or plugin");
    }
    if (record.algorithm !== "ed25519") {
      trustFail(`${path}.algorithm`, "must be ed25519");
    }
    const publicKeyPem = expectTrustString(record.publicKeyPem, `${path}.publicKeyPem`);
    let computedFingerprint: string;
    try {
      computedFingerprint = publicKeyFingerprint(publicKeyPem);
    } catch (error) {
      if (error instanceof KeyError) {
        trustFail(`${path}.publicKeyPem`, error.message);
      }
      throw error;
    }
    if (computedFingerprint !== fingerprint) {
      trustFail(
        path,
        `key fingerprint mismatch: pinned fingerprint does not match public key (${computedFingerprint})`,
      );
    }
    expectTrustTimestamp(record.createdAt, `${path}.createdAt`);
    if (record.rotatedFrom !== undefined) {
      const rotatedFrom = expectTrustSha256(record.rotatedFrom, `${path}.rotatedFrom`);
      if (rotatedFrom === fingerprint) {
        trustFail(`${path}.rotatedFrom`, "must not reference the same key fingerprint");
      }
      if (!Object.prototype.hasOwnProperty.call(keys, rotatedFrom)) {
        trustFail(`${path}.rotatedFrom`, "must reference an existing key fingerprint");
      }
    }
    if (record.retiredAt !== undefined) {
      expectTrustTimestamp(record.retiredAt, `${path}.retiredAt`);
    }
    if (record.revokedAt !== undefined) {
      expectTrustTimestamp(record.revokedAt, `${path}.revokedAt`);
    }
  }

  const activeKeys = expectTrustRecord(trust.activeKeys, "trust.activeKeys");
  expectTrustExactKeys(activeKeys, "trust.activeKeys", ["developer", "plugin"]);
  const activeDeveloper = expectTrustSha256(activeKeys.developer, "trust.activeKeys.developer");
  const activePlugin = expectTrustSha256(activeKeys.plugin, "trust.activeKeys.plugin");
  const developerKey = keys[activeDeveloper];
  if (!isRecord(developerKey)) {
    trustFail("trust.activeKeys.developer", "active developer key is missing from keys");
  }
  if (developerKey.kind !== "developer") {
    trustFail("trust.activeKeys.developer", "active developer key must reference a developer key");
  }
  const pluginKey = keys[activePlugin];
  if (!isRecord(pluginKey)) {
    trustFail("trust.activeKeys.plugin", "active plugin key is missing from keys");
  }
  if (pluginKey.kind !== "plugin") {
    trustFail("trust.activeKeys.plugin", "active plugin key must reference a plugin key");
  }
  if (developerIdentity.keyFingerprint !== activeDeveloper) {
    trustFail(
      "trust.developerIdentity.keyFingerprint",
      "developer identity keyFingerprint must match active developer key",
    );
  }

  if (!Array.isArray(trust.interactiveDeveloperAgents)) {
    trustFail("trust.interactiveDeveloperAgents", "must be an array of agent names");
  }
  if (trust.interactiveDeveloperAgents.length === 0) {
    trustFail("trust.interactiveDeveloperAgents", "must be a non-empty array of agent names");
  }
  for (let index = 0; index < trust.interactiveDeveloperAgents.length; index += 1) {
    const agent = expectTrustString(
      trust.interactiveDeveloperAgents[index],
      `trust.interactiveDeveloperAgents[${index}]`,
    );
    if (agent.startsWith("loom-")) {
      trustFail(
        `trust.interactiveDeveloperAgents[${index}]`,
        "must not include loom-* agent roles",
      );
    }
  }

  const keyStorage = expectTrustRecord(trust.keyStorage, "trust.keyStorage");
  expectTrustExactKeys(keyStorage, "trust.keyStorage", ["developer", "plugin"]);
  expectStorageReference(keyStorage.developer, "trust.keyStorage.developer");
  expectStorageReference(keyStorage.plugin, "trust.keyStorage.plugin");
  const developerStorage = keyStorage.developer as { provider: string; reference: string };
  const pluginStorage = keyStorage.plugin as { provider: string; reference: string };
  if (
    developerStorage.provider === pluginStorage.provider &&
    developerStorage.reference === pluginStorage.reference
  ) {
    trustFail(
      "trust.keyStorage",
      "developer and plugin keys must not share the same credential storage reference",
    );
  }
  expectTrustString(trust.worktreeRoot, "trust.worktreeRoot");

  return trust as unknown as TrustConfig;
}

export async function readTrustConfig(path: string): Promise<TrustConfig> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new KeyError(`Local trust config is missing at ${path}`, {
        code: "KEY_MISSING",
        path: "trustConfigPath",
        nextAction:
          "Initialize local trust config with /loom-init or provision local developer and plugin keys.",
      });
    }
    throw new KeyError(`Unable to read local trust config at ${path}`, {
      code: "KEY_INVALID",
      path: "trustConfigPath",
      nextAction: "Verify local trust config path permissions and contents.",
    });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new KeyError(`Local trust config at ${path} is not valid JSON`, {
      code: "KEY_INVALID",
      path: "trustConfigPath",
      nextAction:
        "Restore or re-provision the local trust config; do not commit it to the repository.",
    });
  }
  return validateTrustConfig(raw);
}

export async function writeTrustConfig(path: string, config: TrustConfig): Promise<void> {
  validateTrustConfig(config);
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = join(
    directory,
    `.trust-${process.pid}-${randomBytes(8).toString("hex")}.tmp`,
  );
  const text = `${JSON.stringify(config, null, 2)}\n`;
  const handle = await open(temporaryPath, "wx", 0o600);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close();
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await handle.close();
  await rename(temporaryPath, path);
}

function expectBaseOptions(options: ProtectedKeyProviderOptions): void {
  if (!isRecord(options)) {
    throw new KeyError("ProtectedKeyProvider options must be an object", {
      code: "KEY_INVALID",
      path: "options",
      nextAction: "Provide trustConfigPath and credentialStore to load local trust keys.",
    });
  }
  if (typeof options.trustConfigPath !== "string" || options.trustConfigPath.length === 0) {
    throw new KeyError("trustConfigPath must be a non-empty path", {
      code: "KEY_INVALID",
      path: "options.trustConfigPath",
      nextAction: "Provide the local trust config path outside the repository.",
    });
  }
  if (
    typeof options.credentialStore !== "object" ||
    options.credentialStore === null ||
    typeof options.credentialStore.loadPrivateKey !== "function"
  ) {
    throw new KeyError("credentialStore must implement CredentialStorePort", {
      code: "KEY_INVALID",
      path: "options.credentialStore",
      nextAction: "Provide the OS credential store or in-process signing broker adapter.",
    });
  }
  if (options.now !== undefined && typeof options.now !== "function") {
    throw new KeyError("now must be a clock function", {
      code: "KEY_INVALID",
      path: "options.now",
      nextAction: "Provide a clock function returning the current Date.",
    });
  }
  if (
    options.orchestrationSessionIds !== undefined &&
    typeof options.orchestrationSessionIds !== "function"
  ) {
    throw new KeyError("orchestrationSessionIds must be a function", {
      code: "KEY_INVALID",
      path: "options.orchestrationSessionIds",
      nextAction: "Provide a callback returning tracked orchestration session IDs.",
    });
  }
  if (
    options.adapterSessionMetadata !== undefined &&
    typeof options.adapterSessionMetadata !== "function"
  ) {
    throw new KeyError("adapterSessionMetadata must be a function", {
      code: "KEY_INVALID",
      path: "options.adapterSessionMetadata",
      nextAction: "Provide an adapter callback returning verified interactive session metadata.",
    });
  }
  if (
    options.nonceStore !== undefined &&
    (typeof options.nonceStore !== "object" ||
      options.nonceStore === null ||
      typeof options.nonceStore.consume !== "function")
  ) {
    throw new KeyError("nonceStore must implement NonceStorePort", {
      code: "KEY_INVALID",
      path: "options.nonceStore",
      nextAction: "Provide the durable single-use nonce store for developer proof consumption.",
    });
  }
}

function privateKeyPublicFingerprint(privateKeyPem: string): string {
  if (
    typeof privateKeyPem !== "string" ||
    !privateKeyPem.includes("-----BEGIN PRIVATE KEY-----") ||
    privateKeyPem.includes("PUBLIC KEY")
  ) {
    throw new KeyError("Stored private key is invalid", {
      code: "KEY_INVALID",
      path: "credential-store.privateKey",
      nextAction:
        "Re-provision the key pair in the OS credential store or in-process signing broker.",
    });
  }
  let publicKeyPem: string;
  try {
    const privateKey = createPrivateKey(privateKeyPem);
    if (privateKey.asymmetricKeyType !== "ed25519") {
      throw new KeyError("Stored private key must be Ed25519", {
        code: "KEY_INVALID",
        path: "credential-store.privateKey",
        nextAction:
          "Re-provision the key pair with an Ed25519 key in the OS credential store or in-process signing broker.",
      });
    }
    const publicKey = createPublicKey(privateKey);
    publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  } catch (error) {
    if (error instanceof KeyError) {
      throw error;
    }
    throw new KeyError("Stored private key is invalid", {
      code: "KEY_INVALID",
      path: "credential-store.privateKey",
      nextAction:
        "Re-provision the key pair in the OS credential store or in-process signing broker.",
    });
  }
  return publicKeyFingerprint(publicKeyPem);
}

export class ProtectedKeyProvider implements KeyProvider {
  readonly #trustConfigPath: string;
  readonly #credentialStore: CredentialStorePort;
  readonly #nonceStore?: NonceStorePort;
  readonly #now: () => Date;
  readonly #orchestrationSessionIds?: () => string[] | Promise<string[]>;
  readonly #adapterSessionMetadata?: (
    sessionID: string,
  ) => Record<string, unknown> | null | Promise<Record<string, unknown> | null>;
  readonly #privateKeys = new Map<string, KeyObject>();
  #trust: TrustConfig;

  private constructor(
    options: ProtectedKeyProviderOptions,
    trust: TrustConfig,
    privateKeys: Map<string, KeyObject>,
  ) {
    this.#trustConfigPath = options.trustConfigPath;
    this.#credentialStore = options.credentialStore;
    this.#nonceStore = options.nonceStore;
    this.#now = options.now ?? (() => new Date());
    this.#orchestrationSessionIds = options.orchestrationSessionIds;
    this.#adapterSessionMetadata = options.adapterSessionMetadata;
    this.#trust = trust;
    for (const [fingerprint, key] of privateKeys) {
      this.#privateKeys.set(fingerprint, key);
    }
  }

  static async initialize(options: InitializeProtectedKeyOptions): Promise<ProtectedKeyProvider> {
    expectBaseOptions(options);
    if (!isRecord(options)) {
      throw new KeyError("ProtectedKeyProvider options must be an object", {
        code: "KEY_INVALID",
        path: "options",
        nextAction: "Provide initialization options.",
      });
    }
    const projectId = expectTrustString(options.projectId, "options.projectId");
    const developerIdentityId = expectTrustString(
      options.developerIdentityId,
      "options.developerIdentityId",
    );
    const worktreeRoot = expectTrustString(options.worktreeRoot, "options.worktreeRoot");
    const provider =
      options.keyStorageProvider === undefined ? "in-process-broker" : options.keyStorageProvider;
    if (!STORAGE_PROVIDERS.has(provider)) {
      throw new KeyError("keyStorageProvider must be a supported credential storage provider", {
        code: "KEY_INVALID",
        path: "options.keyStorageProvider",
        nextAction: "Use keychain, credential-store, or in-process-broker.",
      });
    }
    const now = options.now ?? (() => new Date());
    const createdAt = options.createdAt ?? now().toISOString();
    expectTrustTimestamp(createdAt, "options.createdAt");
    const interactiveAgents = options.interactiveDeveloperAgents ?? ["build", "plan"];
    if (!Array.isArray(interactiveAgents) || interactiveAgents.length === 0) {
      throw new KeyError("interactiveDeveloperAgents must be a non-empty array", {
        code: "KEY_INVALID",
        path: "options.interactiveDeveloperAgents",
        nextAction: "Provide explicit interactive developer agent names such as build and plan.",
      });
    }
    for (let index = 0; index < interactiveAgents.length; index += 1) {
      const agent = expectTrustString(
        interactiveAgents[index],
        `options.interactiveDeveloperAgents[${index}]`,
      );
      if (agent.startsWith("loom-")) {
        throw new KeyError("interactiveDeveloperAgents must not include loom-* roles", {
          code: "KEY_INVALID",
          path: `options.interactiveDeveloperAgents[${index}]`,
          nextAction: "Allowlist only interactive developer agents, never plugin role agents.",
        });
      }
    }
    const pluginReference = options.pluginReference ?? `loomcode:${projectId}:plugin`;
    const developerReference = options.developerReference ?? `loomcode:${projectId}:developer`;
    expectTrustString(pluginReference, "options.pluginReference");
    expectTrustString(developerReference, "options.developerReference");

    try {
      await readFile(options.trustConfigPath, "utf8");
      throw new KeyError(`Local trust config already exists at ${options.trustConfigPath}`, {
        code: "KEY_ALREADY_INITIALIZED",
        path: "trustConfigPath",
        nextAction:
          "Open the existing local trust config or rotate/provision keys instead of re-initializing.",
      });
    } catch (error) {
      if (error instanceof KeyError) {
        throw error;
      }
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new KeyError("Unable to check local trust config path", {
          code: "KEY_INVALID",
          path: "trustConfigPath",
          nextAction: "Verify the local trust config path and permissions.",
        });
      }
    }

    const pluginPair = await options.credentialStore.generateKeyPair(pluginReference);
    const developerPair =
      options.developerPrivateKeyPem === undefined
        ? await options.credentialStore.generateKeyPair(developerReference)
        : await options.credentialStore.importPrivateKey(
            developerReference,
            options.developerPrivateKeyPem,
          );
    if (pluginPair.fingerprint === developerPair.fingerprint) {
      throw new KeyError("Plugin and developer keys must be distinct", {
        code: "KEY_INVALID",
        path: "options.developerPrivateKeyPem",
        nextAction: "Use separate Ed25519 key pairs for plugin evidence and developer decisions.",
      });
    }
    const trust: TrustConfig = {
      version: 1,
      developerIdentity: {
        id: developerIdentityId,
        keyFingerprint: developerPair.fingerprint,
      },
      keys: {
        [pluginPair.fingerprint]: {
          kind: "plugin",
          algorithm: "ed25519",
          publicKeyPem: pluginPair.publicKeyPem,
          createdAt,
        },
        [developerPair.fingerprint]: {
          kind: "developer",
          algorithm: "ed25519",
          publicKeyPem: developerPair.publicKeyPem,
          createdAt,
        },
      },
      activeKeys: {
        developer: developerPair.fingerprint,
        plugin: pluginPair.fingerprint,
      },
      interactiveDeveloperAgents: interactiveAgents,
      keyStorage: {
        developer: { provider, reference: developerReference },
        plugin: { provider, reference: pluginReference },
      },
      worktreeRoot,
    };
    await writeTrustConfig(options.trustConfigPath, trust);
    return ProtectedKeyProvider.open(options);
  }

  static async open(options: ProtectedKeyProviderOptions): Promise<ProtectedKeyProvider> {
    expectBaseOptions(options);
    const trust = await readTrustConfig(options.trustConfigPath);
    const pluginRecord = trust.keys[trust.activeKeys.plugin];
    const developerRecord = trust.keys[trust.activeKeys.developer];
    if (!pluginRecord || pluginRecord.kind !== "plugin") {
      throw new KeyError("Active plugin key record is missing or invalid", {
        code: "KEY_MISSING",
        path: "trust.activeKeys.plugin",
        nextAction: "Re-provision or rotate the plugin evidence key in local trust config.",
      });
    }
    if (!developerRecord || developerRecord.kind !== "developer") {
      throw new KeyError("Active developer key record is missing or invalid", {
        code: "KEY_MISSING",
        path: "trust.activeKeys.developer",
        nextAction: "Re-provision the developer key in local trust config.",
      });
    }
    if (pluginRecord.revokedAt !== undefined) {
      throw new KeyError("Active plugin key is revoked", {
        code: "KEY_REVOKED",
        path: `trust.keys.${trust.activeKeys.plugin}`,
        nextAction: "Rotate or provision a new plugin evidence key before signing evidence.",
      });
    }
    if (developerRecord.revokedAt !== undefined) {
      throw new KeyError("Active developer key is revoked", {
        code: "KEY_REVOKED",
        path: `trust.keys.${trust.activeKeys.developer}`,
        nextAction: "Provision a new developer key before signing approvals or acceptance.",
      });
    }
    if (pluginRecord.retiredAt !== undefined || developerRecord.retiredAt !== undefined) {
      throw new KeyError("Active key is retired", {
        code: "KEY_RETIRED",
        path: "trust.activeKeys",
        nextAction: "Rotate or provision an active key before signing evidence.",
      });
    }
    const privateKeys = new Map<string, KeyObject>();
    const loadActive = async (
      kind: "plugin" | "developer",
      fingerprint: string,
      record: TrustKeyRecord,
    ): Promise<void> => {
      const reference = trust.keyStorage[kind].reference;
      const privateKeyPem = await options.credentialStore.loadPrivateKey(reference);
      if (privateKeyPem === null) {
        throw new KeyError(`Active ${kind} private key is missing from credential store`, {
          code: "KEY_MISSING",
          path: `trust.keyStorage.${kind}.reference`,
          nextAction: `Provision the missing ${kind} key through the OS credential store or in-process signing broker, or rotate the ${kind} key.`,
        });
      }
      const derivedFingerprint = privateKeyPublicFingerprint(privateKeyPem);
      if (derivedFingerprint !== fingerprint) {
        throw new KeyError(
          `Stored ${kind} private key does not match the pinned ${kind} public key fingerprint`,
          {
            code: "KEY_MISMATCH",
            path: `trust.keys.${fingerprint}`,
            nextAction: `Restore the pinned ${kind} private key or rotate/provision the ${kind} key.`,
          },
        );
      }
      try {
        privateKeys.set(fingerprint, createPrivateKey(privateKeyPem));
      } catch {
        throw new KeyError(`Stored ${kind} private key is invalid`, {
          code: "KEY_INVALID",
          path: `trust.keys.${fingerprint}`,
          nextAction: `Re-provision the ${kind} key in the OS credential store or in-process signing broker.`,
        });
      }
      // Verify the private key also matches the pinned public key bytes.
      const pinnedPublic = createPublicKey(record.publicKeyPem);
      const derivedPublic = createPublicKey(privateKeys.get(fingerprint) as KeyObject);
      const pinnedDer = pinnedPublic.export({ type: "spki", format: "der" });
      const derivedDer = derivedPublic.export({ type: "spki", format: "der" });
      if (!Buffer.from(pinnedDer).equals(Buffer.from(derivedDer))) {
        throw new KeyError(`Stored ${kind} private key does not match the pinned public key`, {
          code: "KEY_MISMATCH",
          path: `trust.keys.${fingerprint}`,
          nextAction: `Restore the pinned ${kind} private key or rotate/provision the ${kind} key.`,
        });
      }
    };
    await loadActive("plugin", trust.activeKeys.plugin, pluginRecord);
    await loadActive("developer", trust.activeKeys.developer, developerRecord);
    return new ProtectedKeyProvider(options, trust, privateKeys);
  }

  trustConfig(): TrustConfig {
    return structuredClone(this.#trust);
  }

  pluginKeyFingerprint(): string {
    return this.#trust.activeKeys.plugin;
  }

  authoritativeDeveloperIdentity(): DeveloperIdentity {
    const record = this.#trust.keys[this.#trust.activeKeys.developer];
    if (!record || record.kind !== "developer") {
      throw new KeyError("Authoritative developer key is missing", {
        code: "KEY_MISSING",
        path: "trust.activeKeys.developer",
        nextAction: "Provision the developer key and authoritative identity in local trust config.",
      });
    }
    if (record.revokedAt !== undefined) {
      throw new KeyError("Authoritative developer key is revoked", {
        code: "KEY_REVOKED",
        path: `trust.keys.${this.#trust.activeKeys.developer}`,
        nextAction: "Provision a new developer key before recording approvals or acceptance.",
      });
    }
    return { ...this.#trust.developerIdentity };
  }

  async signPlugin(domain: string, payload: unknown): Promise<SignedEnvelope<unknown>> {
    if (!SIGNING_DOMAIN_SET.has(domain)) {
      throw new KeyError(`Unsupported signing domain ${domain}`, {
        code: "KEY_INVALID",
        path: "domain",
        nextAction: "Use one of the eight architecture-approved loomcode signing domains.",
      });
    }
    const fingerprint = this.#trust.activeKeys.plugin;
    const record = this.#trust.keys[fingerprint];
    if (!record || record.kind !== "plugin") {
      throw new KeyError("Active plugin key is missing", {
        code: "KEY_MISSING",
        path: "trust.activeKeys.plugin",
        nextAction: "Provision or rotate the plugin evidence key in local trust config.",
      });
    }
    if (record.revokedAt !== undefined) {
      throw new KeyError("Active plugin key is revoked", {
        code: "KEY_REVOKED",
        path: `trust.keys.${fingerprint}`,
        nextAction: "Rotate or provision a new plugin evidence key before signing evidence.",
      });
    }
    if (record.retiredAt !== undefined) {
      throw new KeyError("Active plugin key is retired", {
        code: "KEY_RETIRED",
        path: `trust.keys.${fingerprint}`,
        nextAction: "Rotate or provision a new active plugin evidence key.",
      });
    }
    const privateKey = this.#privateKeys.get(fingerprint);
    if (!privateKey) {
      throw new KeyError("Active plugin private key is not loaded", {
        code: "KEY_MISSING",
        path: "trust.keyStorage.plugin.reference",
        nextAction:
          "Reload the provider with the plugin private key present in the credential store.",
      });
    }
    const signer = { kind: "plugin" as const, fingerprint };
    const preimage = signaturePreimage(domain, signer, payload);
    const signature = sign(null, Buffer.from(preimage, "utf8"), privateKey).toString("base64");
    return { version: 1, domain, signer, payload, signature };
  }

  verifyPlugin(domain: string, payload: unknown, signature: string, fingerprint: string): boolean {
    if (
      !SIGNING_DOMAIN_SET.has(domain) ||
      typeof signature !== "string" ||
      signature.length === 0 ||
      signature.length % 4 !== 0 ||
      !BASE64_PATTERN.test(signature) ||
      typeof fingerprint !== "string"
    ) {
      return false;
    }
    const record = this.#trust.keys[fingerprint];
    if (!record || record.kind !== "plugin" || record.revokedAt !== undefined) {
      return false;
    }
    try {
      const publicKey = createPublicKey(record.publicKeyPem);
      const preimage = signaturePreimage(domain, { kind: "plugin", fingerprint }, payload);
      return verify(
        null,
        Buffer.from(preimage, "utf8"),
        publicKey,
        Buffer.from(signature, "base64"),
      );
    } catch {
      return false;
    }
  }

  verifyDeveloper(
    domain: string,
    payload: unknown,
    signature: string,
    fingerprint: string,
  ): boolean {
    if (
      (domain !== DOMAINS.developerApproval && domain !== DOMAINS.developerAcceptance) ||
      typeof signature !== "string" ||
      signature.length === 0 ||
      signature.length % 4 !== 0 ||
      !BASE64_PATTERN.test(signature) ||
      typeof fingerprint !== "string"
    ) {
      return false;
    }
    const record = this.#trust.keys[fingerprint];
    if (!record || record.kind !== "developer" || record.revokedAt !== undefined) {
      return false;
    }
    try {
      const publicKey = createPublicKey(record.publicKeyPem);
      const preimage = signaturePreimage(domain, { kind: "developer", fingerprint }, payload);
      return verify(
        null,
        Buffer.from(preimage, "utf8"),
        publicKey,
        Buffer.from(signature, "base64"),
      );
    } catch {
      return false;
    }
  }

  async signDeveloper(
    domain: string,
    payload: unknown,
    proof: DeveloperAuthorizationProof,
  ): Promise<SignedEnvelope<unknown>> {
    if (domain !== DOMAINS.developerApproval && domain !== DOMAINS.developerAcceptance) {
      throw new KeyError(`Domain ${domain} is not a developer decision domain`, {
        code: "KEY_INVALID",
        path: "domain",
        nextAction:
          "Sign developer decisions only with loomcode/developer-approval/v1 or loomcode/developer-acceptance/v1.",
      });
    }
    const purpose = domain === DOMAINS.developerApproval ? "approval" : "acceptance";
    const fingerprint = this.#trust.activeKeys.developer;
    const record = this.#trust.keys[fingerprint];
    if (!record || record.kind !== "developer") {
      throw new KeyError("Active developer key is missing", {
        code: "KEY_MISSING",
        path: "trust.activeKeys.developer",
        nextAction: "Provision the developer key in local trust config.",
      });
    }
    if (record.revokedAt !== undefined) {
      throw new KeyError("Active developer key is revoked", {
        code: "KEY_REVOKED",
        path: `trust.keys.${fingerprint}`,
        nextAction: "Provision a new developer key before signing approvals or acceptance.",
      });
    }
    if (record.retiredAt !== undefined) {
      throw new KeyError("Active developer key is retired", {
        code: "KEY_RETIRED",
        path: `trust.keys.${fingerprint}`,
        nextAction: "Provision a new active developer key.",
      });
    }
    const privateKey = this.#privateKeys.get(fingerprint);
    if (!privateKey) {
      throw new KeyError("Active developer private key is not loaded", {
        code: "KEY_MISSING",
        path: "trust.keyStorage.developer.reference",
        nextAction:
          "Reload the provider with the developer private key present in the credential store.",
      });
    }
    if (!this.#adapterSessionMetadata) {
      throw new KeyError(
        "adapterSessionMetadata callback is required to verify interactive session metadata before signing developer evidence",
        {
          code: "KEY_INVALID",
          path: "options.adapterSessionMetadata",
          nextAction:
            "Open ProtectedKeyProvider with an adapterSessionMetadata callback that resolves verified interactive session metadata.",
        },
      );
    }
    if (!this.#orchestrationSessionIds) {
      throw new KeyError(
        "orchestrationSessionIds callback is required to reject orchestrated sessions before signing developer evidence",
        {
          code: "KEY_INVALID",
          path: "options.orchestrationSessionIds",
          nextAction:
            "Open ProtectedKeyProvider with an orchestrationSessionIds callback backed by the durable session registry.",
        },
      );
    }
    if (!this.#nonceStore) {
      throw new KeyError(
        "nonceStore is required to enforce single-use developer proofs before signing evidence",
        {
          code: "KEY_INVALID",
          path: "options.nonceStore",
          nextAction:
            "Open ProtectedKeyProvider with a durable NonceStorePort so each developer proof nonce is consumed once.",
        },
      );
    }
    const proofRecord = isRecord(proof) ? proof : null;
    const rawTarget =
      proofRecord && isRecord(proofRecord.target)
        ? (proofRecord.target as unknown as DecisionTarget)
        : undefined;
    const rawSession = proofRecord && isRecord(proofRecord.session) ? proofRecord.session : null;
    const sessionID =
      rawSession && typeof rawSession.sessionID === "string" ? rawSession.sessionID : null;
    const metadata = sessionID === null ? null : await this.#adapterSessionMetadata(sessionID);
    const orchestrationIds = await this.#orchestrationSessionIds();
    const validated = validateDeveloperAuthorizationProof(proof, {
      now: this.#now().toISOString(),
      purpose,
      expectedTarget: rawTarget as DecisionTarget,
      authoritativeDeveloperIdentity: this.#trust.developerIdentity,
      interactiveDeveloperAgents: this.#trust.interactiveDeveloperAgents,
      orchestrationSessionIds: orchestrationIds,
      adapterSessionMetadata: metadata,
      pluginFingerprint: this.#trust.activeKeys.plugin,
      verifyPluginSignature: (verifyDomain, verifyPayload, signature, keyFingerprint) =>
        this.verifyPlugin(verifyDomain, verifyPayload, signature, keyFingerprint),
    });

    if (purpose === "approval") {
      const approval = validateApprovalPayload(payload);
      const approver = approval.approver as DeveloperIdentity;
      if (
        approver.id !== this.#trust.developerIdentity.id ||
        approver.keyFingerprint !== this.#trust.developerIdentity.keyFingerprint
      ) {
        throw new EvidenceError(
          "$.approval.approver: must match authoritative developer identity from local trust config",
          "$.approval.approver",
          "Use the authoritative developer identity and active developer key fingerprint from local trust config.",
        );
      }
      if (approval.proofId !== validated.proof.proofId) {
        throw new EvidenceError(
          "$.approval.proofId: must match proofId from the developer authorization proof",
          "$.approval.proofId",
          "Bind the verified proofId into the signed approval payload.",
        );
      }
      if (approval.nonce !== validated.proof.nonce) {
        throw new EvidenceError(
          "$.approval.nonce: must match nonce from the developer authorization proof",
          "$.approval.nonce",
          "Bind the verified single-use nonce into the signed approval payload.",
        );
      }
      if (approval.proofDigest !== validated.proofDigest) {
        throw new EvidenceError(
          "$.approval.proofDigest: must match SHA-256 digest of the proof without signature",
          "$.approval.proofDigest",
          "Bind the verified proofDigest into the signed approval payload.",
        );
      }
      const target = validated.proof.target;
      if (target.kind !== "approval") {
        throw new EvidenceError(
          "$.proof.target: approval proof target kind must be approval",
          "$.proof.target",
          "Provide an approval decision target matching the approval payload.",
        );
      }
      if (
        approval.artifact !== target.artifact ||
        approval.documentId !== target.documentId ||
        approval.revision !== target.revision ||
        approval.contentSha256 !== target.contentSha256
      ) {
        throw new EvidenceError(
          "$.approval.artifact: approval payload artifact fields must match proof target",
          "$.approval.artifact",
          "Ensure the approval payload binds the same artifact, document, revision, and content hash as the proof target.",
        );
      }
    } else {
      const acceptance = validateAcceptancePayload(payload);
      const approver = acceptance.approver as DeveloperIdentity;
      if (
        approver.id !== this.#trust.developerIdentity.id ||
        approver.keyFingerprint !== this.#trust.developerIdentity.keyFingerprint
      ) {
        throw new EvidenceError(
          "$.acceptance.approver: must match authoritative developer identity from local trust config",
          "$.acceptance.approver",
          "Use the authoritative developer identity and active developer key fingerprint from local trust config.",
        );
      }
      if (acceptance.proofId !== validated.proof.proofId) {
        throw new EvidenceError(
          "$.acceptance.proofId: must match proofId from the developer authorization proof",
          "$.acceptance.proofId",
          "Bind the verified proofId into the signed acceptance payload.",
        );
      }
      if (acceptance.nonce !== validated.proof.nonce) {
        throw new EvidenceError(
          "$.acceptance.nonce: must match nonce from the developer authorization proof",
          "$.acceptance.nonce",
          "Bind the verified single-use nonce into the signed acceptance payload.",
        );
      }
      if (acceptance.proofDigest !== validated.proofDigest) {
        throw new EvidenceError(
          "$.acceptance.proofDigest: must match SHA-256 digest of the proof without signature",
          "$.acceptance.proofDigest",
          "Bind the verified proofDigest into the signed acceptance payload.",
        );
      }
      const target = validated.proof.target;
      if (target.kind !== "acceptance") {
        throw new EvidenceError(
          "$.proof.target: acceptance proof target kind must be acceptance",
          "$.proof.target",
          "Provide an acceptance decision target matching the acceptance payload.",
        );
      }
      if (
        acceptance.version !== target.version ||
        acceptance.candidateTreeSha !== target.candidateTreeSha ||
        acceptance.releaseBranchHead !== target.releaseBranchHead
      ) {
        throw new EvidenceError(
          "$.acceptance.version: acceptance payload target fields must match proof target",
          "$.acceptance.version",
          "Ensure the acceptance payload binds the same version, candidate tree, and release branch head as the proof target.",
        );
      }
    }

    const consumed = await this.#nonceStore.consume(validated.proof.nonce, {
      proofId: validated.proof.proofId,
      purpose: validated.proof.purpose,
      expiresAt: validated.proof.expiresAt,
    });
    if (!consumed) {
      throw new EvidenceError(
        "$.proof.nonce: developer authorization proof nonce has already been used (replay rejected)",
        "$.proof.nonce",
        "Request a fresh interactive developer confirmation to create a new proof and nonce.",
      );
    }

    const signer = { kind: "developer" as const, fingerprint };
    const preimage = signaturePreimage(domain, signer, payload);
    const signature = sign(null, Buffer.from(preimage, "utf8"), privateKey).toString("base64");
    return { version: 1, domain, signer, payload, signature };
  }

  async provisionDeveloperKey(input: { id: string; privateKeyPem?: string }): Promise<TrustConfig> {
    if (!isRecord(input) || typeof input.id !== "string" || input.id.length === 0) {
      throw new KeyError("Developer identity id must be a non-empty string", {
        code: "KEY_INVALID",
        path: "developerIdentity.id",
        nextAction: "Provide a non-empty authoritative developer identity id.",
      });
    }
    if (input.privateKeyPem !== undefined && typeof input.privateKeyPem !== "string") {
      throw new KeyError("privateKeyPem must be a PEM string", {
        code: "KEY_INVALID",
        path: "developerPrivateKeyPem",
        nextAction: "Provide a valid Ed25519 private key PEM or omit it to generate a new key.",
      });
    }
    const reference = this.#trust.keyStorage.developer.reference;
    const pair =
      input.privateKeyPem === undefined
        ? await this.#credentialStore.generateKeyPair(reference)
        : await this.#credentialStore.importPrivateKey(reference, input.privateKeyPem);
    const nowIso = this.#now().toISOString();
    const oldFingerprint = this.#trust.activeKeys.developer;
    const nextTrust = structuredClone(this.#trust);
    if (pair.fingerprint !== oldFingerprint) {
      const oldRecord = nextTrust.keys[oldFingerprint];
      if (oldRecord && oldRecord.retiredAt === undefined) {
        oldRecord.retiredAt = nowIso;
      }
      nextTrust.keys[pair.fingerprint] = {
        kind: "developer",
        algorithm: "ed25519",
        publicKeyPem: pair.publicKeyPem,
        createdAt: nowIso,
        rotatedFrom: oldFingerprint,
      };
    } else {
      const existing = nextTrust.keys[pair.fingerprint];
      if (!existing) {
        nextTrust.keys[pair.fingerprint] = {
          kind: "developer",
          algorithm: "ed25519",
          publicKeyPem: pair.publicKeyPem,
          createdAt: nowIso,
        };
      }
    }
    nextTrust.activeKeys.developer = pair.fingerprint;
    nextTrust.developerIdentity = { id: input.id, keyFingerprint: pair.fingerprint };
    await writeTrustConfig(this.#trustConfigPath, nextTrust);
    this.#trust = nextTrust;
    await this.#reloadPrivateKey("developer", pair.fingerprint);
    if (oldFingerprint !== pair.fingerprint) {
      this.#privateKeys.delete(oldFingerprint);
    }
    return structuredClone(this.#trust);
  }

  async rotateDeveloperKey(): Promise<TrustConfig> {
    const reference = this.#trust.keyStorage.developer.reference;
    const pair = await this.#credentialStore.generateKeyPair(reference);
    const nowIso = this.#now().toISOString();
    const oldFingerprint = this.#trust.activeKeys.developer;
    const nextTrust = structuredClone(this.#trust);
    const oldRecord = nextTrust.keys[oldFingerprint];
    if (oldRecord && oldRecord.retiredAt === undefined) {
      oldRecord.retiredAt = nowIso;
    }
    nextTrust.keys[pair.fingerprint] = {
      kind: "developer",
      algorithm: "ed25519",
      publicKeyPem: pair.publicKeyPem,
      createdAt: nowIso,
      rotatedFrom: oldFingerprint,
    };
    nextTrust.activeKeys.developer = pair.fingerprint;
    nextTrust.developerIdentity = {
      id: nextTrust.developerIdentity.id,
      keyFingerprint: pair.fingerprint,
    };
    await writeTrustConfig(this.#trustConfigPath, nextTrust);
    this.#trust = nextTrust;
    await this.#reloadPrivateKey("developer", pair.fingerprint);
    if (oldFingerprint !== pair.fingerprint) {
      this.#privateKeys.delete(oldFingerprint);
    }
    return structuredClone(this.#trust);
  }

  async rotatePluginKey(): Promise<TrustConfig> {
    const reference = this.#trust.keyStorage.plugin.reference;
    const pair = await this.#credentialStore.generateKeyPair(reference);
    const nowIso = this.#now().toISOString();
    const oldFingerprint = this.#trust.activeKeys.plugin;
    const nextTrust = structuredClone(this.#trust);
    const oldRecord = nextTrust.keys[oldFingerprint];
    if (oldRecord && oldRecord.retiredAt === undefined) {
      oldRecord.retiredAt = nowIso;
    }
    nextTrust.keys[pair.fingerprint] = {
      kind: "plugin",
      algorithm: "ed25519",
      publicKeyPem: pair.publicKeyPem,
      createdAt: nowIso,
      rotatedFrom: oldFingerprint,
    };
    nextTrust.activeKeys.plugin = pair.fingerprint;
    await writeTrustConfig(this.#trustConfigPath, nextTrust);
    this.#trust = nextTrust;
    await this.#reloadPrivateKey("plugin", pair.fingerprint);
    if (oldFingerprint !== pair.fingerprint) {
      this.#privateKeys.delete(oldFingerprint);
    }
    return structuredClone(this.#trust);
  }

  async retireKey(fingerprint: string): Promise<TrustConfig> {
    if (typeof fingerprint !== "string" || !SHA256_PATTERN.test(fingerprint)) {
      throw new KeyError("Key fingerprint must be a SHA-256 hex digest", {
        code: "KEY_INVALID",
        path: "fingerprint",
        nextAction: "Provide the fingerprint of a non-active key to retire.",
      });
    }
    const record = this.#trust.keys[fingerprint];
    if (!record) {
      throw new KeyError(`Key ${fingerprint} is missing from local trust config`, {
        code: "KEY_MISSING",
        path: `trust.keys.${fingerprint}`,
        nextAction:
          "Use an existing key fingerprint; active keys must be rotated instead of retired.",
      });
    }
    if (
      fingerprint === this.#trust.activeKeys.plugin ||
      fingerprint === this.#trust.activeKeys.developer
    ) {
      throw new KeyError("Cannot retire an active key; rotate it instead", {
        code: "KEY_ACTIVE",
        path: `trust.keys.${fingerprint}`,
        nextAction: "Use rotatePluginKey or rotateDeveloperKey to replace the active key.",
      });
    }
    const nextTrust = structuredClone(this.#trust);
    const nextRecord = nextTrust.keys[fingerprint];
    if (nextRecord && nextRecord.retiredAt === undefined) {
      nextRecord.retiredAt = this.#now().toISOString();
    }
    await writeTrustConfig(this.#trustConfigPath, nextTrust);
    this.#trust = nextTrust;
    return structuredClone(this.#trust);
  }

  async revokeKey(fingerprint: string): Promise<TrustConfig> {
    if (typeof fingerprint !== "string" || !SHA256_PATTERN.test(fingerprint)) {
      throw new KeyError("Key fingerprint must be a SHA-256 hex digest", {
        code: "KEY_INVALID",
        path: "fingerprint",
        nextAction: "Provide the fingerprint of the key to revoke.",
      });
    }
    const record = this.#trust.keys[fingerprint];
    if (!record) {
      throw new KeyError(`Key ${fingerprint} is missing from local trust config`, {
        code: "KEY_MISSING",
        path: `trust.keys.${fingerprint}`,
        nextAction: "Use an existing key fingerprint to revoke.",
      });
    }
    const nextTrust = structuredClone(this.#trust);
    const nextRecord = nextTrust.keys[fingerprint];
    if (nextRecord && nextRecord.revokedAt === undefined) {
      nextRecord.revokedAt = this.#now().toISOString();
    }
    await writeTrustConfig(this.#trustConfigPath, nextTrust);
    this.#trust = nextTrust;
    this.#privateKeys.delete(fingerprint);
    return structuredClone(this.#trust);
  }

  async #reloadPrivateKey(kind: "plugin" | "developer", fingerprint: string): Promise<void> {
    const reference = this.#trust.keyStorage[kind].reference;
    const privateKeyPem = await this.#credentialStore.loadPrivateKey(reference);
    if (privateKeyPem === null) {
      throw new KeyError(`Active ${kind} private key is missing from credential store`, {
        code: "KEY_MISSING",
        path: `trust.keyStorage.${kind}.reference`,
        nextAction: `Provision the ${kind} key in the OS credential store or in-process signing broker.`,
      });
    }
    const derivedFingerprint = privateKeyPublicFingerprint(privateKeyPem);
    if (derivedFingerprint !== fingerprint) {
      throw new KeyError(`Stored ${kind} private key does not match pinned fingerprint`, {
        code: "KEY_MISMATCH",
        path: `trust.keys.${fingerprint}`,
        nextAction: `Restore or re-provision the ${kind} key.`,
      });
    }
    this.#privateKeys.set(fingerprint, createPrivateKey(privateKeyPem));
  }
}
