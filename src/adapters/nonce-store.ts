import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { EvidenceError } from "../core/errors.ts";
import {
  validateDeveloperAuthorizationProof,
  type ProofValidationContext,
  type ProofValidationResult,
} from "../core/evidence.ts";
import type { NonceStorePort } from "../ports/nonce-store.ts";

const NONCE_PATTERN = /^[0-9a-f]{32,}$/;
const LOCK_RETRY_MS = 5;
const LOCK_TIMEOUT_MS = 10_000;

export interface NonceRecord {
  proofId: string;
  purpose: string;
  expiresAt: string;
  usedAt: string;
}

interface NonceFile {
  version: 1;
  nonces: Record<string, NonceRecord>;
}

export interface NonceStore extends NonceStorePort {
  consume(nonce: string, record: Omit<NonceRecord, "usedAt">): Promise<boolean>;
  has(nonce: string): Promise<boolean>;
  list(): Promise<Record<string, NonceRecord>>;
}

export interface FileNonceStoreOptions {
  filePath: string;
  now?: () => Date;
  withGuard?: <T>(fn: () => Promise<T>) => Promise<T>;
  lockTimeoutMs?: number;
}

function nonceFail(path: string, message: string): never {
  throw new EvidenceError(
    `${path}: ${message}`,
    path,
    "Repair or remove the local nonce store file, then request a fresh developer confirmation.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateNonce(nonce: unknown, path = "$.nonce"): string {
  if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) {
    nonceFail(path, "nonce must be at least 128 bits of lowercase hex");
  }
  return nonce;
}

function validateRecord(value: unknown, path: string): NonceRecord {
  if (!isRecord(value)) {
    nonceFail(path, "nonce record must be an object");
  }
  const record = value;
  for (const field of ["proofId", "purpose", "expiresAt", "usedAt"]) {
    if (typeof record[field] !== "string" || (record[field] as string).length === 0) {
      nonceFail(`${path}.${field}`, `nonce record ${field} must be a non-empty string`);
    }
  }
  return record as unknown as NonceRecord;
}

export class FileNonceStore implements NonceStore {
  readonly #filePath: string;
  readonly #now: () => Date;
  readonly #withGuard?: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly #lockTimeoutMs: number;
  #queue: Promise<void> = Promise.resolve();

