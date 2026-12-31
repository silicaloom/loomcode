import { CHECK_KINDS, type Check, type CheckKind } from "./config.ts";

export const VERIFICATION_EVIDENCE_VERSION = 1;

export interface VerificationCheckResult {
  name: string;
  kind: CheckKind;
  command: string;
  exitCode: number | null;
  stdoutDigest: string;
  stderrDigest: string;
}

export interface VerificationEvidence {
  schemaVersion: 1;
  storyId: number;
  commit: string;
  configHash: string;
  recordedAt: string;
  checks: VerificationCheckResult[];
}

export interface RedTestEvidence {
  schemaVersion: 1;
  storyId: number;
  commit: string;
  configHash: string;
  recordedAt: string;
  failedChecks: VerificationCheckResult[];
}

export type ParseRedTestEvidenceResult =
  { ok: true; evidence: RedTestEvidence } | { ok: false; error: string };

export interface ExpectedRedTestEvidence {
  storyId: number;
  configHash: string;
  checks: readonly Check[];
  redCommitIsAncestor: boolean;
}

export type RedValidationFailureReason =
  "story-mismatch" | "config-mismatch" | "red-not-ancestor" | "checks-mismatch";

export type ValidateRedTestEvidenceResult =
  { ok: true } | { ok: false; reason: RedValidationFailureReason; message: string };

export type ParseVerificationEvidenceResult =
  { ok: true; evidence: VerificationEvidence } | { ok: false; error: string };

export interface ExpectedVerification {
  storyId: number;
  commit: string;
  configHash: string;
  checks: readonly Check[];
}

export type ValidationFailureReason =
  "story-mismatch" | "commit-mismatch" | "config-mismatch" | "checks-mismatch" | "failed-checks";

export type ValidateVerificationResult =
  { ok: true } | { ok: false; reason: ValidationFailureReason; message: string };

