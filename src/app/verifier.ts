import { randomUUID } from "node:crypto";

import { VerificationError } from "../core/errors.ts";
import type { GitPort } from "../ports/git.ts";
import type { ClockPort } from "../ports/clock.ts";

const PR_TYPES = new Set([
  "approval",
  "planning",
  "analysis",
  "task",
  "release-prep",
  "release",
  "sync",
]);
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const VERSION_PATTERN = /^v\d+\.\d+\.\d+$/;
const CHECK_NAME_PATTERN = /^[a-z0-9-]+$/;

export interface VerifierCheckConfig {
  name: string;
  argv: string[];
  requiredFor: string[];
  timeoutMs: number;
  maxOutputBytes?: number;
  redFailure?: Record<string, unknown>;
}

export interface VerifierConfigLike {
  checks: VerifierCheckConfig[];
}

export interface VerificationProducerLike {
  runCheck(input: Record<string, unknown>): Promise<{
    envelope: Record<string, unknown>;
    payload: Record<string, unknown>;
    evidencePath: string;
    run: Record<string, unknown>;
  }>;
}

export interface VerifierOptions {
  config: VerifierConfigLike;
  git: Pick<GitPort, "subjectTreeSha" | "candidateTreeSha">;
  producer: VerificationProducerLike;
  clock?: ClockPort;
}

export interface VerificationRequest {
  worktreeDir: string;
  commitSha: string;
  baseCommitSha: string;
  treeKind?: "subject" | "candidate";
  version?: string;
  checks?: string[];
  prTypes?: string[];
  runId?: string;
  signal?: AbortSignal;
}

export interface VerifierCheckResult {
  checkName: string;
  passed: boolean;
  exitCode: number;
  evidencePath: string;
  envelope: Record<string, unknown>;
  payload: Record<string, unknown>;
  run: Record<string, unknown>;
}

export interface VerifierResult {
  commitSha: string;
  baseCommitSha: string;
  treeKind: "subject" | "candidate";
  subjectTreeSha: string;
  candidateTreeSha?: string;
  passed: boolean;
  failedChecks: string[];
  results: VerifierCheckResult[];
  evidencePaths: string[];
}

