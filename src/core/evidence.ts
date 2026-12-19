import { createHash } from "node:crypto";

import { EvidenceError } from "./errors.ts";

export const DOMAINS = {
  developerApproval: "loomcode/developer-approval/v1",
  developerAcceptance: "loomcode/developer-acceptance/v1",
  pluginReview: "loomcode/plugin-review/v1",
  pluginVerification: "loomcode/plugin-verification/v1",
  pluginTddRed: "loomcode/plugin-tdd-red/v1",
  pluginTddGate: "loomcode/plugin-tdd-gate/v1",
  pluginVersionValidation: "loomcode/plugin-version-validation/v1",
  pluginTag: "loomcode/plugin-tag/v1",
} as const;

export const SIGNING_DOMAINS: string[] = Object.values(DOMAINS);
const SIGNING_DOMAIN_SET = new Set(SIGNING_DOMAINS);

export interface SignedEnvelope<T = unknown> {
  version: 1;
  domain: string;
  signer: { kind: "developer" | "plugin"; fingerprint: string };
  payload: T;
  signature: string;
}

export interface DeveloperIdentity {
  id: string;
  keyFingerprint: string;
}

export interface ApprovalTarget {
  kind: "approval";
  artifact: string;
  documentId: string;
  revision: number;
  contentSha256: string;
}

export interface AcceptanceTarget {
  kind: "acceptance";
  version: string;
  candidateTreeSha: string;
  releaseBranchHead: string;
}

export type DecisionTarget = ApprovalTarget | AcceptanceTarget;

export interface DeveloperAuthorizationProof {
  proofId: string;
  purpose: "approval" | "acceptance";
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  target: DecisionTarget;
  session: {
    sessionID: string;
    agent: string;
    origin: "interactive-tui" | "interactive-cli";
    metadataInteractive: true;
  };
  origin: "interactive-command";
  toolCallId?: never;
  confirmation: {
    method: "permission-assert" | "form";
    confirmed: true;
    confirmedAt: string;
    nonce: string;
    targetDigest: string;
  };
  developerIdentity: DeveloperIdentity;
  proofSignature: string;
}

export interface ProofValidationContext {
  now: string | Date;
  purpose: string;
  expectedTarget: DecisionTarget;
  authoritativeDeveloperIdentity: DeveloperIdentity;
  interactiveDeveloperAgents: string[];
  orchestrationSessionIds: string[];
  adapterSessionMetadata: Record<string, unknown> | null;
  pluginFingerprint: string;
  verifyPluginSignature(
    domain: string,
    payload: unknown,
    signature: string,
    fingerprint: string,
  ): boolean;
}

export interface ProofValidationResult {
  proof: DeveloperAuthorizationProof;
  proofWithoutSignature: Record<string, unknown>;
  proofDigest: string;
  domain: string;
}

export interface EnvelopeValidationOptions {
  domain?: string;
  signerKind?: "developer" | "plugin";
  fingerprint?: string;
  validatePayload?: (payload: unknown) => void;
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const GIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
const VERSION_PATTERN = /^v\d+\.\d+\.\d+$/;
const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NONCE_PATTERN = /^[0-9a-f]{32,}$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_PROOF_DURATION_MS = 5 * 60 * 1000;

function fail(path: string, message: string): never {
  throw new EvidenceError(`${path}: ${message}`, path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function expectRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    fail(path, "must be a JSON object");
  }
  return value;
}

function expectExactKeys(
  value: Record<string, unknown>,
  path: string,
  required: string[],
  optional: string[] = [],
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(path, `unknown field ${key}`);
    }
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      fail(`${path}.${key}`, `missing required field ${key}`);
    }
  }
}

function expectNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(path, "must be a non-empty string");
  }
  return value;
}

function expectString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    fail(path, "must be a string");
  }
  return value;
}

function expectBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    fail(path, "must be a boolean");
  }
  return value;
}

function expectInteger(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail(path, "must be an integer");
  }
  return value;
}

function expectPositiveInteger(value: unknown, path: string): number {
  const integer = expectInteger(value, path);
  if (integer < 1) {
    fail(path, "must be a positive integer");
  }
  return integer;
}

function expectNonNegativeInteger(value: unknown, path: string): number {
  const integer = expectInteger(value, path);
  if (integer < 0) {
    fail(path, "must be a non-negative integer");
  }
  return integer;
}

function expectSha256(value: unknown, path: string): string {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    fail(path, "must be a 64-character lowercase SHA-256 hex digest");
  }
  return value;
}

function expectGitSha(value: unknown, path: string): string {
  if (typeof value !== "string" || !GIT_SHA_PATTERN.test(value)) {
    fail(path, "must be a 40-character lowercase Git SHA");
  }
  return value;
}

function expectVersion(value: unknown, path: string): string {
  if (typeof value !== "string" || !VERSION_PATTERN.test(value)) {
    fail(path, "must be a version like vMAJOR.MINOR.PATCH");
  }
  return value;
}

