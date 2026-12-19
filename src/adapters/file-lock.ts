import { randomBytes, randomUUID } from "node:crypto";
import { open, mkdir, readFile, rename, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { createRequire } from "node:module";

import { LockError } from "../core/errors.ts";
import type { ClockPort } from "../ports/clock.ts";
import type {
  AcquireTaskInput,
  GuardPort,
  LockInspection,
  LockLease,
  LockOwner,
  LockPort,
  LockRecord,
} from "../ports/lock.ts";
import { SystemClock } from "./system-clock.ts";

const require = createRequire(import.meta.url);
const fsExt = require("fs-ext") as {
  flock(fd: number, flags: string, callback: (error?: Error) => void): void;
  flockSync(fd: number, flags: string): void;
};

const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA_OR_TEXT = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

export interface FileGuardOptions {
  guardPath: string;
  retryDelayMs?: number;
}

export class FileGuard implements GuardPort {
  readonly #guardPath: string;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: FileGuardOptions) {
    if (typeof options !== "object" || options === null) {
      throw new LockError("FileGuard options are required", {
        path: "lock.guard",
        nextAction: "Provide a persistent guard file path for advisory flock locking.",
      });
    }
    if (!SHA_OR_TEXT(options.guardPath)) {
      throw new LockError("guardPath must be a non-empty path", {
        path: "lock.guardPath",
        nextAction: "Configure a persistent guard file path for advisory flock locking.",
      });
    }
    const retryDelayMs = options.retryDelayMs ?? 10;
    if (typeof retryDelayMs !== "number" || !Number.isFinite(retryDelayMs) || retryDelayMs < 0) {
      throw new LockError("retryDelayMs must be a non-negative number", {
        path: "lock.guard.retryDelayMs",
        nextAction: "Provide a non-negative guard retry delay.",
      });
    }
    this.#guardPath = options.guardPath;
  }

  withGuard<T>(operation: () => Promise<T> | T): Promise<T> {
    const run = this.#queue.then(async () => this.#withFlock(operation));
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #withFlock<T>(operation: () => Promise<T> | T): Promise<T> {
    try {
      await mkdir(dirname(this.#guardPath), { recursive: true, mode: 0o700 });
    } catch (error) {
      throw new LockError(`Unable to create guard directory: ${String(error)}`, {
        code: "LOCK_IO",
        path: "lock.guardPath",
        nextAction: "Check the lock directory permissions and retry the guard operation.",
      });
    }
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(this.#guardPath, "a+", 0o600);
    } catch (error) {
      throw new LockError(`Unable to open guard file: ${String(error)}`, {
        code: "LOCK_IO",
        path: "lock.guardPath",
        nextAction: "Check the lock directory permissions and retry the guard operation.",
      });
    }
    let locked = false;
    try {
      await new Promise<void>((resolve, reject) => {
        fsExt.flock(handle.fd, "ex", (error) => (error ? reject(error) : resolve()));
      });
      locked = true;
      // Keep the process alive while an operation intentionally awaits unresolved work.
      const keepAlive = setInterval(() => undefined, 2_147_483_647);
      try {
        return await operation();
      } finally {
        clearInterval(keepAlive);
      }
    } catch (error) {
      if (error instanceof LockError) {
        throw error;
      }
      throw new LockError(
        `Guard operation failed: ${error instanceof Error ? error.message : String(error)}`,
        {
          code: "LOCK_IO",
          path: "lock.guard",
          nextAction: "Inspect the guard operation failure and retry.",
          context: { cause: error instanceof Error ? error.message : String(error) },
        },
      );
    } finally {
      if (locked) {
        try {
          fsExt.flockSync(handle.fd, "un");
        } catch {
          // Closing the descriptor releases the flock even when explicit unlock fails.
        }
      }
      await handle.close().catch(() => undefined);
    }
  }
}

export interface FileLockManagerOptions {
  lockDir: string;
  projectId: string;
  guard?: GuardPort;
  clock?: ClockPort;
  leaseMs?: number;
  hostname?: string;
  ownerLiveness?: (owner: LockOwner) => boolean | Promise<boolean>;
  deriveActiveTask?: () => unknown | Promise<unknown>;
  runIdGenerator?: () => string;
}

interface ActiveTaskLike {
  taskId?: string;
  state?: string;
  stale?: boolean;
}

function invalidLock(path: string, message: string, nextAction?: string): LockError {
  return new LockError(message, {
    path,
    nextAction:
      nextAction ?? "Fix the project lock configuration or lock files and retry the operation.",
  });
}

function lockIo(message: string, path: string, cause?: unknown): LockError {
  const detail =
    cause instanceof Error ? cause.message : cause === undefined ? message : String(cause);
  return new LockError(message, {
    code: "LOCK_IO",
    path,
    nextAction: "Check the lock directory, filesystem permissions, and retry the lock operation.",
    context: cause === undefined ? undefined : { cause: detail },
  });
}

function fencingMismatch(message: string, token: number): LockError {
  return new LockError(message, {
    code: "LOCK_FENCING_MISMATCH",
    path: "lock.token",
    nextAction: "Stop using the stale fencing token and reacquire the current project lock.",
    context: { token },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLockRecord(raw: unknown, path: string): LockRecord {
  if (!isRecord(raw)) {
    throw invalidLock(path, "Invalid lock file: expected an object");
  }
  const owner = raw.owner;
  if (
    !isRecord(owner) ||
    typeof owner.pid !== "number" ||
    !Number.isInteger(owner.pid) ||
    owner.pid < 1 ||
    !SHA_OR_TEXT(owner.host)
  ) {
    throw invalidLock(path, "Invalid lock file: owner must include pid and host");
  }
  if (
    !SHA_OR_TEXT(raw.runId) ||
    !SHA_OR_TEXT(raw.taskId) ||
    !SHA_OR_TEXT(raw.heartbeatAt) ||
    Number.isNaN(Date.parse(raw.heartbeatAt as string)) ||
    typeof raw.fencingToken !== "number" ||
    !Number.isInteger(raw.fencingToken) ||
    raw.fencingToken < 1
  ) {
    throw invalidLock(path, "Invalid lock file: malformed lock record fields");
  }
  return {
    runId: raw.runId as string,
    taskId: raw.taskId as string,
    owner: { pid: owner.pid, host: owner.host as string },
    heartbeatAt: raw.heartbeatAt as string,
    fencingToken: raw.fencingToken as number,
  };
}

function defaultOwnerLiveness(owner: LockOwner, currentHost: string): boolean {
  if (owner.host !== currentHost) {
    // Fail closed: a remote owner cannot be safely proven inactive from this host.
    return true;
  }
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export class FileLockManager implements LockPort {
  readonly #lockDir: string;
  readonly #projectId: string;
  readonly #guard: GuardPort;
  readonly #clock: ClockPort;
  readonly #leaseMs: number;
  readonly #hostname: string;
  readonly #ownerLiveness: (owner: LockOwner) => boolean | Promise<boolean>;
  readonly #deriveActiveTask?: () => unknown | Promise<unknown>;
  readonly #runIdGenerator: () => string;
  readonly #lockPath: string;
  readonly #counterPath: string;

  constructor(options: FileLockManagerOptions) {
    if (typeof options !== "object" || options === null) {
      throw invalidLock("lock.options", "FileLockManager options are required");
    }
    if (!SHA_OR_TEXT(options.lockDir)) {
      throw invalidLock("lock.lockDir", "lockDir must be a non-empty path");
    }
    if (typeof options.projectId !== "string" || !PROJECT_ID_PATTERN.test(options.projectId)) {
      throw invalidLock("lock.projectId", "projectId must match ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$");
    }
    if (typeof options.guard?.withGuard !== "function") {
      throw invalidLock("lock.guard", "guard must implement GuardPort.withGuard");
    }
    if (options.clock !== undefined && typeof options.clock?.now !== "function") {
      throw invalidLock("lock.clock", "clock must implement ClockPort.now");
    }
    if (options.leaseMs !== undefined) {
      if (
        typeof options.leaseMs !== "number" ||
        !Number.isInteger(options.leaseMs) ||
        options.leaseMs < 1
      ) {
        throw invalidLock("lock.leaseMs", "leaseMs must be a positive integer");
      }
    }
    if (options.hostname !== undefined && !SHA_OR_TEXT(options.hostname)) {
      throw invalidLock("lock.hostname", "hostname must be a non-empty string");
    }
    if (options.ownerLiveness !== undefined && typeof options.ownerLiveness !== "function") {
      throw invalidLock("lock.ownerLiveness", "ownerLiveness must be a function");
    }
    if (options.deriveActiveTask !== undefined && typeof options.deriveActiveTask !== "function") {
      throw invalidLock("lock.deriveActiveTask", "deriveActiveTask must be a function");
    }
    if (options.runIdGenerator !== undefined && typeof options.runIdGenerator !== "function") {
      throw invalidLock("lock.runIdGenerator", "runIdGenerator must be a function");
    }
    this.#lockDir = options.lockDir;
    this.#projectId = options.projectId;
    this.#guard = options.guard;
    this.#clock = options.clock ?? new SystemClock();
    this.#leaseMs = options.leaseMs ?? 30_000;
    this.#hostname = options.hostname ?? hostname();
    this.#ownerLiveness =
      options.ownerLiveness ?? ((owner) => defaultOwnerLiveness(owner, this.#hostname));
    this.#deriveActiveTask = options.deriveActiveTask;
    this.#runIdGenerator = options.runIdGenerator ?? (() => `run-${randomUUID()}`);
    this.#lockPath = join(this.#lockDir, `${this.#projectId}.lock`);
    this.#counterPath = join(this.#lockDir, `${this.#projectId}.fencing`);
  }

  async acquire(input: AcquireTaskInput): Promise<LockLease> {
    const validated = this.#validateAcquireInput(input);
    return this.#guard.withGuard(async () => {
      await this.#ensureLockDir();
      if (this.#deriveActiveTask) {
        let active: unknown;
        try {
          active = await this.#deriveActiveTask();
        } catch (error) {
          throw lockIo(
            `Unable to derive durable active task state: ${error instanceof Error ? error.message : String(error)}`,
            "lock.deriveActiveTask",
            error,
          );
        }
        if (isRecord(active) && active.stale !== true) {
          const task = active as ActiveTaskLike;
          throw new LockError(
            `Active task ${String(task.taskId ?? "unknown")} (${String(task.state ?? "active")}) blocks starting ${validated.taskId}`,
            {
              code: "LOCK_HELD",
              path: "lock.activeTask",
              nextAction:
                "Finish and clean up the active task or run /loom-resume before starting another task.",
              context: { activeTask: active },
            },
          );
        }
      }
      const now = this.#nowMs();
      const existing = await this.#readLock();
      if (existing) {
        const stale = await this.#isStale(existing, now);
        if (!stale) {
          throw new LockError(
            `Lock is held by active task ${existing.taskId} (token ${existing.fencingToken})`,
            {
              code: "LOCK_HELD",
              path: "lock.lockFile",
              nextAction:
                "Wait for the active task to finish or run /loom-resume to recover a stale lock.",
              context: { lock: existing },
            },
          );
        }
      }
      const counter = await this.#readCounter();
      const token = counter + 1;
      const runId =
        validated.runId ??
        (() => {
          try {
            return this.#runIdGenerator();
          } catch (error) {
            throw lockIo("runIdGenerator failed", "lock.runIdGenerator", error);
          }
        })();
      if (!SHA_OR_TEXT(runId)) {
        throw invalidLock("lock.runId", "runId must be a non-empty string");
      }
      const record: LockRecord = {
        runId,
        taskId: validated.taskId,
        owner: validated.owner,
        heartbeatAt: new Date(now).toISOString(),
        fencingToken: token,
      };
      await this.#writeAtomic(this.#counterPath, String(token));
      await this.#writeAtomic(this.#lockPath, `${JSON.stringify(record)}\n`);
      return { record, token };
    });
  }

  async renew(token: number): Promise<LockLease> {
    return this.#guard.withGuard(async () => {
      await this.#ensureLockDir();
      const existing = await this.#readLock();
      if (!existing || existing.fencingToken !== token) {
        throw fencingMismatch("Fencing token does not match the current lock", token);
      }
      const updated: LockRecord = {
        ...existing,
        heartbeatAt: new Date(this.#nowMs()).toISOString(),
      };
      await this.#writeAtomic(this.#lockPath, `${JSON.stringify(updated)}\n`);
      return { record: updated, token: updated.fencingToken };
    });
  }

  async release(token: number): Promise<boolean> {
    return this.#guard.withGuard(async () => {
      await this.#ensureLockDir();
      const existing = await this.#readLock();
      if (!existing) {
        return false;
      }
      if (existing.fencingToken !== token) {
        throw fencingMismatch("Fencing token does not match the current lock", token);
      }
      try {
        await unlink(this.#lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw lockIo("Unable to release lock file", "lock.lockFile", error);
        }
        return false;
      }
      return true;
    });
  }

  async assertFencing(token: number): Promise<LockRecord> {
    return this.#guard.withGuard(async () => {
      await this.#ensureLockDir();
      const existing = await this.#readLock();
      if (!existing || existing.fencingToken !== token) {
        throw fencingMismatch("Fencing token does not match the current lock", token);
      }
      return existing;
    });
  }

  async runFenced<T>(token: number, operation: () => Promise<T> | T): Promise<T> {
    return this.#guard.withGuard(async () => {
      await this.#ensureLockDir();
      const existing = await this.#readLock();
      if (!existing || existing.fencingToken !== token) {
        throw fencingMismatch("Fencing token does not match the current lock", token);
      }
      return operation();
    });
  }

  async inspect(): Promise<LockInspection> {
    return this.#guard.withGuard(async () => {
      await this.#ensureLockDir();
      const lock = await this.#readLock();
      if (!lock) {
        return { lock: null, stale: false };
      }
      return { lock, stale: await this.#isStale(lock, this.#nowMs()) };
    });
  }

  async recoverStale(): Promise<LockRecord | null> {
    return this.#guard.withGuard(async () => {
      await this.#ensureLockDir();
      const lock = await this.#readLock();
      if (!lock) {
        return null;
      }
      if (!(await this.#isStale(lock, this.#nowMs()))) {
        return null;
      }
      try {
        await unlink(this.#lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw lockIo("Unable to remove stale lock file", "lock.lockFile", error);
        }
      }
      return lock;
    });
  }

  #validateAcquireInput(input: AcquireTaskInput): {
    owner: LockOwner;
    taskId: string;
    runId?: string;
  } {
    if (!isRecord(input)) {
      throw invalidLock("lock.acquire", "acquire input must be an object");
    }
    const owner = input.owner as unknown;
    if (
      !isRecord(owner) ||
      typeof owner.pid !== "number" ||
      !Number.isInteger(owner.pid) ||
      owner.pid < 1 ||
      !SHA_OR_TEXT(owner.host)
    ) {
      throw invalidLock("lock.acquire.owner", "owner must include a positive integer pid and host");
    }
    if (typeof input.taskId !== "string" || !TASK_ID_PATTERN.test(input.taskId)) {
      throw invalidLock("lock.acquire.taskId", "taskId must be a lowercase task identifier");
    }
    if (input.runId !== undefined && !SHA_OR_TEXT(input.runId)) {
      throw invalidLock("lock.acquire.runId", "runId must be a non-empty string");
    }
    return {
      owner: { pid: owner.pid as number, host: owner.host as string },
      taskId: input.taskId,
      ...(input.runId !== undefined ? { runId: input.runId } : {}),
    };
  }

  async #ensureLockDir(): Promise<void> {
    try {
      await mkdir(this.#lockDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw lockIo("Unable to create lock directory", "lock.lockDir", error);
    }
  }

  #nowMs(): number {
    const now = this.#clock.now();
    const value = now instanceof Date ? now.getTime() : Number.NaN;
    if (Number.isNaN(value)) {
      throw invalidLock("lock.clock", "clock.now() must return a valid Date");
    }
    return value;
  }

  async #isStale(lock: LockRecord, nowMs: number): Promise<boolean> {
    const heartbeatMs = Date.parse(lock.heartbeatAt);
    if (!(nowMs - heartbeatMs > this.#leaseMs)) {
      return false;
    }
    let alive: boolean;
    try {
      alive = await this.#ownerLiveness(lock.owner);
    } catch {
      alive = true;
    }
    return !alive;
  }

  async #readLock(): Promise<LockRecord | null> {
    let text: string;
    try {
      text = await readFile(this.#lockPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw lockIo("Unable to read lock file", "lock.lockFile", error);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw invalidLock("lock.lockFile", "Invalid lock file: malformed JSON");
    }
    return parseLockRecord(raw, "lock.lockFile");
  }

  async #readCounter(): Promise<number> {
    let text: string;
    try {
      text = await readFile(this.#counterPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return 0;
      }
      throw lockIo("Unable to read fencing counter", "lock.fencing", error);
    }
    const trimmed = text.trim();
    if (!/^(0|[1-9]\d*)$/.test(trimmed)) {
      throw invalidLock("lock.fencing", "Invalid fencing counter file");
    }
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value)) {
      throw invalidLock("lock.fencing", "Invalid fencing counter value");
    }
    return value;
  }

  async #writeAtomic(targetPath: string, content: string): Promise<void> {
    await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
    const tempPath = join(
      dirname(targetPath),
      `.${basename(targetPath)}.tmp-${randomBytes(8).toString("hex")}`,
    );
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tempPath, "wx", 0o600);
      await handle.writeFile(content, "utf8");
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tempPath, targetPath);
      try {
        const dirHandle = await open(dirname(targetPath), "r");
        try {
          await dirHandle.sync();
        } finally {
          await dirHandle.close();
        }
      } catch {
        // Directory fsync is best-effort on filesystems that reject it.
      }
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
      await unlink(tempPath).catch(() => undefined);
      throw lockIo("Unable to write lock file atomically", "lock.lockFile", error);
    }
  }
}