  constructor(options: FileNonceStoreOptions) {
    if (
      !isRecord(options) ||
      typeof options.filePath !== "string" ||
      options.filePath.length === 0
    ) {
      nonceFail("options.filePath", "must be a non-empty file path");
    }
    if (options.now !== undefined && typeof options.now !== "function") {
      nonceFail("options.now", "must be a clock function");
    }
    if (options.withGuard !== undefined && typeof options.withGuard !== "function") {
      nonceFail("options.withGuard", "must be a guard function");
    }
    this.#filePath = options.filePath;
    this.#now = options.now ?? (() => new Date());
    this.#withGuard = options.withGuard;
    const lockTimeoutMs = options.lockTimeoutMs ?? LOCK_TIMEOUT_MS;
    if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
      nonceFail("nonceStore.lockTimeoutMs", "lockTimeoutMs must be a positive integer");
    }
    this.#lockTimeoutMs = lockTimeoutMs;
  }

  async consume(nonce: string, record: Omit<NonceRecord, "usedAt">): Promise<boolean> {
    const validNonce = validateNonce(nonce);
    if (!isRecord(record)) {
      nonceFail("$.nonceRecord", "must be an object");
    }
    const recordFields = record as unknown as Record<string, unknown>;
    for (const field of ["proofId", "purpose", "expiresAt"]) {
      if (typeof recordFields[field] !== "string" || (recordFields[field] as string).length === 0) {
        nonceFail(`$.nonceRecord.${field}`, `nonce record ${field} must be a non-empty string`);
      }
    }
    const usedAt = this.#now().toISOString();
    const run = async (): Promise<boolean> => {
      const store = await this.#read();
      if (Object.prototype.hasOwnProperty.call(store.nonces, validNonce)) {
        return false;
      }
      store.nonces[validNonce] = {
        proofId: record.proofId,
        purpose: record.purpose,
        expiresAt: record.expiresAt,
        usedAt,
      };
      await this.#write(store);
      return true;
    };
    return this.#exclusive(async () => {
      if (this.#withGuard) {
        return this.#withGuard(run);
      }
      return this.#withFileLock(run);
    });
  }

  async #withFileLock<T>(fn: () => Promise<T>): Promise<T> {
    const lockPath = `${this.#filePath}.lock`;
    await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
    const token = `${process.pid}:${randomBytes(16).toString("hex")}`;
    const lockContents = `${token}\n`;
    const deadline = Date.now() + this.#lockTimeoutMs;
    let acquired = false;
    while (!acquired) {
      try {
        const handle = await open(lockPath, "wx", 0o600);
        try {
          await handle.writeFile(lockContents, "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        acquired = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          nonceFail("nonceStore.lock", "unable to acquire nonce store lock");
        }
        if (Date.now() >= deadline) {
          nonceFail(
            "nonceStore.lock",
            "timed out waiting for nonce store lock; refusing to steal a held or stale lock",
          );
        }
        await delay(LOCK_RETRY_MS);
      }
    }
    try {
      return await fn();
    } finally {
      await this.#releaseLock(lockPath, lockContents);
    }
  }

  async #releaseLock(lockPath: string, expectedContents: string): Promise<void> {
    try {
      const current = await readFile(lockPath, "utf8");
      if (current === expectedContents) {
        await unlink(lockPath);
      }
    } catch {
      // Lock was already removed or replaced; never delete a lock owned by another holder.
    }
  }

  async has(nonce: string): Promise<boolean> {
    const validNonce = validateNonce(nonce);
    const store = await this.#read();
    return Object.prototype.hasOwnProperty.call(store.nonces, validNonce);
  }

  async list(): Promise<Record<string, NonceRecord>> {
    const store = await this.#read();
    return structuredClone(store.nonces);
  }

  #exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(fn, fn);
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #read(): Promise<NonceFile> {
    let text: string;
    try {
      text = await readFile(this.#filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, nonces: {} };
      }
      nonceFail("nonceStore", "unable to read nonce store file");
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      nonceFail("nonceStore", "nonce store file is not valid JSON");
    }
    if (!isRecord(raw)) {
      nonceFail("nonceStore", "nonce store must be a JSON object");
    }
    if (raw.version !== 1) {
      nonceFail("nonceStore.version", "nonce store version must be 1");
    }
    if (!isRecord(raw.nonces)) {
      nonceFail("nonceStore.nonces", "nonce store nonces must be an object");
    }
    const nonces: Record<string, NonceRecord> = {};
    for (const [key, value] of Object.entries(raw.nonces)) {
      validateNonce(key, `nonceStore.nonces.${key}`);
      nonces[key] = validateRecord(value, `nonceStore.nonces.${key}`);
    }
    return { version: 1, nonces };
  }

  async #write(store: NonceFile): Promise<void> {
    const directory = dirname(this.#filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = join(
      directory,
      `.nonces-${process.pid}-${randomBytes(8).toString("hex")}.tmp`,
    );
    const text = `${JSON.stringify(store, null, 2)}\n`;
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
    await rename(temporaryPath, this.#filePath);
  }
}

export async function validateAndConsumeDeveloperProof(
  proof: unknown,
  context: ProofValidationContext,
  store: NonceStore,
): Promise<ProofValidationResult> {
  const validated = validateDeveloperAuthorizationProof(proof, context);
  const consumed = await store.consume(validated.proof.nonce, {
    proofId: validated.proof.proofId,
    purpose: validated.proof.purpose,
    expiresAt: validated.proof.expiresAt,
  });
  if (!consumed) {
    throw new EvidenceError(
      "Developer authorization proof nonce has already been used (replay rejected)",
      "$.proof.nonce",
      "Request a fresh interactive developer confirmation to create a new proof and nonce.",
    );
  }
  return validated;
}