function expectTaskId(value: unknown, path: string): string {
  if (typeof value !== "string" || !TASK_ID_PATTERN.test(value)) {
    fail(path, "must match task ID pattern [a-z0-9][a-z0-9-]{0,63}");
  }
  return value;
}

function expectNonce(value: unknown, path: string): string {
  if (typeof value !== "string" || !NONCE_PATTERN.test(value)) {
    fail(path, "must be at least 128 bits of lowercase hex nonce");
  }
  return value;
}

function expectBase64(value: unknown, path: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !BASE64_PATTERN.test(value)
  ) {
    fail(path, "must be non-empty base64");
  }
  return value;
}

function parseTimestamp(value: unknown, path: string): number {
  if (typeof value !== "string" || !ISO_TIMESTAMP_PATTERN.test(value)) {
    fail(path, "must be an ISO-8601 UTC timestamp");
  }
  const milliseconds = Date.parse(value);
  if (Number.isNaN(milliseconds)) {
    fail(path, "must be a valid ISO-8601 UTC timestamp");
  }
  return milliseconds;
}

function expectTimestamp(value: unknown, path: string): string {
  parseTimestamp(value, path);
  return value as string;
}

function expectCommandOrArgv(value: unknown, path: string): string | string[] {
  if (typeof value === "string") {
    if (value.length === 0) {
      fail(path, "command string must be non-empty");
    }
    return value;
  }
  if (!Array.isArray(value) || value.length === 0) {
    fail(path, "must be a non-empty argv array or command string");
  }
  for (let index = 0; index < value.length; index += 1) {
    expectNonEmptyString(value[index], `${path}[${index}]`);
  }
  return value as string[];
}

function expectStringArray(value: unknown, path: string, allowEmpty = false): string[] {
  if (!Array.isArray(value)) {
    fail(path, "must be an array");
  }
  if (!allowEmpty && value.length === 0) {
    fail(path, "must be non-empty");
  }
  for (let index = 0; index < value.length; index += 1) {
    expectNonEmptyString(value[index], `${path}[${index}]`);
  }
  return value as string[];
}

function expectIdentity(value: unknown, path: string): DeveloperIdentity {
  const identity = expectRecord(value, path);
  expectExactKeys(identity, path, ["id", "keyFingerprint"]);
  expectNonEmptyString(identity.id, `${path}.id`);
  expectSha256(identity.keyFingerprint, `${path}.keyFingerprint`);
  return identity as unknown as DeveloperIdentity;
}

function validateDecisionTarget(value: unknown, path: string): DecisionTarget {
  const target = expectRecord(value, path);
  const kind = target.kind;
  if (kind === "approval") {
    expectExactKeys(target, path, ["kind", "artifact", "documentId", "revision", "contentSha256"]);
    expectNonEmptyString(target.artifact, `${path}.artifact`);
    expectNonEmptyString(target.documentId, `${path}.documentId`);
    expectPositiveInteger(target.revision, `${path}.revision`);
    expectSha256(target.contentSha256, `${path}.contentSha256`);
    return target as unknown as ApprovalTarget;
  }
  if (kind === "acceptance") {
    expectExactKeys(target, path, ["kind", "version", "candidateTreeSha", "releaseBranchHead"]);
    expectVersion(target.version, `${path}.version`);
    expectGitSha(target.candidateTreeSha, `${path}.candidateTreeSha`);
    expectGitSha(target.releaseBranchHead, `${path}.releaseBranchHead`);
    return target as unknown as AcceptanceTarget;
  }
  return fail(path, "target must have kind approval or acceptance");
}

