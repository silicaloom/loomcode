import { execFileSync, spawn } from "node:child_process";
import { constants as fsConstants, readdirSync, readFileSync } from "node:fs";
import { access, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, sep } from "node:path";

import { SandboxError, SandboxUnavailableError } from "../core/errors.ts";
import {
  buildLinuxSandboxArgs,
  buildMacSandboxProfile,
  buildSandboxEnvironment,
  DEFAULT_LINUX_CREDENTIAL_TOOLS,
  redactSecrets,
  summarizeSandboxOutput,
  validateSandboxRequest,
} from "../core/sandbox.ts";
import type { SandboxPort, SandboxRunRequest, SandboxRunResult } from "../ports/process.ts";

export interface SandboxedProcessRunnerOptions {
  platform?: NodeJS.Platform;
  protectedPaths?: string[];
  sandboxExecBinary?: string;
  bwrapBinary?: string;
  credentialTools?: string[];
  baseEnv?: Record<string, string | undefined>;
  now?: () => Date;
}

const ENV_BINARY = "/usr/bin/env";

interface RawProcessResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdoutRaw: string;
  stderrRaw: string;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
}

function defaultProtectedPaths(platform: NodeJS.Platform): string[] {
  const home = homedir();
  const paths = [
    join(home, ".config/opencode/loomcode"),
    join(home, ".local/share/opencode/auth.json"),
    join(home, ".local/share/opencode/loomcode/locks"),
    join(home, ".local/share/opencode/loomcode/nonces"),
    join(home, ".local/share/opencode/loomcode/tags"),
    join(home, ".config/gh"),
    join(home, ".ssh"),
    join(home, ".netrc"),
    join(home, ".git-credentials"),
    join(home, ".local/share/keyrings"),
    join(home, ".password-store"),
  ];
  if (platform === "darwin") {
    paths.push(join(home, "Library/Keychains"), "/Library/Keychains");
  }
  return paths;
}

function isSameOrWithin(candidate: string, base: string): boolean {
  return candidate === base || candidate.startsWith(`${base}${sep}`);
}

async function resolveLinuxCredentialTools(candidates: readonly string[]): Promise<string[]> {
  const resolved: string[] = [];
  for (const candidate of candidates) {
    let target: string;
    try {
      target = await realpath(candidate);
      const info = await stat(target);
      if (info.isDirectory()) {
        continue;
      }
    } catch {
      // Credential CLI absent or dangling symlink; nothing executable to shadow.
      continue;
    }
    if (!resolved.includes(target)) {
      resolved.push(target);
    }
  }
  return resolved;
}

async function classifyLinuxProtectedPaths(
  paths: readonly string[],
): Promise<{ directories: string[]; files: string[] }> {
  const directories: string[] = [];
  const files: string[] = [];
  for (const path of paths) {
    let target: string;
    let info;
    try {
      target = await realpath(path);
      info = await stat(target);
    } catch {
      // Nonexistent protected paths need no mount point and cannot be hidden with tmpfs.
      continue;
    }
    if (info.isDirectory()) {
      if (!directories.includes(target)) {
        directories.push(target);
      }
    } else if (!files.includes(target)) {
      files.push(target);
    }
  }
  directories.sort((left, right) => {
    const leftDepth = left.split(sep).filter(Boolean).length;
    const rightDepth = right.split(sep).filter(Boolean).length;
    if (leftDepth !== rightDepth) {
      return leftDepth - rightDepth;
    }
    return left.localeCompare(right);
  });
  const filteredDirectories: string[] = [];
  for (const directory of directories) {
    if (filteredDirectories.some((parent) => isSameOrWithin(directory, parent))) {
      continue;
    }
    filteredDirectories.push(directory);
  }
  const filteredFiles = files.filter(
    (file) => !filteredDirectories.some((directory) => isSameOrWithin(file, directory)),
  );
  return { directories: filteredDirectories, files: filteredFiles };
}

async function resolveLinuxBaseTmpfsPaths(): Promise<string[]> {
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const resolved: string[] = [];
  for (const candidate of ["/tmp", "/home", `/run/user/${uid}`, "/run/dbus"]) {
    try {
      const target = await realpath(candidate);
      const info = await stat(target);
      if (info.isDirectory() && !resolved.includes(target)) {
        resolved.push(target);
      }
    } catch {
      // Base path absent on this host; nothing to hide.
    }
  }
  return resolved;
}

