import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { loadCoreModule } from "./fixtures.ts";

export interface SandboxRunRequestLike {
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface SandboxRunResultLike {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  outputSummary: string;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
}

export interface NormalizedSandboxRequest {
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
}

export interface SandboxCoreModule {
  SANDBOX_ENV_ALLOWLIST: string[];
  DEFAULT_MAX_OUTPUT_BYTES: number;
  redactSecrets(input: string): string;
  validateSandboxRequest(request: unknown): NormalizedSandboxRequest;
  buildSandboxEnvironment(
    baseEnv: Record<string, string | undefined>,
    sandboxHome: string,
  ): Record<string, string>;
  buildMacSandboxProfile(options: {
    protectedPaths: string[];
    credentialTools?: string[];
    machServices?: string[];
  }): string;
  buildLinuxSandboxArgs(options: {
    cwd: string;
    sandboxHome: string;
    protectedPaths: string[];
    protectedFiles?: string[];
    baseTmpfsPaths?: string[];
    argv: string[];
    uid?: number;
    credentialTools?: string[];
  }): string[];
}

export interface VerificationCoreModule {
  validateVerificationCheckInput(input: unknown): Record<string, unknown>;
  verificationEvidencePath(boundTreeSha: string, runId: string): string;
  buildVerificationPayload(input: Record<string, unknown>): Record<string, unknown>;
}

export interface SandboxedProcessRunnerOptionsLike {
  platform?: NodeJS.Platform;
  protectedPaths?: string[];
  sandboxExecBinary?: string;
  bwrapBinary?: string;
  credentialTools?: string[];
  baseEnv?: Record<string, string | undefined>;
  now?: () => Date;
}

export interface SandboxedProcessRunnerLike {
  run(request: unknown): Promise<SandboxRunResultLike>;
}

export interface SandboxedProcessRunnerConstructor {
  new (options?: SandboxedProcessRunnerOptionsLike): SandboxedProcessRunnerLike;
}

export interface VerificationEvidenceResultLike {
  envelope: Record<string, unknown>;
  payload: Record<string, unknown>;
  evidencePath: string;
  run: SandboxRunResultLike;
}

export interface VerificationProducerLike {
  runCheck(input: Record<string, unknown>): Promise<VerificationEvidenceResultLike>;
}

export interface VerificationProducerConstructor {
  new (options: {
    runner: SandboxedProcessRunnerLike;
    keys: unknown;
    workspace: unknown;
  }): VerificationProducerLike;
}

export interface SandboxModules {
  coreSandbox: SandboxCoreModule;
  coreVerification: VerificationCoreModule;
  sandboxProcess: {
    SandboxedProcessRunner: SandboxedProcessRunnerConstructor;
  };
  verificationProducer: {
    VerificationEvidenceProducer: VerificationProducerConstructor;
  };
}

export async function loadSandboxModules(): Promise<SandboxModules> {
  const [coreSandbox, coreVerification, sandboxProcess, verificationProducer] = await Promise.all([
    loadCoreModule<SandboxCoreModule>("src/core/sandbox.ts"),
    loadCoreModule<VerificationCoreModule>("src/core/verification.ts"),
    loadCoreModule<SandboxModules["sandboxProcess"]>("src/adapters/sandbox-process.ts"),
    loadCoreModule<SandboxModules["verificationProducer"]>("src/app/verification-producer.ts"),
  ]);
  return { coreSandbox, coreVerification, sandboxProcess, verificationProducer };
}

export function hasRealSandbox(): boolean {
  if (process.platform === "darwin") {
    return existsSync("/usr/bin/sandbox-exec");
  }
  if (process.platform === "linux") {
    return spawnSync("bwrap", ["--version"], { stdio: "ignore" }).status === 0;
  }
  return false;
}

export function assertSandboxError(error: unknown, code?: string, message?: RegExp): true {
  const failure = error as {
    code?: string;
    message: string;
    path?: string;
    nextAction?: string;
  };
  if (code !== undefined) {
    assert.equal(failure.code, code);
  }
  assert.ok(failure.path && failure.path.length > 0);
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  if (message) {
    assert.match(failure.message, message);
  }
  return true;
}