export function canonicalJson(value: unknown): string {
  const seen = new Set<object>();
  const serialize = (input: unknown): string => {
    if (input === null) {
      return "null";
    }
    const kind = typeof input;
    if (kind === "string") {
      return JSON.stringify(input);
    }
    if (kind === "boolean") {
      return input ? "true" : "false";
    }
    if (kind === "number") {
      if (!Number.isFinite(input)) {
        fail("$", "canonicalJson does not support non-finite numbers");
      }
      return JSON.stringify(Object.is(input, -0) ? 0 : input);
    }
    if (kind === "undefined" || kind === "function" || kind === "symbol" || kind === "bigint") {
      fail("$", `canonicalJson does not support ${kind} values`);
    }
    if (Array.isArray(input)) {
      if (seen.has(input)) {
        fail("$", "canonicalJson does not support cyclic structures");
      }
      seen.add(input);
      const serialized = `[${input.map((item) => serialize(item)).join(",")}]`;
      seen.delete(input);
      return serialized;
    }
    if (isRecord(input)) {
      if (seen.has(input)) {
        fail("$", "canonicalJson does not support cyclic structures");
      }
      seen.add(input);
      const keys = Object.keys(input).sort();
      const entries = keys.map((key) => `${JSON.stringify(key)}:${serialize(input[key])}`);
      seen.delete(input);
      return `{${entries.join(",")}}`;
    }
    return fail("$", "canonicalJson does not support this value type");
  };
  return serialize(value);
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function signaturePreimage(
  domain: string,
  signer: { kind: string; fingerprint: string },
  payload: unknown,
): string {
  return `${domain}\n${canonicalJson({ signer, payload })}`;
}

export function computeTargetDigest(target: DecisionTarget): string {
  const validated = validateDecisionTarget(target, "$.target");
  return sha256Hex(canonicalJson(validated));
}

export function computeProofDigest(proofWithoutSignature: unknown): string {
  return sha256Hex(canonicalJson(proofWithoutSignature));
}

export function validateSignedEnvelope(
  envelope: unknown,
  options: EnvelopeValidationOptions = {},
): SignedEnvelope<unknown> {
  const record = expectRecord(envelope, "$.envelope");
  expectExactKeys(record, "$.envelope", ["version", "domain", "signer", "payload", "signature"]);
  if (record.version !== 1) {
    fail("$.envelope.version", "must be 1");
  }
  const domain = expectNonEmptyString(record.domain, "$.envelope.domain");
  if (!SIGNING_DOMAIN_SET.has(domain)) {
    fail("$.envelope.domain", `unsupported signing domain ${domain}`);
  }
  const signer = expectRecord(record.signer, "$.envelope.signer");
  expectExactKeys(signer, "$.envelope.signer", ["kind", "fingerprint"]);
  if (signer.kind !== "developer" && signer.kind !== "plugin") {
    fail("$.envelope.signer.kind", "must be developer or plugin");
  }
  expectSha256(signer.fingerprint, "$.envelope.signer.fingerprint");
  const payload = expectRecord(record.payload, "$.envelope.payload");
  expectBase64(record.signature, "$.envelope.signature");

  if (options.domain !== undefined && options.domain !== domain) {
    fail("$.envelope.domain", `domain mismatch: expected ${options.domain}`);
  }
  if (options.signerKind !== undefined && options.signerKind !== signer.kind) {
    fail("$.envelope.signer.kind", `signer kind mismatch: expected ${options.signerKind}`);
  }
  if (options.fingerprint !== undefined && options.fingerprint !== signer.fingerprint) {
    fail("$.envelope.signer.fingerprint", "signer fingerprint mismatch");
  }
  if (options.validatePayload) {
    try {
      options.validatePayload(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fail("$.envelope.payload", `payload validation failed: ${message}`);
    }
  }
  return record as unknown as SignedEnvelope<unknown>;
}

export function verifySignedEnvelope(
  envelope: unknown,
  verifier: (domain: string, payload: unknown, signature: string, fingerprint: string) => boolean,
  options: EnvelopeValidationOptions = {},
): SignedEnvelope<unknown> {
  const validated = validateSignedEnvelope(envelope, options);
  let verified = false;
  try {
    verified = verifier(
      validated.domain,
      validated.payload,
      validated.signature,
      validated.signer.fingerprint,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail("$.envelope.signature", `signature verification failed: ${message}`);
  }
  if (!verified) {
    fail("$.envelope.signature", "signature verification failed");
  }
  return validated;
}

function validateApprover(value: unknown, path: string): DeveloperIdentity {
  return expectIdentity(value, path);
}

export function validateApprovalPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.approval");
  expectExactKeys(payload, "$.approval", [
    "artifact",
    "documentId",
    "revision",
    "contentSha256",
    "commitSha",
    "baseCommitSha",
    "prNumber",
    "approver",
    "proofId",
    "nonce",
    "proofDigest",
    "approvedAt",
  ]);
  expectNonEmptyString(payload.artifact, "$.approval.artifact");
  expectNonEmptyString(payload.documentId, "$.approval.documentId");
  expectPositiveInteger(payload.revision, "$.approval.revision");
  expectSha256(payload.contentSha256, "$.approval.contentSha256");
  expectGitSha(payload.commitSha, "$.approval.commitSha");
  expectGitSha(payload.baseCommitSha, "$.approval.baseCommitSha");
  expectPositiveInteger(payload.prNumber, "$.approval.prNumber");
  validateApprover(payload.approver, "$.approval.approver");
  expectNonEmptyString(payload.proofId, "$.approval.proofId");
  expectNonce(payload.nonce, "$.approval.nonce");
  expectSha256(payload.proofDigest, "$.approval.proofDigest");
  expectTimestamp(payload.approvedAt, "$.approval.approvedAt");
  return payload;
}

export function validateAcceptancePayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.acceptance");
  expectExactKeys(payload, "$.acceptance", [
    "version",
    "candidateTreeSha",
    "releaseBranchHead",
    "baseCommitSha",
    "approver",
    "proofId",
    "nonce",
    "proofDigest",
    "acceptedAt",
    "scenarios",
    "prNumber",
  ]);
  expectVersion(payload.version, "$.acceptance.version");
  expectGitSha(payload.candidateTreeSha, "$.acceptance.candidateTreeSha");
  expectGitSha(payload.releaseBranchHead, "$.acceptance.releaseBranchHead");
  expectGitSha(payload.baseCommitSha, "$.acceptance.baseCommitSha");
  validateApprover(payload.approver, "$.acceptance.approver");
  expectNonEmptyString(payload.proofId, "$.acceptance.proofId");
  expectNonce(payload.nonce, "$.acceptance.nonce");
  expectSha256(payload.proofDigest, "$.acceptance.proofDigest");
  expectTimestamp(payload.acceptedAt, "$.acceptance.acceptedAt");
  if (!Array.isArray(payload.scenarios)) {
    fail("$.acceptance.scenarios", "must be an array");
  }
  for (let index = 0; index < payload.scenarios.length; index += 1) {
    const scenarioPath = `$.acceptance.scenarios[${index}]`;
    const scenario = expectRecord(payload.scenarios[index], scenarioPath);
    expectExactKeys(scenario, scenarioPath, ["id", "result"]);
    expectNonEmptyString(scenario.id, `${scenarioPath}.id`);
    expectNonEmptyString(scenario.result, `${scenarioPath}.result`);
  }
  expectPositiveInteger(payload.prNumber, "$.acceptance.prNumber");
  return payload;
}

export function validateReviewPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.review");
  expectExactKeys(payload, "$.review", [
    "prNumber",
    "round",
    "baseCommitSha",
    "headCommitSha",
    "subjectTreeSha",
    "verdict",
    "findings",
    "reviewerSessionId",
    "githubReviewId",
    "githubCommentId",
    "githubMarker",
    "bodyDigest",
    "reviewedAt",
  ]);
  expectPositiveInteger(payload.prNumber, "$.review.prNumber");
  expectPositiveInteger(payload.round, "$.review.round");
  expectGitSha(payload.baseCommitSha, "$.review.baseCommitSha");
  expectGitSha(payload.headCommitSha, "$.review.headCommitSha");
  expectGitSha(payload.subjectTreeSha, "$.review.subjectTreeSha");
  if (payload.verdict !== "approved" && payload.verdict !== "changes_requested") {
    fail("$.review.verdict", "must be approved or changes_requested");
  }
  if (!Array.isArray(payload.findings)) {
    fail("$.review.findings", "must be an array");
  }
  for (let index = 0; index < payload.findings.length; index += 1) {
    const findingPath = `$.review.findings[${index}]`;
    const finding = expectRecord(payload.findings[index], findingPath);
    expectExactKeys(finding, findingPath, ["severity", "issue"], ["file", "line", "requiredFix"]);
    if (finding.severity !== "blocking" && finding.severity !== "non-blocking") {
      fail(`${findingPath}.severity`, "must be blocking or non-blocking");
    }
    expectNonEmptyString(finding.issue, `${findingPath}.issue`);
    if (finding.file !== undefined) {
      expectNonEmptyString(finding.file, `${findingPath}.file`);
    }
    if (finding.line !== undefined) {
      expectPositiveInteger(finding.line, `${findingPath}.line`);
    }
    if (finding.requiredFix !== undefined) {
      expectNonEmptyString(finding.requiredFix, `${findingPath}.requiredFix`);
    }
  }
  expectNonEmptyString(payload.reviewerSessionId, "$.review.reviewerSessionId");
  expectNonEmptyString(payload.githubReviewId, "$.review.githubReviewId");
  expectNonEmptyString(payload.githubCommentId, "$.review.githubCommentId");
  expectNonEmptyString(payload.githubMarker, "$.review.githubMarker");
  expectSha256(payload.bodyDigest, "$.review.bodyDigest");
  expectTimestamp(payload.reviewedAt, "$.review.reviewedAt");
  return payload;
}