const EVIDENCE_FIELDS = new Set([
  "schemaVersion",
  "storyId",
  "commit",
  "configHash",
  "recordedAt",
  "checks",
]);
const RED_EVIDENCE_FIELDS = new Set([
  "schemaVersion",
  "storyId",
  "commit",
  "configHash",
  "recordedAt",
  "failedChecks",
]);
const CHECK_RESULT_FIELDS = new Set([
  "name",
  "kind",
  "command",
  "exitCode",
  "stdoutDigest",
  "stderrDigest",
]);
const CHECK_KIND_SET = new Set<string>(CHECK_KINDS);
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029]/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: string): boolean {
  if (!TIMESTAMP.test(value)) {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
}

function parseCheckResult(
  value: unknown,
  index: number,
  seenNames: Set<string>,
  errors: string[],
  field = "checks",
): VerificationCheckResult | null {
  const prefix = `${field}[${index}]`;
  if (!isRecord(value)) {
    errors.push(`${prefix} must be an object`);
    return null;
  }
  const unknownFields = Object.keys(value).filter((key) => !CHECK_RESULT_FIELDS.has(key));
  if (unknownFields.length > 0) {
    errors.push(`${prefix} has unknown field(s): ${unknownFields.join(", ")}`);
    return null;
  }
  const missingFields = [...CHECK_RESULT_FIELDS].filter((key) => !(key in value));
  if (missingFields.length > 0) {
    errors.push(`${prefix} is missing field(s): ${missingFields.join(", ")}`);
    return null;
  }

  const name = value.name;
  const kind = value.kind;
  const command = value.command;
  const exitCode = value.exitCode;
  const stdoutDigest = value.stdoutDigest;
  const stderrDigest = value.stderrDigest;
  let valid = true;

  if (typeof name !== "string" || name.trim().length === 0) {
    errors.push(`${prefix} name must be a non-empty string`);
    valid = false;
  } else if (CONTROL_CHARACTER.test(name)) {
    errors.push(`${prefix} name must not contain control characters`);
    valid = false;
  }
  if (typeof kind !== "string" || !CHECK_KIND_SET.has(kind)) {
    errors.push(`${prefix} kind must be one of ${CHECK_KINDS.join(", ")}`);
    valid = false;
  }
  if (typeof command !== "string" || command.trim().length === 0) {
    errors.push(`${prefix} command must be a non-empty string`);
    valid = false;
  }
  if (
    exitCode !== null &&
    (typeof exitCode !== "number" || !Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255)
  ) {
    errors.push(`${prefix} exitCode must be null or an integer between 0 and 255`);
    valid = false;
  }
  if (typeof stdoutDigest !== "string" || !SHA256_HEX.test(stdoutDigest)) {
    errors.push(`${prefix} stdoutDigest must be a lowercase SHA-256 hash`);
    valid = false;
  }
  if (typeof stderrDigest !== "string" || !SHA256_HEX.test(stderrDigest)) {
    errors.push(`${prefix} stderrDigest must be a lowercase SHA-256 hash`);
    valid = false;
  }
  if (!valid) {
    return null;
  }

  const trimmedName = (name as string).trim();
  if (seenNames.has(trimmedName)) {
    errors.push(`${prefix} duplicate check name: ${trimmedName}`);
    return null;
  }
  seenNames.add(trimmedName);
  return {
    name: trimmedName,
    kind: kind as CheckKind,
    command: (command as string).trim(),
    exitCode: exitCode as number | null,
    stdoutDigest: stdoutDigest as string,
    stderrDigest: stderrDigest as string,
  };
}

export function parseVerificationEvidence(text: string): ParseVerificationEvidenceResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }
  if (!isRecord(value)) {
    return { ok: false, error: "Verification evidence must be a JSON object" };
  }

  const errors: string[] = [];
  const unknownFields = Object.keys(value).filter((key) => !EVIDENCE_FIELDS.has(key));
  if (unknownFields.length > 0) {
    errors.push(`Unknown field(s): ${unknownFields.join(", ")}`);
  }
  const missingFields = [...EVIDENCE_FIELDS].filter((key) => !(key in value));
  if (missingFields.length > 0) {
    errors.push(`missing field: ${missingFields.join(", ")}`);
  }
  if ("schemaVersion" in value && value.schemaVersion !== VERIFICATION_EVIDENCE_VERSION) {
    errors.push(`schemaVersion must be ${VERIFICATION_EVIDENCE_VERSION}`);
  }
  if (
    "storyId" in value &&
    (typeof value.storyId !== "number" ||
      !Number.isSafeInteger(value.storyId) ||
      value.storyId <= 0)
  ) {
    errors.push("storyId must be a positive integer");
  }
  if ("commit" in value && (typeof value.commit !== "string" || !COMMIT_SHA.test(value.commit))) {
    errors.push("commit must be a lowercase 40-character commit SHA");
  }
  if (
    "configHash" in value &&
    (typeof value.configHash !== "string" || !SHA256_HEX.test(value.configHash))
  ) {
    errors.push("configHash must be a lowercase SHA-256 hash");
  }
  if (
    "recordedAt" in value &&
    (typeof value.recordedAt !== "string" || !isTimestamp(value.recordedAt))
  ) {
    errors.push("recordedAt must be an ISO-8601 UTC timestamp with millisecond precision");
  }

  const checks: VerificationCheckResult[] = [];
  if ("checks" in value) {
    if (!Array.isArray(value.checks)) {
      errors.push("checks must be an array");
    } else if (value.checks.length === 0) {
      errors.push("checks must contain at least one recorded check");
    } else {
      const seenNames = new Set<string>();
      for (const [index, entry] of value.checks.entries()) {
        const parsed = parseCheckResult(entry, index, seenNames, errors);
        if (parsed !== null) {
          checks.push(parsed);
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return {
    ok: true,
    evidence: {
      schemaVersion: 1,
      storyId: value.storyId as number,
      commit: value.commit as string,
      configHash: value.configHash as string,
      recordedAt: value.recordedAt as string,
      checks,
    },
  };
}

export function parseRedTestEvidence(text: string): ParseRedTestEvidenceResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }
  if (!isRecord(value)) {
    return { ok: false, error: "Red-test evidence must be a JSON object" };
  }

  const errors: string[] = [];
  const unknownFields = Object.keys(value).filter((key) => !RED_EVIDENCE_FIELDS.has(key));
  if (unknownFields.length > 0) {
    errors.push(`Unknown field(s): ${unknownFields.join(", ")}`);
  }
  const missingFields = [...RED_EVIDENCE_FIELDS].filter((key) => !(key in value));
  if (missingFields.length > 0) {
    errors.push(`missing field: ${missingFields.join(", ")}`);
  }
  if ("schemaVersion" in value && value.schemaVersion !== VERIFICATION_EVIDENCE_VERSION) {
    errors.push(`schemaVersion must be ${VERIFICATION_EVIDENCE_VERSION}`);
  }
  if (
    "storyId" in value &&
    (typeof value.storyId !== "number" ||
      !Number.isSafeInteger(value.storyId) ||
      value.storyId <= 0)
  ) {
    errors.push("storyId must be a positive integer");
  }
  if ("commit" in value && (typeof value.commit !== "string" || !COMMIT_SHA.test(value.commit))) {
    errors.push("commit must be a lowercase 40-character commit SHA");
  }
  if (
    "configHash" in value &&
    (typeof value.configHash !== "string" || !SHA256_HEX.test(value.configHash))
  ) {
    errors.push("configHash must be a lowercase SHA-256 hash");
  }
  if (
    "recordedAt" in value &&
    (typeof value.recordedAt !== "string" || !isTimestamp(value.recordedAt))
  ) {
    errors.push("recordedAt must be an ISO-8601 UTC timestamp with millisecond precision");
  }

  const failedChecks: VerificationCheckResult[] = [];
  if ("failedChecks" in value) {
    if (!Array.isArray(value.failedChecks)) {
      errors.push("failedChecks must be an array");
    } else if (value.failedChecks.length === 0) {
      errors.push("failedChecks must contain at least one recorded check");
    } else {
      const seenNames = new Set<string>();
      for (const [index, entry] of value.failedChecks.entries()) {
        const parsed = parseCheckResult(entry, index, seenNames, errors, "failedChecks");
        if (parsed !== null) {
          if (parsed.kind !== "test") {
            errors.push(`failedChecks[${index}] kind must be test`);
          } else if (parsed.exitCode === 0) {
            errors.push(`failedChecks[${index}] exitCode must be non-zero for a failed check`);
          } else {
            failedChecks.push(parsed);
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return {
    ok: true,
    evidence: {
      schemaVersion: 1,
      storyId: value.storyId as number,
      commit: value.commit as string,
      configHash: value.configHash as string,
      recordedAt: value.recordedAt as string,
      failedChecks,
    },
  };
}

export function serializeRedTestEvidence(evidence: RedTestEvidence): string {
  const canonical = {
    schemaVersion: evidence.schemaVersion,
    storyId: evidence.storyId,
    commit: evidence.commit,
    configHash: evidence.configHash,
    recordedAt: evidence.recordedAt,
    failedChecks: evidence.failedChecks.map((check) => ({
      name: check.name,
      kind: check.kind,
      command: check.command,
      exitCode: check.exitCode,
      stdoutDigest: check.stdoutDigest,
      stderrDigest: check.stderrDigest,
    })),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function validateRedTestEvidence(
  evidence: RedTestEvidence,
  expected: ExpectedRedTestEvidence,
): ValidateRedTestEvidenceResult {
  if (evidence.storyId !== expected.storyId) {
    return {
      ok: false,
      reason: "story-mismatch",
      message: `Red-test evidence is bound to story ${evidence.storyId}, expected ${expected.storyId}.`,
    };
  }
  if (evidence.configHash !== expected.configHash) {
    return {
      ok: false,
      reason: "config-mismatch",
      message: `Red-test evidence is bound to config hash ${evidence.configHash}, expected ${expected.configHash}.`,
    };
  }
  if (!expected.redCommitIsAncestor) {
    return {
      ok: false,
      reason: "red-not-ancestor",
      message: `Red-test evidence commit ${evidence.commit} is not an ancestor of the verified commit.`,
    };
  }
  for (const recorded of evidence.failedChecks) {
    const configured = expected.checks.find((check) => check.name === recorded.name);
    if (
      configured === undefined ||
      configured.kind !== recorded.kind ||
      configured.command !== recorded.command
    ) {
      return {
        ok: false,
        reason: "checks-mismatch",
        message:
          configured === undefined
            ? `Red-test evidence check '${recorded.name}' is no longer configured.`
            : `Red-test evidence check '${recorded.name}' does not match the configured check.`,
      };
    }
  }
  if (!evidence.failedChecks.some((check) => check.exitCode !== 0)) {
    return {
      ok: false,
      reason: "checks-mismatch",
      message: "Red-test evidence must record at least one failed test check.",
    };
  }
  return { ok: true };
}

export function serializeVerificationEvidence(evidence: VerificationEvidence): string {
  const canonical = {
    schemaVersion: evidence.schemaVersion,
    storyId: evidence.storyId,
    commit: evidence.commit,
    configHash: evidence.configHash,
    recordedAt: evidence.recordedAt,
    checks: evidence.checks.map((check) => ({
      name: check.name,
      kind: check.kind,
      command: check.command,
      exitCode: check.exitCode,
      stdoutDigest: check.stdoutDigest,
      stderrDigest: check.stderrDigest,
    })),
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function isVerificationPassed(evidence: VerificationEvidence): boolean {
  return evidence.checks.every((check) => check.exitCode === 0);
}

export function formatCheckStatus(check: { exitCode: number | null }): string {
  return check.exitCode === null ? "terminated by signal" : `exit ${check.exitCode}`;
}

export function validateVerificationEvidence(
  evidence: VerificationEvidence,
  expected: ExpectedVerification,
): ValidateVerificationResult {
  if (evidence.storyId !== expected.storyId) {
    return {
      ok: false,
      reason: "story-mismatch",
      message: `Verification evidence is bound to story ${evidence.storyId}, expected ${expected.storyId}.`,
    };
  }
  if (evidence.commit !== expected.commit) {
    return {
      ok: false,
      reason: "commit-mismatch",
      message: `Verification evidence is bound to commit ${evidence.commit}, expected ${expected.commit}.`,
    };
  }
  if (evidence.configHash !== expected.configHash) {
    return {
      ok: false,
      reason: "config-mismatch",
      message: `Verification evidence is bound to config hash ${evidence.configHash}, expected ${expected.configHash}.`,
    };
  }
  if (evidence.checks.length !== expected.checks.length) {
    return {
      ok: false,
      reason: "checks-mismatch",
      message: `Verification evidence records ${evidence.checks.length} check(s), expected ${expected.checks.length}.`,
    };
  }
  for (const [index, expectedCheck] of expected.checks.entries()) {
    const recorded = evidence.checks[index];
    if (
      recorded === undefined ||
      recorded.name !== expectedCheck.name ||
      recorded.kind !== expectedCheck.kind ||
      recorded.command !== expectedCheck.command
    ) {
      return {
        ok: false,
        reason: "checks-mismatch",
        message: `Verification evidence check ${index + 1} does not match configured check ${expectedCheck.name}.`,
      };
    }
  }
  const failed = evidence.checks.filter((check) => check.exitCode !== 0);
  if (failed.length > 0) {
    const names = failed
      .map((check) => `${check.name} (exit ${String(check.exitCode)})`)
      .join(", ");
    return {
      ok: false,
      reason: "failed-checks",
      message: `Verification checks failed: ${names}.`,
    };
  }
  return { ok: true };
}
