import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { SandboxError, SandboxUnavailableError } from "../core/errors.ts";
import {
  buildLinuxSandboxArgs,
  buildMacSandboxProfile,
  buildSandboxEnvironment,
  DEFAULT_LINUX_CREDENTIAL_TOOLS,
  redactSecrets,
  validateSandboxRequest,
} from "../core/sandbox.ts";
import type { SandboxPort, SandboxRunRequest, SandboxRunResult } from "../ports/process.ts";

export interface SandboxedProcessRunnerOptions {
  platform?: NodeJS.Platform;
  protectedPaths?: string[];
  sandboxExecBinary?: string;
  bwrapBinary?: string;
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

function defaultProtectedPaths(): string[] {
  const home = homedir();
  return [
    join(home, ".config/opencode/loomcode"),
    join(home, ".local/share/opencode/auth.json"),
    join(home, ".local/share/opencode/loomcode/locks"),
    join(home, ".local/share/opencode/loomcode/nonces"),
    join(home, ".local/share/opencode/loomcode/tags"),
    join(home, ".config/gh"),
    join(home, ".ssh"),
    join(home, ".netrc"),
    join(home, ".git-credentials"),
    join(home, "Library/Keychains"),
    "/Library/Keychains",
    join(home, ".local/share/keyrings"),
    join(home, ".password-store"),
  ];
}

async function existingCredentialTools(candidates: readonly string[]): Promise<string[]> {
  const existing: string[] = [];
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.F_OK);
      existing.push(candidate);
    } catch {
      // Credential CLI absent on this host; no need to shadow a nonexistent path.
    }
  }
  return existing;
}

function formatOutputSummary(raw: RawProcessResult, maxOutputBytes: number): string {
  const combined =
    raw.stdoutRaw.length > 0 && raw.stderrRaw.length > 0
      ? `${raw.stdoutRaw}\n${raw.stderrRaw}`
      : `${raw.stdoutRaw}${raw.stderrRaw}`;
  let summary = redactSecrets(combined);
  const markers: string[] = [];
  if (raw.timedOut) {
    markers.push("[timed out]");
  }
  if (raw.aborted) {
    markers.push("[aborted]");
  }
  if (raw.signal !== null) {
    markers.push(`[signal ${raw.signal}]`);
  }
  if (raw.truncated) {
    markers.push("[truncated]");
  }
  if (markers.length === 0) {
    return summary.slice(0, maxOutputBytes);
  }
  const markerText = markers.join(" ");
  if (summary.length > 0) {
    summary = `${summary}\n${markerText}`;
  } else {
    summary = markerText;
  }
  if (summary.length <= maxOutputBytes) {
    return summary;
  }
  const suffix = ` ${markerText}`;
  if (suffix.length >= maxOutputBytes) {
    return summary.slice(0, maxOutputBytes);
  }
  return `${summary.slice(0, maxOutputBytes - suffix.length)}${suffix}`;
}

export class SandboxedProcessRunner implements SandboxPort {
  readonly #platform: NodeJS.Platform;
  readonly #protectedPaths: string[];
  readonly #sandboxExecBinary: string;
  readonly #bwrapBinary: string;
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
    this.#protectedPaths = [...defaultProtectedPaths(), ...extraPaths];
    this.#sandboxExecBinary = options.sandboxExecBinary?.trim() || "/usr/bin/sandbox-exec";
    this.#bwrapBinary = options.bwrapBinary?.trim() || "bwrap";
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
    const sandboxHome = await mkdtemp(join(sandboxBase, "loomcode-sandbox-"));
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
        const credentialTools = await existingCredentialTools(DEFAULT_LINUX_CREDENTIAL_TOOLS);
        args = buildLinuxSandboxArgs({
          cwd,
          sandboxHome,
          protectedPaths: this.#protectedPaths,
          argv: normalized.argv,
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
      if (this.#platform === "linux" && raw.exitCode !== 0 && /^bwrap:/m.test(raw.stderrRaw)) {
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

      const killGroup = (signal: NodeJS.Signals): void => {
        if (child.pid !== undefined) {
          try {
            process.kill(-child.pid, signal);
            return;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH") {
              return;
            }
          }
        }
        try {
          child.kill(signal);
        } catch {
          // Process already exited; close event will report the final state.
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        killGroup("SIGKILL");
      }, request.timeoutMs);
      const onAbort = (): void => {
        aborted = true;
        killGroup("SIGKILL");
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