interface ProcessEntry {
  pid: number;
  ppid: number;
  pgid: number;
}

function readProcessTable(): ProcessEntry[] | null {
  if (process.platform === "linux") {
    try {
      const table: ProcessEntry[] = [];
      for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) {
          continue;
        }
        let statText: string;
        try {
          statText = readFileSync(`/proc/${entry}/stat`, "utf8");
        } catch {
          continue;
        }
        const closing = statText.lastIndexOf(")");
        if (closing < 0) {
          continue;
        }
        const fields = statText
          .slice(closing + 2)
          .trim()
          .split(/\s+/);
        if (fields.length < 3) {
          continue;
        }
        const pid = Number(entry);
        const ppid = Number(fields[1]);
        const pgid = Number(fields[2]);
        if (Number.isInteger(pid) && Number.isInteger(ppid) && Number.isInteger(pgid)) {
          table.push({ pid, ppid, pgid });
        }
      }
      return table;
    } catch {
      // Fall through to ps when /proc is unavailable.
    }
  }
  for (const psBinary of ["ps", "/bin/ps", "/usr/bin/ps"]) {
    try {
      const output = execFileSync(psBinary, ["-eo", "pid=,ppid=,pgid="], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const table: ProcessEntry[] = [];
      for (const line of output.split("\n")) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
        if (match) {
          table.push({
            pid: Number(match[1]),
            ppid: Number(match[2]),
            pgid: Number(match[3]),
          });
        }
      }
      return table;
    } catch {
      // Try the next ps location.
    }
  }
  return null;
}

function collectDescendants(rootPid: number, table: ProcessEntry[]): ProcessEntry[] {
  const children = new Map<number, ProcessEntry[]>();
  for (const entry of table) {
    const existing = children.get(entry.ppid);
    if (existing) {
      existing.push(entry);
    } else {
      children.set(entry.ppid, [entry]);
    }
  }
  const descendants: ProcessEntry[] = [];
  const queue: number[] = [rootPid];
  const seen = new Set<number>([rootPid]);
  while (queue.length > 0) {
    const current = queue.shift() as number;
    for (const child of children.get(current) ?? []) {
      if (seen.has(child.pid)) {
        continue;
      }
      seen.add(child.pid);
      descendants.push(child);
      queue.push(child.pid);
    }
  }
  return descendants;
}

function killProcessTree(rootPid: number): void {
  const table = readProcessTable();
  const descendants = table === null ? [] : collectDescendants(rootPid, table);
  const groups = new Set<number>();
  for (const entry of descendants) {
    if (entry.pgid > 1 && entry.pgid !== process.pid) {
      groups.add(entry.pgid);
    }
  }
  // Kill descendant process groups first so children started in a new session
  // (bwrap --new-session) cannot survive after their parents are reaped.
  for (const pgid of groups) {
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {
      // Group already exited.
    }
  }
  for (const entry of [...descendants].reverse()) {
    try {
      process.kill(entry.pid, "SIGKILL");
    } catch {
      // Process already exited.
    }
  }
  try {
    process.kill(-rootPid, "SIGKILL");
  } catch {
    // Root group already exited.
  }
  try {
    process.kill(rootPid, "SIGKILL");
  } catch {
    // Root process already exited.
  }
}

function isLinuxSandboxInitFailure(stderr: string): boolean {
  return /^bwrap:/m.test(stderr) && !/^bwrap:\s*execvp\b/m.test(stderr);
}

function formatOutputSummary(raw: RawProcessResult, maxOutputBytes: number): string {
  const combined =
    raw.stdoutRaw.length > 0 && raw.stderrRaw.length > 0
      ? `${raw.stdoutRaw}\n${raw.stderrRaw}`
      : `${raw.stdoutRaw}${raw.stderrRaw}`;
  return summarizeSandboxOutput({
    output: combined,
    timedOut: raw.timedOut,
    aborted: raw.aborted,
    signal: raw.signal,
    truncated: raw.truncated,
    maxOutputBytes,
  });
}

export class SandboxedProcessRunner implements SandboxPort {
  readonly #platform: NodeJS.Platform;
  readonly #protectedPaths: string[];
  readonly #sandboxExecBinary: string;
  readonly #bwrapBinary: string;
  readonly #credentialTools: string[];
  readonly #baseEnv: Record<string, string | undefined>;
  readonly #now: () => Date;