export function validateVerificationPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.verification");
  expectExactKeys(
    payload,
    "$.verification",
    [
      "checkName",
      "command",
      "exitCode",
      "passed",
      "startedAt",
      "finishedAt",
      "commitSha",
      "baseCommitSha",
      "treeKind",
      "boundTreeSha",
      "subjectTreeSha",
      "outputSummary",
      "runId",
    ],
    ["candidateTreeSha"],
  );
  expectNonEmptyString(payload.checkName, "$.verification.checkName");
  expectCommandOrArgv(payload.command, "$.verification.command");
  expectInteger(payload.exitCode, "$.verification.exitCode");
  expectBoolean(payload.passed, "$.verification.passed");
  expectTimestamp(payload.startedAt, "$.verification.startedAt");
  expectTimestamp(payload.finishedAt, "$.verification.finishedAt");
  expectGitSha(payload.commitSha, "$.verification.commitSha");
  expectGitSha(payload.baseCommitSha, "$.verification.baseCommitSha");
  if (payload.treeKind !== "subject" && payload.treeKind !== "candidate") {
    fail("$.verification.treeKind", "must be subject or candidate");
  }
  const boundTreeSha = expectGitSha(payload.boundTreeSha, "$.verification.boundTreeSha");
  const subjectTreeSha = expectGitSha(payload.subjectTreeSha, "$.verification.subjectTreeSha");
  if (payload.candidateTreeSha !== undefined) {
    expectGitSha(payload.candidateTreeSha, "$.verification.candidateTreeSha");
  }
  if (payload.treeKind === "subject") {
    if (boundTreeSha !== subjectTreeSha) {
      fail("$.verification.boundTreeSha", "must equal subjectTreeSha for subject tree binding");
    }
  } else {
    if (payload.candidateTreeSha === undefined) {
      fail("$.verification.candidateTreeSha", "is required when treeKind is candidate");
    }
    if (boundTreeSha !== payload.candidateTreeSha) {
      fail("$.verification.boundTreeSha", "must equal candidateTreeSha for candidate tree binding");
    }
  }
  expectString(payload.outputSummary, "$.verification.outputSummary");
  expectNonEmptyString(payload.runId, "$.verification.runId");
  return payload;
}