function invalid(path: string, message: string): VerificationError {
  return new VerificationError(message, {
    path,
    nextAction: "Provide a valid verifier configuration or verification request and retry.",
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGitSha(value: unknown): value is string {
  return typeof value === "string" && GIT_SHA_PATTERN.test(value);
}

function validateCheckConfig(raw: unknown, index: number): VerifierCheckConfig {
  const path = `verification.config.checks[${index}]`;
  if (!isRecord(raw)) {
    throw invalid(path, `${path} must be an object`);
  }
  if (typeof raw.name !== "string" || !CHECK_NAME_PATTERN.test(raw.name)) {
    throw invalid(`${path}.name`, `${path}.name must match [a-z0-9-]+`);
  }
  if (
    !Array.isArray(raw.argv) ||
    raw.argv.length === 0 ||
    raw.argv.some((arg) => typeof arg !== "string" || arg.trim().length === 0)
  ) {
    throw invalid(`${path}.argv`, `${path}.argv must be a non-empty array of strings`);
  }
  if (
    !Array.isArray(raw.requiredFor) ||
    raw.requiredFor.some((type) => typeof type !== "string" || !PR_TYPES.has(type))
  ) {
    throw invalid(`${path}.requiredFor`, `${path}.requiredFor must contain valid PR types`);
  }
  if (typeof raw.timeoutMs !== "number" || !Number.isInteger(raw.timeoutMs) || raw.timeoutMs < 1) {
    throw invalid(`${path}.timeoutMs`, `${path}.timeoutMs must be a positive integer`);
  }
  const check: VerifierCheckConfig = {
    name: raw.name,
    argv: raw.argv as string[],
    requiredFor: raw.requiredFor as string[],
    timeoutMs: raw.timeoutMs,
  };
  if (raw.maxOutputBytes !== undefined) {
    if (
      typeof raw.maxOutputBytes !== "number" ||
      !Number.isInteger(raw.maxOutputBytes) ||
      raw.maxOutputBytes < 1
    ) {
      throw invalid(`${path}.maxOutputBytes`, `${path}.maxOutputBytes must be a positive integer`);
    }
    check.maxOutputBytes = raw.maxOutputBytes;
  }
  if (raw.redFailure !== undefined) {
    if (!isRecord(raw.redFailure)) {
      throw invalid(`${path}.redFailure`, `${path}.redFailure must be an object`);
    }
    check.redFailure = raw.redFailure;
  }
  return check;
}

function validateConfig(raw: unknown): { checks: VerifierCheckConfig[] } {
  if (!isRecord(raw)) {
    throw invalid("verification.config", "config must be an object");
  }
  if (!Array.isArray(raw.checks) || raw.checks.length === 0) {
    throw invalid("verification.config.checks", "config.checks must be a non-empty array");
  }
  const checks = raw.checks.map((check, index) => validateCheckConfig(check, index));
  const names = new Set<string>();
  for (const check of checks) {
    if (names.has(check.name)) {
      throw invalid("verification.config.checks", `duplicate check name ${check.name}`);
    }
    names.add(check.name);
  }
  return { checks };
}

export class Verifier {
  readonly #checks: VerifierCheckConfig[];
  readonly #checkNames: Map<string, VerifierCheckConfig>;
  readonly #git: Pick<GitPort, "subjectTreeSha" | "candidateTreeSha">;
  readonly #producer: VerificationProducerLike;
  readonly #clock?: ClockPort;

  constructor(options: VerifierOptions) {
    if (!isRecord(options)) {
      throw invalid("verification.options", "Verifier options are required");
    }
    const config = validateConfig(options.config);
    if (
      !isRecord(options.git) ||
      typeof options.git.subjectTreeSha !== "function" ||
      typeof options.git.candidateTreeSha !== "function"
    ) {
      throw invalid("verification.git", "git must implement subjectTreeSha and candidateTreeSha");
    }
    if (!isRecord(options.producer) || typeof options.producer.runCheck !== "function") {
      throw invalid("verification.producer", "producer must implement runCheck");
    }
    if (options.clock !== undefined && typeof options.clock?.now !== "function") {
      throw invalid("verification.clock", "clock must implement ClockPort.now");
    }
    this.#checks = config.checks;
    this.#checkNames = new Map(config.checks.map((check) => [check.name, check]));
    this.#git = options.git;
    this.#producer = options.producer;
    this.#clock = options.clock;
  }

  async verify(rawRequest: VerificationRequest): Promise<VerifierResult> {
    if (!isRecord(rawRequest)) {
      throw invalid("verification.request", "verification request must be an object");
    }
    const request = rawRequest as unknown as Record<string, unknown>;
    if (typeof request.worktreeDir !== "string" || request.worktreeDir.trim().length === 0) {
      throw invalid("verification.worktreeDir", "worktreeDir must be a non-empty path");
    }
    if (!isGitSha(request.commitSha)) {
      throw invalid("verification.commitSha", "commitSha must be a 40-character lowercase Git SHA");
    }
    if (!isGitSha(request.baseCommitSha)) {
      throw invalid(
        "verification.baseCommitSha",
        "baseCommitSha must be a 40-character lowercase Git SHA",
      );
    }
    const treeKind = request.treeKind ?? "subject";
    if (treeKind !== "subject" && treeKind !== "candidate") {
      throw invalid("verification.treeKind", "treeKind must be subject or candidate");
    }
    if (request.version !== undefined && typeof request.version !== "string") {
      throw invalid("verification.version", "version must be a string");
    }
    if (treeKind === "candidate") {
      if (typeof request.version !== "string" || !VERSION_PATTERN.test(request.version)) {
        throw invalid(
          "verification.version",
          "candidate verification requires a vMAJOR.MINOR.PATCH version",
        );
      }
    }
    let runBaseId: string;
    if (request.runId !== undefined) {
      if (typeof request.runId !== "string" || !RUN_ID_PATTERN.test(request.runId)) {
        throw invalid("verification.runId", "runId must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$");
      }
      runBaseId = request.runId;
    } else {
      runBaseId = `run-${this.#clock ? this.#clock.now().getTime().toString(36) : randomUUID()}`;
    }
    if (request.signal !== undefined && !isRecord(request.signal)) {
      throw invalid("verification.signal", "signal must be an AbortSignal");
    }

    if (request.checks !== undefined && request.prTypes !== undefined) {
      throw invalid("verification.selection", "checks and prTypes are mutually exclusive");
    }
    let selected: VerifierCheckConfig[];
    if (request.checks !== undefined) {
      if (!Array.isArray(request.checks) || request.checks.length === 0) {
        throw invalid("verification.checks", "checks must be a non-empty array");
      }
      const seen = new Set<string>();
      selected = [];
      for (const rawName of request.checks) {
        if (typeof rawName !== "string" || seen.has(rawName)) {
          throw invalid("verification.checks", "checks must be unique check names");
        }
        seen.add(rawName);
        const check = this.#checkNames.get(rawName);
        if (!check) {
          throw invalid("verification.checks", `unknown configured check: ${rawName}`);
        }
        selected.push(check);
      }
    } else if (request.prTypes !== undefined) {
      if (!Array.isArray(request.prTypes) || request.prTypes.length === 0) {
        throw invalid("verification.prTypes", "prTypes must be a non-empty array");
      }
      const seen = new Set<string>();
      for (const prType of request.prTypes) {
        if (typeof prType !== "string" || !PR_TYPES.has(prType) || seen.has(prType)) {
          throw invalid("verification.prTypes", `invalid or duplicate PR type: ${String(prType)}`);
        }
        seen.add(prType);
      }
      selected = this.#checks.filter((check) =>
        check.requiredFor.some((type) => (request.prTypes as string[]).includes(type)),
      );
      if (selected.length === 0) {
        throw invalid(
          "verification.prTypes",
          "no configured checks are required for the requested PR types",
        );
      }
    } else {
      selected = [...this.#checks];
    }

    const worktreeDir = request.worktreeDir;
    const commitSha = request.commitSha;
    const baseCommitSha = request.baseCommitSha;
    let subjectTreeSha: string;
    try {
      subjectTreeSha = await this.#git.subjectTreeSha(worktreeDir, commitSha);
    } catch (error) {
      throw invalid(
        "verification.subjectTreeSha",
        `Unable to compute subject tree: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!isGitSha(subjectTreeSha)) {
      throw invalid(
        "verification.subjectTreeSha",
        "subject tree SHA must be a 40-character lowercase Git SHA",
      );
    }
    let candidateTreeSha: string | undefined;
    if (treeKind === "candidate") {
      try {
        candidateTreeSha = await this.#git.candidateTreeSha(
          worktreeDir,
          commitSha,
          request.version as string,
        );
      } catch (error) {
        throw invalid(
          "verification.candidateTreeSha",
          `Unable to compute candidate tree: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!isGitSha(candidateTreeSha)) {
        throw invalid(
          "verification.candidateTreeSha",
          "candidate tree SHA must be a 40-character lowercase Git SHA",
        );
      }
    }

    const results: VerifierCheckResult[] = [];
    const failedChecks: string[] = [];
    const evidencePaths: string[] = [];
    for (const check of selected) {
      const runId = `${runBaseId}-${check.name}`;
      const input: Record<string, unknown> = {
        cwd: worktreeDir,
        checkName: check.name,
        argv: [...check.argv],
        timeoutMs: check.timeoutMs,
        ...(check.maxOutputBytes !== undefined ? { maxOutputBytes: check.maxOutputBytes } : {}),
        commitSha,
        baseCommitSha,
        treeKind,
        subjectTreeSha,
        ...(candidateTreeSha !== undefined ? { candidateTreeSha } : {}),
        runId,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      };
      const produced = await this.#producer.runCheck(input);
      if (
        !isRecord(produced) ||
        !isRecord(produced.payload) ||
        typeof produced.evidencePath !== "string"
      ) {
        throw invalid(
          "verification.producer.result",
          "Verification producer returned an invalid result",
        );
      }
      const passed = produced.payload.passed === true;
      const exitCode =
        typeof produced.payload.exitCode === "number" ? produced.payload.exitCode : passed ? 0 : 1;
      if (!passed) {
        failedChecks.push(check.name);
      }
      evidencePaths.push(produced.evidencePath);
      results.push({
        checkName: check.name,
        passed,
        exitCode,
        evidencePath: produced.evidencePath,
        envelope: produced.envelope,
        payload: produced.payload,
        run: produced.run,
      });
    }
    const result: VerifierResult = {
      commitSha,
      baseCommitSha,
      treeKind,
      subjectTreeSha,
      ...(candidateTreeSha !== undefined ? { candidateTreeSha } : {}),
      passed: failedChecks.length === 0,
      failedChecks,
      results,
      evidencePaths,
    };
    return result;
  }
}
