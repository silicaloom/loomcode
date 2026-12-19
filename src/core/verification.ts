import { SandboxError } from "./errors.ts";
import { validateVerificationPayload } from "./evidence.ts";
import {
  isValidCheckName,
  isValidGitSha,
  isValidRunId,
  redactSecrets,
  validateSandboxRequest,
} from "./sandbox.ts";

export type VerificationTreeKind = "subject" | "candidate";

export interface VerificationCheckInput {
  checkName: string;
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  commitSha: string;
  baseCommitSha: string;
  treeKind: VerificationTreeKind;
  subjectTreeSha: string;
  candidateTreeSha?: string;
  runId: string;
}

export interface NormalizedVerificationCheckInput {
  checkName: string;
  argv: string[];
  cwd: string;
  timeoutMs: number;
  maxOutputBytes: number;
  signal?: AbortSignal;
  commitSha: string;
  baseCommitSha: string;
  treeKind: VerificationTreeKind;
  subjectTreeSha: string;
  candidateTreeSha?: string;
  boundTreeSha: string;
  runId: string;
}

export interface VerificationRunResultInput {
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

export interface VerificationPayload {
  checkName: string;
  command: string[];
  exitCode: number;
  passed: boolean;
  startedAt: string;
  finishedAt: string;
  commitSha: string;
  baseCommitSha: string;
  treeKind: VerificationTreeKind;
  boundTreeSha: string;
  subjectTreeSha: string;
  candidateTreeSha?: string;
  outputSummary: string;
  runId: string;
}

const VERIFICATION_INPUT_KEYS = new Set([
  "checkName",
  "argv",
  "cwd",
  "timeoutMs",
  "maxOutputBytes",
  "signal",
  "commitSha",
  "baseCommitSha",
  "treeKind",
  "subjectTreeSha",
  "candidateTreeSha",
  "runId",
]);

function verificationError(path: string, message: string): SandboxError {
  return new SandboxError(message, {
    path,
    nextAction: "Pass a valid verification check request with matching tree and commit bindings.",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireGitSha(value: unknown, path: string): string {
  if (!isValidGitSha(value)) {
    throw verificationError(path, "must be a 40-character lowercase Git SHA");
  }
  return value;
}

export function validateVerificationCheckInput(input: unknown): NormalizedVerificationCheckInput {
  if (!isRecord(input)) {
    throw verificationError("verification.request", "input must be an object");
  }
  for (const key of Object.keys(input)) {
    if (!VERIFICATION_INPUT_KEYS.has(key)) {
      throw verificationError(`verification.request.${key}`, `unsupported field ${key}`);
    }
  }
  if (!isValidCheckName(input.checkName)) {
    throw verificationError("verification.checkName", "checkName must match [a-z0-9-]+");
  }
  if (!isValidRunId(input.runId)) {
    throw verificationError(
      "verification.runId",
      "runId must match [A-Za-z0-9][A-Za-z0-9_-]{0,127}",
    );
  }
  const sandboxRequest = validateSandboxRequest({
    argv: input.argv,
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
    ...(input.maxOutputBytes !== undefined ? { maxOutputBytes: input.maxOutputBytes } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
  if (input.treeKind !== "subject" && input.treeKind !== "candidate") {
    throw verificationError("verification.treeKind", "must be subject or candidate");
  }
  const treeKind = input.treeKind;
  const commitSha = requireGitSha(input.commitSha, "verification.commitSha");
  const baseCommitSha = requireGitSha(input.baseCommitSha, "verification.baseCommitSha");
  const subjectTreeSha = requireGitSha(input.subjectTreeSha, "verification.subjectTreeSha");
  let candidateTreeSha: string | undefined;
  if (input.candidateTreeSha !== undefined) {
    candidateTreeSha = requireGitSha(input.candidateTreeSha, "verification.candidateTreeSha");
  }
  if (treeKind === "candidate" && candidateTreeSha === undefined) {
    throw verificationError(
      "verification.candidateTreeSha",
      "candidateTreeSha is required when treeKind is candidate",
    );
  }
  const boundTreeSha = treeKind === "candidate" ? (candidateTreeSha as string) : subjectTreeSha;
  const normalized: NormalizedVerificationCheckInput = {
    checkName: input.checkName,
    argv: sandboxRequest.argv,
    cwd: sandboxRequest.cwd,
    timeoutMs: sandboxRequest.timeoutMs,
    maxOutputBytes: sandboxRequest.maxOutputBytes,
    commitSha,
    baseCommitSha,
    treeKind,
    subjectTreeSha,
    boundTreeSha,
    runId: input.runId,
  };
  if (sandboxRequest.signal !== undefined) {
    normalized.signal = sandboxRequest.signal;
  }
  if (candidateTreeSha !== undefined) {
    normalized.candidateTreeSha = candidateTreeSha;
  }
  return normalized;
}

export function verificationEvidencePath(boundTreeSha: string, runId: string): string {
  if (!isValidGitSha(boundTreeSha)) {
    throw verificationError("verification.boundTreeSha", "must be a 40-character Git SHA");
  }
  if (!isValidRunId(runId)) {
    throw verificationError(
      "verification.runId",
      "runId must match [A-Za-z0-9][A-Za-z0-9_-]{0,127}",
    );
  }
  return `.loom/evidence/verification/${boundTreeSha}-${runId}.json`;
}

function validateRunResult(value: unknown): VerificationRunResultInput {
  if (!isRecord(value)) {
    throw verificationError("verification.run", "run result must be an object");
  }
  const exitCode = value.exitCode;
  if (exitCode !== null && (typeof exitCode !== "number" || !Number.isInteger(exitCode))) {
    throw verificationError("verification.run.exitCode", "must be an integer or null");
  }
  const signal = value.signal;
  if (signal !== null && (typeof signal !== "string" || signal.length === 0)) {
    throw verificationError("verification.run.signal", "must be a signal name or null");
  }
  for (const key of ["stdout", "stderr", "outputSummary", "startedAt", "finishedAt"] as const) {
    if (typeof value[key] !== "string") {
      throw verificationError(`verification.run.${key}`, "must be a string");
    }
  }
  for (const key of ["timedOut", "aborted", "truncated"] as const) {
    if (typeof value[key] !== "boolean") {
      throw verificationError(`verification.run.${key}`, "must be a boolean");
    }
  }
  if (typeof value.durationMs !== "number" || !Number.isFinite(value.durationMs)) {
    throw verificationError("verification.run.durationMs", "must be a finite number");
  }
  return value as unknown as VerificationRunResultInput;
}

function summarizeOutput(run: VerificationRunResultInput): string {
  const markers: string[] = [];
  if (run.timedOut) {
    markers.push("[timed out]");
  }
  if (run.aborted) {
    markers.push("[aborted]");
  }
  if (run.signal !== null) {
    markers.push(`[signal ${run.signal}]`);
  }
  if (run.truncated) {
    markers.push("[truncated]");
  }
  const redacted = redactSecrets(run.outputSummary);
  if (markers.length === 0) {
    return redacted;
  }
  return redacted.length > 0 ? `${redacted}\n${markers.join(" ")}` : markers.join(" ");
}

export function buildVerificationPayload(input: Record<string, unknown>): VerificationPayload {
  if (!isRecord(input)) {
    throw verificationError("verification.request", "input must be an object");
  }
  const rawInput: Record<string, unknown> = {
    checkName: input.checkName,
    argv: input.argv,
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
    commitSha: input.commitSha,
    baseCommitSha: input.baseCommitSha,
    treeKind: input.treeKind,
    subjectTreeSha: input.subjectTreeSha,
    runId: input.runId,
  };
  if (input.maxOutputBytes !== undefined) {
    rawInput.maxOutputBytes = input.maxOutputBytes;
  }
  if (input.signal !== undefined) {
    rawInput.signal = input.signal;
  }
  if (input.candidateTreeSha !== undefined) {
    rawInput.candidateTreeSha = input.candidateTreeSha;
  }
  const normalized = validateVerificationCheckInput(rawInput);
  const run = validateRunResult(input.run);
  const passed = run.exitCode === 0 && run.signal === null && !run.timedOut && !run.aborted;
  const payload: VerificationPayload = {
    checkName: normalized.checkName,
    command: normalized.argv,
    exitCode: typeof run.exitCode === "number" ? run.exitCode : 1,
    passed,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    commitSha: normalized.commitSha,
    baseCommitSha: normalized.baseCommitSha,
    treeKind: normalized.treeKind,
    boundTreeSha: normalized.boundTreeSha,
    subjectTreeSha: normalized.subjectTreeSha,
    outputSummary: summarizeOutput(run),
    runId: normalized.runId,
  };
  if (normalized.candidateTreeSha !== undefined) {
    payload.candidateTreeSha = normalized.candidateTreeSha;
  }
  validateVerificationPayload(payload);
  return payload;
}