export function validateTddGreenPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.tddGreen");
  expectExactKeys(payload, "$.tddGreen", [
    "taskId",
    "kind",
    "commitSha",
    "subjectTreeSha",
    "baseCommitSha",
    "command",
    "exitCode",
    "passed",
    "outputSummary",
    "sessionId",
    "runId",
    "recordedAt",
  ]);
  expectTaskId(payload.taskId, "$.tddGreen.taskId");
  if (payload.kind !== "e2e" && payload.kind !== "unit") {
    fail("$.tddGreen.kind", "must be e2e or unit");
  }
  expectGitSha(payload.commitSha, "$.tddGreen.commitSha");
  expectGitSha(payload.subjectTreeSha, "$.tddGreen.subjectTreeSha");
  expectGitSha(payload.baseCommitSha, "$.tddGreen.baseCommitSha");
  expectCommandOrArgv(payload.command, "$.tddGreen.command");
  expectInteger(payload.exitCode, "$.tddGreen.exitCode");
  expectBoolean(payload.passed, "$.tddGreen.passed");
  expectString(payload.outputSummary, "$.tddGreen.outputSummary");
  expectNonEmptyString(payload.sessionId, "$.tddGreen.sessionId");
  expectNonEmptyString(payload.runId, "$.tddGreen.runId");
  expectTimestamp(payload.recordedAt, "$.tddGreen.recordedAt");
  return payload;
}

function validateRedFailureParser(value: unknown, path: string): void {
  if (typeof value === "string") {
    expectNonEmptyString(value, path);
    return;
  }
  const parser = expectRecord(value, path);
  if (parser.kind === "pattern") {
    expectExactKeys(parser, path, ["kind", "pattern"]);
    const pattern = expectNonEmptyString(parser.pattern, `${path}.pattern`);
    if (pattern.length > 500) {
      fail(`${path}.pattern`, "must be at most 500 characters");
    }
    return;
  }
  if (parser.kind === "tap" || parser.kind === "json") {
    expectExactKeys(parser, path, ["kind"]);
    return;
  }
  fail(`${path}.kind`, "must be tap, json, or pattern");
}

export function validateTddRedPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.tddRed");
  expectExactKeys(payload, "$.tddRed", [
    "taskId",
    "kind",
    "testCommitSha",
    "preImplementationSubjectTreeSha",
    "subjectTreeSha",
    "baseCommitSha",
    "testPaths",
    "command",
    "exitCode",
    "failureParser",
    "failingTestCount",
    "outputSummary",
    "sessionId",
    "runId",
    "recordedAt",
  ]);
  expectTaskId(payload.taskId, "$.tddRed.taskId");
  if (payload.kind !== "e2e" && payload.kind !== "unit") {
    fail("$.tddRed.kind", "must be e2e or unit");
  }
  expectGitSha(payload.testCommitSha, "$.tddRed.testCommitSha");
  expectGitSha(payload.preImplementationSubjectTreeSha, "$.tddRed.preImplementationSubjectTreeSha");
  expectGitSha(payload.subjectTreeSha, "$.tddRed.subjectTreeSha");
  expectGitSha(payload.baseCommitSha, "$.tddRed.baseCommitSha");
  expectStringArray(payload.testPaths, "$.tddRed.testPaths");
  expectCommandOrArgv(payload.command, "$.tddRed.command");
  expectInteger(payload.exitCode, "$.tddRed.exitCode");
  validateRedFailureParser(payload.failureParser, "$.tddRed.failureParser");
  expectNonNegativeInteger(payload.failingTestCount, "$.tddRed.failingTestCount");
  expectString(payload.outputSummary, "$.tddRed.outputSummary");
  expectNonEmptyString(payload.sessionId, "$.tddRed.sessionId");
  expectNonEmptyString(payload.runId, "$.tddRed.runId");
  expectTimestamp(payload.recordedAt, "$.tddRed.recordedAt");
  return payload;
}

function validateAttestations(value: unknown, path: string, expectedDomain: string): void {
  if (!Array.isArray(value)) {
    fail(path, "must be an array");
  }
  for (let index = 0; index < value.length; index += 1) {
    const attestationPath = `${path}[${index}]`;
    const attestation = expectRecord(value[index], attestationPath);
    expectExactKeys(attestation, attestationPath, [
      "id",
      "domain",
      "signerFingerprint",
      "signature",
      "payloadSha256",
    ]);
    expectNonEmptyString(attestation.id, `${attestationPath}.id`);
    if (attestation.domain !== expectedDomain) {
      fail(`${attestationPath}.domain`, `must be ${expectedDomain}`);
    }
    expectSha256(attestation.signerFingerprint, `${attestationPath}.signerFingerprint`);
    expectBase64(attestation.signature, `${attestationPath}.signature`);
    expectSha256(attestation.payloadSha256, `${attestationPath}.payloadSha256`);
  }
}