  constructor(options: SandboxedProcessRunnerOptions = {}) {
    this.#platform = options.platform ?? process.platform;
    const extraPaths = options.protectedPaths ?? [];
    if (!Array.isArray(extraPaths)) {
      throw new SandboxError("protectedPaths must be an array", {
        path: "sandbox.protectedPaths",
      });
    }
    this.#protectedPaths = [...defaultProtectedPaths(this.#platform), ...extraPaths];
    this.#sandboxExecBinary = options.sandboxExecBinary?.trim() || "/usr/bin/sandbox-exec";
    this.#bwrapBinary = options.bwrapBinary?.trim() || "bwrap";
    this.#credentialTools = options.credentialTools ? [...options.credentialTools] : [];
    this.#baseEnv = options.baseEnv ?? process.env;
    this.#now = options.now ?? (() => new Date());
  }

  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    const normalized = validateSandboxRequest(request);
    if (this.#platform !== "darwin" && this.#platform !== "linux") {
      throw new SandboxUnavailableError(
        `Unsupported platform for sandboxed verification: ${this.#platform}`,
        {
          path: "sandbox.platform",
          nextAction:
            "Run verification on macOS (sandbox-exec) or Linux (bwrap) with OS sandboxing available.",
        },
      );
    }
    const startedAt = this.#now();
    let cwd: string;
    try {
      cwd = await realpath(normalized.cwd);
      const info = await stat(cwd);
      if (!info.isDirectory()) {
        throw new SandboxError("Sandbox cwd must be a directory", {
          path: "sandbox.request.cwd",
          nextAction: "Pass an existing directory as sandbox cwd.",
        });
      }
    } catch (error) {
      if (error instanceof SandboxError) {
        throw error;
      }
      throw new SandboxError(
        `Sandbox cwd is unavailable: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
        {
          path: "sandbox.request.cwd",
          nextAction: "Pass an existing directory as sandbox cwd.",
        },
      );
    }
    if (normalized.signal?.aborted) {
      const finishedAt = this.#now();
      return {
        exitCode: null,
        signal: null,
        stdout: "",
        stderr: "",
        outputSummary: "[aborted]",
        timedOut: false,
        aborted: true,
        truncated: false,
        durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
      };
    }

    const sandboxBase = this.#platform === "linux" ? "/tmp" : tmpdir();
    let sandboxHome: string;
    try {
      const createdHome = await mkdtemp(join(sandboxBase, "loomcode-sandbox-"));
      sandboxHome = this.#platform === "linux" ? await realpath(createdHome) : createdHome;
    } catch (error) {
      throw new SandboxUnavailableError(
        `Failed to create sandbox temporary home: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
        {
          path: "sandbox.home",
          nextAction: "Ensure the system temporary directory is writable, then retry verification.",
        },
      );
    }
    try {
      const env = buildSandboxEnvironment(this.#baseEnv, sandboxHome);
      let binary: string;
      let args: string[];
      if (this.#platform === "darwin") {
        binary = await this.#resolveExecutable(this.#sandboxExecBinary, env.PATH);
        const profile = buildMacSandboxProfile({ protectedPaths: this.#protectedPaths });
        args = ["-p", profile, ...normalized.argv];
      } else {
        binary = await this.#resolveExecutable(this.#bwrapBinary, env.PATH);
        const credentialTools = await resolveLinuxCredentialTools([
          ...DEFAULT_LINUX_CREDENTIAL_TOOLS,
          ...this.#credentialTools,
        ]);
        const { directories, files } = await classifyLinuxProtectedPaths(this.#protectedPaths);
        const innerEnv = Object.entries(env).map(([key, value]) => `${key}=${value}`);
        args = buildLinuxSandboxArgs({
          cwd,
          sandboxHome,
          protectedPaths: directories,
          protectedFiles: files,
          baseTmpfsPaths: await resolveLinuxBaseTmpfsPaths(),
          argv: [ENV_BINARY, "-i", ...innerEnv, ...normalized.argv],
          credentialTools,
        });
      }
      const raw = await this.#spawnProcess(binary, args, cwd, env, normalized);
      if (
        this.#platform === "darwin" &&
        (raw.exitCode === 65 || raw.exitCode === 71) &&
        /sandbox_apply|failed to initialize|invalid profile|profile.*(?:error|invalid)/i.test(
          raw.stderrRaw,
        )
      ) {
        throw new SandboxUnavailableError(
          `macOS sandbox initialization failed: ${redactSecrets(raw.stderrRaw.trim())}`,
          {
            path: "sandbox.macos",
            nextAction:
              "Ensure sandbox-exec is permitted and the sandbox profile is valid, then retry verification.",
          },
        );
      }
      if (
        this.#platform === "linux" &&
        raw.exitCode !== 0 &&
        isLinuxSandboxInitFailure(raw.stderrRaw)
      ) {
        throw new SandboxUnavailableError(
          `Linux sandbox initialization failed: ${redactSecrets(raw.stderrRaw.trim())}`,
          {
            path: "sandbox.linux",
            nextAction:
              "Ensure bwrap is permitted and user namespaces are available, then retry verification.",
          },
        );
      }
      const finishedAt = this.#now();
      const stdout = redactSecrets(raw.stdoutRaw);
      const stderr = redactSecrets(raw.stderrRaw);
      return {
        exitCode: raw.exitCode,
        signal: raw.signal,
        stdout,
        stderr,
        outputSummary: formatOutputSummary(raw, normalized.maxOutputBytes),
        timedOut: raw.timedOut,
        aborted: raw.aborted,
        truncated: raw.truncated,
        durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
      };
    } finally {
      await rm(sandboxHome, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async #resolveExecutable(binary: string, pathValue: string | undefined): Promise<string> {
    const candidates = binary.includes("/")
      ? [binary]
      : (pathValue ?? "/usr/bin:/bin")
          .split(delimiter)
          .filter((entry) => entry.length > 0)
          .map((entry) => join(entry, binary));
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        await access(candidate, fsConstants.X_OK);
        return candidate;
      } catch (error) {
        lastError = error;
      }
    }
    throw new SandboxUnavailableError(`Sandbox binary is unavailable: ${redactSecrets(binary)}`, {
      path: "sandbox.binary",
      context: {
        cause: redactSecrets(
          lastError instanceof Error ? lastError.message : String(lastError ?? "not found"),
        ),
      },
    });
  }

  async #spawnProcess(
    binary: string,
    args: string[],
    cwd: string,
    env: Record<string, string>,
    request: ReturnType<typeof validateSandboxRequest>,
  ): Promise<RawProcessResult> {
    return await new Promise<RawProcessResult>((resolvePromise, rejectPromise) => {
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let truncated = false;
      let remainingBytes = request.maxOutputBytes;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];

      const append = (target: Buffer[], chunk: Buffer): void => {
        if (remainingBytes <= 0) {
          truncated = true;
          return;
        }
        if (chunk.length > remainingBytes) {
          truncated = true;
          target.push(chunk.subarray(0, remainingBytes));
          remainingBytes = 0;
          return;
        }
        target.push(chunk);
        remainingBytes -= chunk.length;
      };

      const envAssignments = Object.entries(env).map(([key, value]) => `${key}=${value}`);
      const child = spawn(ENV_BINARY, ["-i", ...envAssignments, binary, ...args], {
        cwd,
        env: {},
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const killTree = (): void => {
        if (child.pid !== undefined) {
          killProcessTree(child.pid);
          return;
        }
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already exited; close event will report the final state.
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killTree();
      }, request.timeoutMs);
      const onAbort = (): void => {
        aborted = true;
        killTree();
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
      };
      if (request.signal) {
        if (request.signal.aborted) {
          onAbort();
        } else {
          request.signal.addEventListener("abort", onAbort, { once: true });
        }
      }

      child.stdout?.on("data", (chunk: Buffer) => append(stdoutChunks, chunk));
      child.stderr?.on("data", (chunk: Buffer) => append(stderrChunks, chunk));
      child.on("error", (error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        rejectPromise(
          new SandboxUnavailableError(
            `Sandbox process failed to start: ${redactSecrets(error.message)}`,
            {
              path: "sandbox.spawn",
              context: {
                code: (error as NodeJS.ErrnoException).code,
              },
            },
          ),
        );
      });
      child.on("close", (code, signal) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolvePromise({
          exitCode: code,
          signal,
          stdoutRaw: Buffer.concat(stdoutChunks).toString("utf8"),
          stderrRaw: Buffer.concat(stderrChunks).toString("utf8"),
          timedOut,
          aborted,
          truncated,
        });
      });
    });
  }
}
