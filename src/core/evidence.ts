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

export interface EvidenceEnvelope {
  schemaVersion: 1;
  storyId: number;
  commit: string;
  configHash: string;
  recordedAt: string;
}

export interface VerificationEvidence extends EvidenceEnvelope {
  checks: VerificationCheckResult[];
}

export interface RedTestEvidence extends EvidenceEnvelope {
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

const ENVELOPE_FIELDS = ["schemaVersion", "storyId", "commit", "configHash", "recordedAt"] as const;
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

function parseEvidenceObject<TPayload>(
  text: string,
  label: string,
  extraFields: readonly string[],
  parsePayload: (value: Record<string, unknown>, errors: string[]) => TPayload,
): { ok: true; envelope: EvidenceEnvelope; payload: TPayload } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }
  if (!isRecord(value)) {
    return { ok: false, error: `${label} must be a JSON object` };
  }

  const allowedFields = new Set<string>([...ENVELOPE_FIELDS, ...extraFields]);
  const errors: string[] = [];
  const unknownFields = Object.keys(value).filter((key) => !allowedFields.has(key));
  if (unknownFields.length > 0) {
    errors.push(`Unknown field(s): ${unknownFields.join(", ")}`);
  }
  const missingFields = [...allowedFields].filter((key) => !(key in value));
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

  const payload = parsePayload(value, errors);
  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return {
    ok: true,
    envelope: {
      schemaVersion: 1,
      storyId: value.storyId as number,
      commit: value.commit as string,
      configHash: value.configHash as string,
      recordedAt: value.recordedAt as string,
    },
    payload,
  };
}

function parseCheckResultList(
  value: Record<string, unknown>,
  field: string,
  errors: string[],
  validateEntry?: (parsed: VerificationCheckResult, index: number, errors: string[]) => boolean,
): VerificationCheckResult[] {
  const results: VerificationCheckResult[] = [];
  if (!(field in value)) {
    return results;
  }
  const rawList = value[field];
  if (!Array.isArray(rawList)) {
    errors.push(`${field} must be an array`);
  } else if (rawList.length === 0) {
    errors.push(`${field} must contain at least one recorded check`);
  } else {
    const seenNames = new Set<string>();
    for (const [index, entry] of rawList.entries()) {
      const parsed = parseCheckResult(entry, index, seenNames, errors, field);
      if (
        parsed !== null &&
        (validateEntry === undefined || validateEntry(parsed, index, errors))
      ) {
        results.push(parsed);
      }
    }
  }
  return results;
}

function serializeCheckResult(check: VerificationCheckResult): VerificationCheckResult {
  return {
    name: check.name,
    kind: check.kind,
    command: check.command,
    exitCode: check.exitCode,
    stdoutDigest: check.stdoutDigest,
    stderrDigest: check.stderrDigest,
  };
}