export function validateTddGatePayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.tddGate");
  expectExactKeys(
    payload,
    "$.tddGate",
    [
      "taskId",
      "finalCommitSha",
      "finalSubjectTreeSha",
      "baseCommitSha",
      "redAttestations",
      "greenEvidence",
      "recordedAt",
    ],
    ["docsOnlyRationale"],
  );
  expectTaskId(payload.taskId, "$.tddGate.taskId");
  expectGitSha(payload.finalCommitSha, "$.tddGate.finalCommitSha");
  expectGitSha(payload.finalSubjectTreeSha, "$.tddGate.finalSubjectTreeSha");
  expectGitSha(payload.baseCommitSha, "$.tddGate.baseCommitSha");
  validateAttestations(payload.redAttestations, "$.tddGate.redAttestations", DOMAINS.pluginTddRed);
  validateAttestations(
    payload.greenEvidence,
    "$.tddGate.greenEvidence",
    DOMAINS.pluginVerification,
  );
  if (payload.docsOnlyRationale !== undefined) {
    expectNonEmptyString(payload.docsOnlyRationale, "$.tddGate.docsOnlyRationale");
  }
  if (
    payload.docsOnlyRationale === undefined &&
    ((payload.redAttestations as unknown[]).length === 0 ||
      (payload.greenEvidence as unknown[]).length === 0)
  ) {
    fail("$.tddGate.docsOnlyRationale", "is required when red or green evidence is missing");
  }
  expectTimestamp(payload.recordedAt, "$.tddGate.recordedAt");
  return payload;
}

export function validateMergedTreeVerificationPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.mergedTreeVerification");
  expectExactKeys(payload, "$.mergedTreeVerification", [
    "prNumber",
    "baseCommitSha",
    "reviewedHeadCommit",
    "reviewedSubjectTreeSha",
    "mergeMethod",
    "mergeCommitSha",
    "mergedTreeSha",
    "verified",
    "checkedAt",
    "runId",
  ]);
  expectPositiveInteger(payload.prNumber, "$.mergedTreeVerification.prNumber");
  expectGitSha(payload.baseCommitSha, "$.mergedTreeVerification.baseCommitSha");
  expectGitSha(payload.reviewedHeadCommit, "$.mergedTreeVerification.reviewedHeadCommit");
  expectGitSha(payload.reviewedSubjectTreeSha, "$.mergedTreeVerification.reviewedSubjectTreeSha");
  if (
    payload.mergeMethod !== "merge" &&
    payload.mergeMethod !== "squash" &&
    payload.mergeMethod !== "rebase"
  ) {
    fail("$.mergedTreeVerification.mergeMethod", "must be merge, squash, or rebase");
  }
  expectGitSha(payload.mergeCommitSha, "$.mergedTreeVerification.mergeCommitSha");
  expectGitSha(payload.mergedTreeSha, "$.mergedTreeVerification.mergedTreeSha");
  const verified = expectBoolean(payload.verified, "$.mergedTreeVerification.verified");
  if (verified && payload.mergedTreeSha !== payload.reviewedSubjectTreeSha) {
    fail(
      "$.mergedTreeVerification.mergedTreeSha",
      "must equal reviewedSubjectTreeSha when verified",
    );
  }
  expectTimestamp(payload.checkedAt, "$.mergedTreeVerification.checkedAt");
  expectNonEmptyString(payload.runId, "$.mergedTreeVerification.runId");
  return payload;
}

export function validateVersionValidationPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.versionValidation");
  expectExactKeys(payload, "$.versionValidation", [
    "version",
    "releaseType",
    "planRevision",
    "planContentSha256",
    "previousTag",
    "rule",
    "valid",
    "commitSha",
    "baseCommitSha",
    "recordedAt",
  ]);
  expectVersion(payload.version, "$.versionValidation.version");
  expectNonEmptyString(payload.releaseType, "$.versionValidation.releaseType");
  expectPositiveInteger(payload.planRevision, "$.versionValidation.planRevision");
  expectSha256(payload.planContentSha256, "$.versionValidation.planContentSha256");
  if (payload.previousTag !== null) {
    expectVersion(payload.previousTag, "$.versionValidation.previousTag");
  }
  expectNonEmptyString(payload.rule, "$.versionValidation.rule");
  expectBoolean(payload.valid, "$.versionValidation.valid");
  expectGitSha(payload.commitSha, "$.versionValidation.commitSha");
  expectGitSha(payload.baseCommitSha, "$.versionValidation.baseCommitSha");
  expectTimestamp(payload.recordedAt, "$.versionValidation.recordedAt");
  return payload;
}

function validateTagFields(value: Record<string, unknown>, path: string): void {
  expectVersion(value.version, `${path}.version`);
  expectGitSha(value.candidateTreeSha, `${path}.candidateTreeSha`);
  expectPositiveInteger(value.releasePr, `${path}.releasePr`);
  expectGitSha(value.mergeCommit, `${path}.mergeCommit`);
  expectTimestamp(value.verifiedAt, `${path}.verifiedAt`);
  expectSha256(value.signerFingerprint, `${path}.signerFingerprint`);
}

export function validateTagPayload(value: unknown): Record<string, unknown> {
  const payload = expectRecord(value, "$.tag");
  expectExactKeys(payload, "$.tag", [
    "version",
    "candidateTreeSha",
    "releasePr",
    "mergeCommit",
    "verifiedAt",
    "signerFingerprint",
  ]);
  validateTagFields(payload, "$.tag");
  return payload;
}

export function validateTagAnnotation(value: unknown): Record<string, unknown> {
  const annotation = expectRecord(value, "$.tagAnnotation");
  expectExactKeys(annotation, "$.tagAnnotation", [
    "version",
    "candidateTreeSha",
    "releasePr",
    "mergeCommit",
    "verifiedAt",
    "signerFingerprint",
    "signature",
  ]);
  validateTagFields(annotation, "$.tagAnnotation");
  expectBase64(annotation.signature, "$.tagAnnotation.signature");
  return annotation;
}