function serializeEvidenceObject<TPayload extends Record<string, unknown>>(
  envelope: EvidenceEnvelope,
  payload: TPayload,
): string {
  const canonical = {
    schemaVersion: envelope.schemaVersion,
    storyId: envelope.storyId,
    commit: envelope.commit,
    configHash: envelope.configHash,
    recordedAt: envelope.recordedAt,
    ...payload,
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function parseVerificationEvidence(text: string): ParseVerificationEvidenceResult {
  const parsed = parseEvidenceObject(text, "Verification evidence", ["checks"], (value, errors) =>
    parseCheckResultList(value, "checks", errors),
  );
  if (!parsed.ok) {
    return parsed;
  }
  return {
    ok: true,
    evidence: {
      ...parsed.envelope,
      checks: parsed.payload,
    },
  };
}

export function parseRedTestEvidence(text: string): ParseRedTestEvidenceResult {
  const parsed = parseEvidenceObject(text, "Red-test evidence", ["failedChecks"], (value, errors) =>
    parseCheckResultList(value, "failedChecks", errors, (entry, index, listErrors) => {
      if (entry.kind !== "test") {
        listErrors.push(`failedChecks[${index}] kind must be test`);
        return false;
      }
      if (entry.exitCode === 0) {
        listErrors.push(`failedChecks[${index}] exitCode must be non-zero for a failed check`);
        return false;
      }
      return true;
    }),
  );
  if (!parsed.ok) {
    return parsed;
  }
  return {
    ok: true,
    evidence: {
      ...parsed.envelope,
      failedChecks: parsed.payload,
    },
  };
}

export function serializeRedTestEvidence(evidence: RedTestEvidence): string {
  return serializeEvidenceObject(evidence, {
    failedChecks: evidence.failedChecks.map(serializeCheckResult),
  });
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
  return serializeEvidenceObject(evidence, {
    checks: evidence.checks.map(serializeCheckResult),
  });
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
    const names = failed.map((check) => `${check.name} (${formatCheckStatus(check)})`).join(", ");
    return {
      ok: false,
      reason: "failed-checks",
      message: `Verification checks failed: ${names}.`,
    };
  }
  return { ok: true };
}

export const REVIEWER_AGENT_TYPE = "loomcode:reviewer";

export const BLOCKING_CATEGORIES = [
  "acceptance-criteria",
  "security",
  "correctness",
  "tests",
  "evidence",
  "requirements-architecture",
  "documentation",
  "uncertainty",
] as const;

export const NON_BLOCKING_CATEGORIES = [
  "style",
  "naming",
  "formatting",
  "refactoring",
  "performance",
  "alternative-design",
  "documentation-wording",
  "pre-existing",
  "other",
] as const;

export type BlockingCategory = (typeof BLOCKING_CATEGORIES)[number];
export type NonBlockingCategory = (typeof NON_BLOCKING_CATEGORIES)[number];
export type ReviewFindingSeverity = "blocking" | "non-blocking";
export type ReviewFindingCategory = BlockingCategory | NonBlockingCategory;
export type ReviewVerdict = "PASS" | "BLOCKING";

export interface ReviewFinding {
  severity: ReviewFindingSeverity;
  category: ReviewFindingCategory;
  summary: string;
  citation: string;
}

export interface ReviewerVerdict {
  storyId: number;
  round: number;
  commit: string;
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
}

export interface ReviewVerdictEvidence extends EvidenceEnvelope {
  round: number;
  agentId: string;
  agentType: typeof REVIEWER_AGENT_TYPE;
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
}

export type ParseReviewerVerdictResult =
  { ok: true; verdict: ReviewerVerdict } | { ok: false; error: string };

export type ParseReviewVerdictEvidenceResult =
  { ok: true; evidence: ReviewVerdictEvidence } | { ok: false; error: string };

export interface ExpectedReviewerVerdictBinding {
  storyId: number;
  round: number;
  commit: string;
}

export type ReviewVerdictBindingFailureReason =
  "story-mismatch" | "round-mismatch" | "commit-mismatch";

export type ValidateReviewerVerdictBindingResult =
  { ok: true } | { ok: false; reason: ReviewVerdictBindingFailureReason; message: string };

export interface ExpectedReviewVerdictEvidence {
  storyId: number;
  commit: string;
  configHash: string;
}

export type ReviewVerdictEvidenceFailureReason =
  "story-mismatch" | "commit-mismatch" | "config-mismatch";

export type ValidateReviewVerdictEvidenceResult =
  { ok: true } | { ok: false; reason: ReviewVerdictEvidenceFailureReason; message: string };

const BLOCKING_CATEGORY_SET = new Set<string>(BLOCKING_CATEGORIES);
const NON_BLOCKING_CATEGORY_SET = new Set<string>(NON_BLOCKING_CATEGORIES);
const REVIEW_VERDICT_FIELDS = new Set(["storyId", "round", "commit", "verdict", "findings"]);
const REVIEW_FINDING_FIELDS = new Set(["severity", "category", "summary", "citation"]);
const REVIEW_VERDICT_EVIDENCE_FIELDS = [
  "round",
  "agentId",
  "agentType",
  "verdict",
  "findings",
] as const;
const POSITIVE_INTEGER = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function parseReviewFinding(value: unknown, index: number, errors: string[]): ReviewFinding | null {
  const prefix = `findings[${index}]`;
  if (!isRecord(value)) {
    errors.push(`${prefix} must be an object`);
    return null;
  }
  const unknownFields = Object.keys(value).filter((key) => !REVIEW_FINDING_FIELDS.has(key));
  if (unknownFields.length > 0) {
    errors.push(`${prefix} has unknown field(s): ${unknownFields.join(", ")}`);
  }
  const missingFields = [...REVIEW_FINDING_FIELDS].filter((key) => !(key in value));
  if (missingFields.length > 0) {
    errors.push(`${prefix} is missing field(s): ${missingFields.join(", ")}`);
  }
  if (unknownFields.length > 0 || missingFields.length > 0) {
    return null;
  }

  const severity = value.severity;
  const category = value.category;
  const summary = value.summary;
  const citation = value.citation;
  let valid = true;
  if (severity !== "blocking" && severity !== "non-blocking") {
    errors.push(`${prefix} severity must be blocking or non-blocking`);
    valid = false;
  }
  if (typeof category !== "string") {
    errors.push(`${prefix} category must be a string`);
    valid = false;
  } else if (!BLOCKING_CATEGORY_SET.has(category) && !NON_BLOCKING_CATEGORY_SET.has(category)) {
    errors.push(
      `${prefix} category must be one of ${[...BLOCKING_CATEGORIES, ...NON_BLOCKING_CATEGORIES].join(", ")}`,
    );
    valid = false;
  } else if (severity === "blocking" && !BLOCKING_CATEGORY_SET.has(category)) {
    errors.push(`${prefix} blocking finding must use a blocking category`);
    valid = false;
  } else if (severity === "non-blocking" && !NON_BLOCKING_CATEGORY_SET.has(category)) {
    errors.push(`${prefix} non-blocking finding must use a non-blocking category`);
    valid = false;
  }
  if (typeof summary !== "string" || summary.trim().length === 0) {
    errors.push(`${prefix} summary must be a non-empty string`);
    valid = false;
  } else if (CONTROL_CHARACTER.test(summary)) {
    errors.push(`${prefix} summary must not contain control characters`);
    valid = false;
  }
  if (typeof citation !== "string" || citation.trim().length === 0) {
    errors.push(`${prefix} citation must be a non-empty string`);
    valid = false;
  } else if (CONTROL_CHARACTER.test(citation)) {
    errors.push(`${prefix} citation must not contain control characters`);
    valid = false;
  }
  if (!valid) {
    return null;
  }
  return {
    severity: severity as ReviewFindingSeverity,
    category: category as ReviewFindingCategory,
    summary: summary as string,
    citation: citation as string,
  };
}

function parseFindings(
  value: unknown,
  errors: string[],
  field = "findings",
): ReviewFinding[] | null {
  if (!Array.isArray(value)) {
    errors.push(`${field} must be an array`);
    return null;
  }
  const findings: ReviewFinding[] = [];
  for (const [index, entry] of value.entries()) {
    const parsed = parseReviewFinding(entry, index, errors);
    if (parsed !== null) {
      findings.push(parsed);
    }
  }
  if (findings.length !== value.length) {
    return null;
  }
  return findings;
}

function validateVerdictConsistency(
  verdict: unknown,
  findings: ReviewFinding[] | null,
  errors: string[],
): void {
  if ((verdict !== "PASS" && verdict !== "BLOCKING") || findings === null) {
    return;
  }
  const blockingCount = findings.filter((finding) => finding.severity === "blocking").length;
  if (verdict === "BLOCKING" && blockingCount === 0) {
    errors.push("BLOCKING verdict requires at least one blocking finding");
  }
  if (verdict === "PASS" && blockingCount > 0) {
    errors.push("PASS verdict requires zero blocking findings");
  }
}

function extractVerdictJson(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed.startsWith("```")) {
    const match = /^(`{3,})(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\1$/.exec(trimmed);
    if (match === null) {
      return null;
    }
    return match[2] ?? "";
  }
  return trimmed;
}

export function parseReviewerVerdict(text: string): ParseReviewerVerdictResult {
  const json = extractVerdictJson(text);
  if (json === null) {
    return {
      ok: false,
      error:
        "Reviewer verdict must be one JSON object or a single fenced JSON block with no surrounding prose",
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }
  if (!isRecord(value)) {
    return { ok: false, error: "Reviewer verdict must be a JSON object" };
  }
  const errors: string[] = [];
  const unknownFields = Object.keys(value).filter((key) => !REVIEW_VERDICT_FIELDS.has(key));
  if (unknownFields.length > 0) {
    errors.push(`Unknown field(s): ${unknownFields.join(", ")}`);
  }
  const missingFields = [...REVIEW_VERDICT_FIELDS].filter((key) => !(key in value));
  if (missingFields.length > 0) {
    errors.push(`missing field(s): ${missingFields.join(", ")}`);
  }
  if ("storyId" in value && !POSITIVE_INTEGER(value.storyId)) {
    errors.push("storyId must be a positive integer");
  }
  if ("round" in value && !POSITIVE_INTEGER(value.round)) {
    errors.push("round must be a positive integer");
  }
  if ("commit" in value && (typeof value.commit !== "string" || !COMMIT_SHA.test(value.commit))) {
    errors.push("commit must be a lowercase 40-character commit SHA");
  }
  if ("verdict" in value && value.verdict !== "PASS" && value.verdict !== "BLOCKING") {
    errors.push("verdict must be PASS or BLOCKING");
  }
  let findings: ReviewFinding[] | null = null;
  if ("findings" in value) {
    findings = parseFindings(value.findings, errors);
  }
  if ("verdict" in value) {
    validateVerdictConsistency(value.verdict, findings, errors);
  }
  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return {
    ok: true,
    verdict: {
      storyId: value.storyId as number,
      round: value.round as number,
      commit: value.commit as string,
      verdict: value.verdict as ReviewVerdict,
      findings: findings as ReviewFinding[],
    },
  };
}

export function validateReviewerVerdictBinding(
  verdict: ReviewerVerdict,
  expected: ExpectedReviewerVerdictBinding,
): ValidateReviewerVerdictBindingResult {
  if (verdict.storyId !== expected.storyId) {
    return {
      ok: false,
      reason: "story-mismatch",
      message: `Verdict is bound to story ${verdict.storyId}, expected ${expected.storyId}.`,
    };
  }
  if (verdict.round !== expected.round) {
    return {
      ok: false,
      reason: "round-mismatch",
      message: `Verdict is bound to round ${verdict.round}, expected ${expected.round}.`,
    };
  }
  if (verdict.commit !== expected.commit) {
    return {
      ok: false,
      reason: "commit-mismatch",
      message: `Verdict is bound to commit ${verdict.commit}, expected ${expected.commit}.`,
    };
  }
  return { ok: true };
}

interface ReviewVerdictPayload {
  round: number;
  agentId: string;
  agentType: typeof REVIEWER_AGENT_TYPE;
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
}

export function parseReviewVerdictEvidence(text: string): ParseReviewVerdictEvidenceResult {
  const parsed = parseEvidenceObject(
    text,
    "Review verdict evidence",
    REVIEW_VERDICT_EVIDENCE_FIELDS,
    (value, errors): ReviewVerdictPayload => {
      if ("round" in value && !POSITIVE_INTEGER(value.round)) {
        errors.push("round must be a positive integer");
      }
      if ("agentId" in value) {
        const agentId = value.agentId;
        if (typeof agentId !== "string" || agentId.trim().length === 0) {
          errors.push("agentId must be a non-empty string");
        } else if (CONTROL_CHARACTER.test(agentId)) {
          errors.push("agentId must not contain control characters");
        }
      }
      if ("agentType" in value && value.agentType !== REVIEWER_AGENT_TYPE) {
        errors.push(`agentType must be ${REVIEWER_AGENT_TYPE}`);
      }
      if ("verdict" in value && value.verdict !== "PASS" && value.verdict !== "BLOCKING") {
        errors.push("verdict must be PASS or BLOCKING");
      }
      let findings: ReviewFinding[] | null = null;
      if ("findings" in value) {
        findings = parseFindings(value.findings, errors);
      }
      if ("verdict" in value) {
        validateVerdictConsistency(value.verdict, findings, errors);
      }
      return {
        round: value.round as number,
        agentId: value.agentId as string,
        agentType: value.agentType as typeof REVIEWER_AGENT_TYPE,
        verdict: value.verdict as ReviewVerdict,
        findings: findings ?? [],
      };
    },
  );
  if (!parsed.ok) {
    return parsed;
  }
  return {
    ok: true,
    evidence: {
      ...parsed.envelope,
      round: parsed.payload.round,
      agentId: parsed.payload.agentId,
      agentType: parsed.payload.agentType,
      verdict: parsed.payload.verdict,
      findings: parsed.payload.findings,
    },
  };
}

export function serializeReviewVerdictEvidence(evidence: ReviewVerdictEvidence): string {
  return serializeEvidenceObject(evidence, {
    round: evidence.round,
    agentId: evidence.agentId,
    agentType: evidence.agentType,
    verdict: evidence.verdict,
    findings: evidence.findings.map((finding) => ({
      severity: finding.severity,
      category: finding.category,
      summary: finding.summary,
      citation: finding.citation,
    })),
  });
}

export function validateReviewVerdictEvidence(
  evidence: ReviewVerdictEvidence,
  expected: ExpectedReviewVerdictEvidence,
): ValidateReviewVerdictEvidenceResult {
  if (evidence.storyId !== expected.storyId) {
    return {
      ok: false,
      reason: "story-mismatch",
      message: `Review verdict evidence is bound to story ${evidence.storyId}, expected ${expected.storyId}.`,
    };
  }
  if (evidence.commit !== expected.commit) {
    return {
      ok: false,
      reason: "commit-mismatch",
      message: `Review verdict evidence is bound to commit ${evidence.commit}, expected ${expected.commit}.`,
    };
  }
  if (evidence.configHash !== expected.configHash) {
    return {
      ok: false,
      reason: "config-mismatch",
      message: `Review verdict evidence is bound to config hash ${evidence.configHash}, expected ${expected.configHash}.`,
    };
  }
  return { ok: true };
}