export function validateDeveloperAuthorizationProof(
  proof: unknown,
  context: ProofValidationContext,
): ProofValidationResult {
  const proofRecord = expectRecord(proof, "$.proof");
  if (!isRecord(context)) {
    fail("$.context", "proof validation context must be an object");
  }
  const nowMs = (() => {
    if (context.now instanceof Date) {
      const milliseconds = context.now.getTime();
      if (Number.isNaN(milliseconds)) {
        fail("$.context.now", "must be a valid timestamp");
      }
      return milliseconds;
    }
    return parseTimestamp(context.now, "$.context.now");
  })();
  if (context.purpose !== "approval" && context.purpose !== "acceptance") {
    fail("$.context.purpose", "must be approval or acceptance");
  }
  const expectedTarget = validateDecisionTarget(context.expectedTarget, "$.context.expectedTarget");
  const authoritativeIdentity = expectIdentity(
    context.authoritativeDeveloperIdentity,
    "$.context.authoritativeDeveloperIdentity",
  );
  const interactiveAgents = expectStringArray(
    context.interactiveDeveloperAgents,
    "$.context.interactiveDeveloperAgents",
    true,
  );
  if (!Array.isArray(context.orchestrationSessionIds)) {
    fail("$.context.orchestrationSessionIds", "must be an array");
  }
  for (let index = 0; index < context.orchestrationSessionIds.length; index += 1) {
    expectNonEmptyString(
      context.orchestrationSessionIds[index],
      `$.context.orchestrationSessionIds[${index}]`,
    );
  }
  expectSha256(context.pluginFingerprint, "$.context.pluginFingerprint");
  if (typeof context.verifyPluginSignature !== "function") {
    fail("$.context.verifyPluginSignature", "must be a function");
  }

  expectExactKeys(
    proofRecord,
    "$.proof",
    [
      "proofId",
      "purpose",
      "nonce",
      "issuedAt",
      "expiresAt",
      "target",
      "session",
      "origin",
      "confirmation",
      "developerIdentity",
      "proofSignature",
    ],
    ["toolCallId"],
  );
  if (Object.prototype.hasOwnProperty.call(proofRecord, "toolCallId")) {
    fail("$.proof.toolCallId", "toolCallId must be absent for interactive developer proofs");
  }
  expectNonEmptyString(proofRecord.proofId, "$.proof.proofId");
  if (proofRecord.purpose !== "approval" && proofRecord.purpose !== "acceptance") {
    fail("$.proof.purpose", "must be approval or acceptance");
  }
  if (proofRecord.purpose !== context.purpose) {
    fail("$.proof.purpose", `purpose mismatch: expected ${context.purpose}`);
  }
  const purpose = proofRecord.purpose;
  expectNonce(proofRecord.nonce, "$.proof.nonce");
  const issuedMs = parseTimestamp(proofRecord.issuedAt, "$.proof.issuedAt");
  const expiresMs = parseTimestamp(proofRecord.expiresAt, "$.proof.expiresAt");
  if (expiresMs <= issuedMs) {
    fail("$.proof.expiresAt", "expiresAt must be after issuedAt");
  }
  if (expiresMs - issuedMs > MAX_PROOF_DURATION_MS) {
    fail("$.proof.expiresAt", "expiresAt exceeds maximum five-minute proof duration");
  }
  if (nowMs < issuedMs) {
    fail("$.context.now", "proof is not yet valid; issuedAt is in the future");
  }
  if (nowMs >= expiresMs) {
    fail("$.proof.expiresAt", "proof has expired");
  }

  const target = validateDecisionTarget(proofRecord.target, "$.proof.target");
  if (
    (purpose === "approval" && target.kind !== "approval") ||
    (purpose === "acceptance" && target.kind !== "acceptance")
  ) {
    fail("$.proof.target", `target kind must match purpose ${purpose}`);
  }
  if (canonicalJson(expectedTarget) !== canonicalJson(target)) {
    fail("$.proof.target", "target mismatch with expected decision target");
  }

  const session = expectRecord(proofRecord.session, "$.proof.session");
  expectExactKeys(session, "$.proof.session", [
    "sessionID",
    "agent",
    "origin",
    "metadataInteractive",
  ]);
  expectNonEmptyString(session.sessionID, "$.proof.session.sessionID");
  expectNonEmptyString(session.agent, "$.proof.session.agent");
  if (session.origin !== "interactive-tui" && session.origin !== "interactive-cli") {
    fail("$.proof.session.origin", "must be interactive-tui or interactive-cli");
  }
  if (session.metadataInteractive !== true) {
    fail(
      "$.proof.session.metadataInteractive",
      "must be true for an interactive developer session",
    );
  }
  const agent = session.agent as string;
  if (agent.startsWith("loom-")) {
    fail("$.proof.session.agent", "loom-* agent roles are not allowed as interactive developers");
  }
  if (!interactiveAgents.includes(agent)) {
    fail("$.proof.session.agent", "agent is not in the interactive developer allowlist");
  }
  if (context.orchestrationSessionIds.includes(session.sessionID as string)) {
    fail("$.proof.session.sessionID", "orchestrated plugin session cannot authorize decisions");
  }
  if (!isRecord(context.adapterSessionMetadata)) {
    fail(
      "$.context.adapterSessionMetadata",
      "adapter-verified interactive session metadata is required",
    );
  }
  const metadata = context.adapterSessionMetadata;
  if (
    metadata.sessionID !== session.sessionID ||
    metadata.agent !== session.agent ||
    metadata.origin !== session.origin ||
    metadata.metadataInteractive !== true
  ) {
    fail("$.proof.session", "session does not match adapter-verified interactive session metadata");
  }

  if (proofRecord.origin !== "interactive-command") {
    fail("$.proof.origin", "must be interactive-command");
  }

  const confirmation = expectRecord(proofRecord.confirmation, "$.proof.confirmation");
  expectExactKeys(confirmation, "$.proof.confirmation", [
    "method",
    "confirmed",
    "confirmedAt",
    "nonce",
    "targetDigest",
  ]);
  if (confirmation.method !== "permission-assert" && confirmation.method !== "form") {
    fail("$.proof.confirmation.method", "must be permission-assert or form");
  }
  if (confirmation.confirmed !== true) {
    fail("$.proof.confirmation.confirmed", "must be true");
  }
  const confirmedMs = parseTimestamp(confirmation.confirmedAt, "$.proof.confirmation.confirmedAt");
  if (confirmedMs < issuedMs || confirmedMs > expiresMs) {
    fail("$.proof.confirmation.confirmedAt", "must satisfy issuedAt <= confirmedAt <= expiresAt");
  }
  if (confirmedMs > nowMs) {
    fail("$.proof.confirmation.confirmedAt", "is in the future relative to validation time");
  }
  expectNonce(confirmation.nonce, "$.proof.confirmation.nonce");
  if (confirmation.nonce !== proofRecord.nonce) {
    fail("$.proof.confirmation.nonce", "must equal proof nonce");
  }
  const targetDigest = expectSha256(confirmation.targetDigest, "$.proof.confirmation.targetDigest");
  const computedTargetDigest = sha256Hex(canonicalJson(target));
  if (targetDigest !== computedTargetDigest) {
    fail("$.proof.confirmation.targetDigest", "does not match canonical target digest");
  }

  const developerIdentity = expectIdentity(
    proofRecord.developerIdentity,
    "$.proof.developerIdentity",
  );
  if (
    developerIdentity.id !== authoritativeIdentity.id ||
    developerIdentity.keyFingerprint !== authoritativeIdentity.keyFingerprint
  ) {
    fail("$.proof.developerIdentity", "does not match authoritative developer identity");
  }

  const proofSignature = expectBase64(proofRecord.proofSignature, "$.proof.proofSignature");
  const proofWithoutSignature: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(proofRecord)) {
    if (key !== "proofSignature") {
      proofWithoutSignature[key] = value;
    }
  }
  const domain = purpose === "approval" ? DOMAINS.developerApproval : DOMAINS.developerAcceptance;
  let verified = false;
  try {
    verified = context.verifyPluginSignature(
      domain,
      proofWithoutSignature,
      proofSignature,
      context.pluginFingerprint,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail("$.proof.proofSignature", `signature verification failed: ${message}`);
  }
  if (!verified) {
    fail("$.proof.proofSignature", "signature verification failed");
  }
  const proofDigest = computeProofDigest(proofWithoutSignature);
  return {
    proof: proofRecord as unknown as DeveloperAuthorizationProof,
    proofWithoutSignature,
    proofDigest,
    domain,
  };
}
