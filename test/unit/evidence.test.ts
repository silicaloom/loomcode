import assert from "node:assert/strict";
import { test } from "node:test";

import { loadCoreModule } from "../helpers/fixtures.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);
const SHA_D = "d".repeat(64);
const GIT_A = "1".repeat(40);
const GIT_B = "2".repeat(40);
const GIT_C = "3".repeat(40);
const GIT_D = "4".repeat(40);
const FP = "f".repeat(64);
const NONCE = "0123456789abcdef0123456789abcdef";

const issuedAt = "2026-12-19T09:59:00.000Z";
const expiresAt = "2026-12-19T10:04:00.000Z";
const confirmedAt = "2026-12-19T09:59:30.000Z";
const now = "2026-12-19T10:00:00.000Z";

interface DecisionTarget {
  kind: string;
  [key: string]: unknown;
}

interface DeveloperAuthorizationProof {
  proofId: string;
  purpose: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  target: DecisionTarget;
  session: Record<string, unknown>;
  origin: string;
  confirmation: Record<string, unknown>;
  developerIdentity: { id: string; keyFingerprint: string };
  proofSignature: string;
  toolCallId?: unknown;
}

interface ProofValidationContext {
  now: string | Date;
  purpose: string;
  expectedTarget: DecisionTarget;
  authoritativeDeveloperIdentity: { id: string; keyFingerprint: string };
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

interface EvidenceModule {
  DOMAINS: Record<string, string>;
  SIGNING_DOMAINS: string[];
  canonicalJson(value: unknown): string;
  sha256Hex(value: string | Uint8Array): string;
  signaturePreimage(
    domain: string,
    signer: { kind: string; fingerprint: string },
    payload: unknown,
  ): string;
  computeTargetDigest(target: DecisionTarget): string;
  computeProofDigest(proofWithoutSignature: unknown): string;
  validateSignedEnvelope(envelope: unknown, options?: Record<string, unknown>): unknown;
  verifySignedEnvelope(
    envelope: unknown,
    verifier: (domain: string, payload: unknown, signature: string, fingerprint: string) => boolean,
    options?: Record<string, unknown>,
  ): unknown;
  validateDeveloperAuthorizationProof(
    proof: unknown,
    context: ProofValidationContext,
  ): {
    proof: DeveloperAuthorizationProof;
    proofWithoutSignature: Record<string, unknown>;
    proofDigest: string;
    domain: string;
  };
  validateApprovalPayload(value: unknown): Record<string, unknown>;
  validateAcceptancePayload(value: unknown): Record<string, unknown>;
  validateReviewPayload(value: unknown): Record<string, unknown>;
  validateVerificationPayload(value: unknown): Record<string, unknown>;
  validateTddGreenPayload(value: unknown): Record<string, unknown>;
  validateTddRedPayload(value: unknown): Record<string, unknown>;
  validateTddGatePayload(value: unknown): Record<string, unknown>;
  validateMergedTreeVerificationPayload(value: unknown): Record<string, unknown>;
  validateVersionValidationPayload(value: unknown): Record<string, unknown>;
  validateTagPayload(value: unknown): Record<string, unknown>;
  validateTagAnnotation(value: unknown): Record<string, unknown>;
}

async function loadEvidence(): Promise<EvidenceModule> {
  return loadCoreModule<EvidenceModule>("src/core/evidence.ts");
}

function expectEvidenceError(fn: () => unknown, messagePart?: string): void {
  assert.throws(fn, (error: unknown) => {
    const failure = error as { code?: string; nextAction?: string; message: string; path?: string };
    assert.equal(failure.code, "EVIDENCE_INVALID");
    assert.ok(failure.nextAction && failure.nextAction.length > 0);
    assert.ok(failure.path && failure.path.length > 0);
    if (messagePart) {
      assert.match(failure.message, new RegExp(messagePart, "i"));
    }
    return true;
  });
}

function approvalPayload(): Record<string, unknown> {
  return {
    artifact: ".loom/requirements/requirements.md",
    documentId: "requirements",
    revision: 5,
    contentSha256: SHA_A,
    commitSha: GIT_A,
    baseCommitSha: GIT_B,
    prNumber: 5,
    approver: { id: "codingpotato", keyFingerprint: FP },
    proofId: "proof-1",
    nonce: NONCE,
    proofDigest: SHA_B,
    approvedAt: "2026-12-19T10:00:01.000Z",
  };
}

function acceptancePayload(): Record<string, unknown> {
  return {
    version: "v0.1.0",
    candidateTreeSha: GIT_C,
    releaseBranchHead: GIT_D,
    baseCommitSha: GIT_B,
    approver: { id: "codingpotato", keyFingerprint: FP },
    proofId: "proof-2",
    nonce: NONCE,
    proofDigest: SHA_C,
    acceptedAt: "2026-12-19T10:05:01.000Z",
    scenarios: [{ id: "US-01", result: "passed" }],
    prNumber: 12,
  };
}

function reviewPayload(): Record<string, unknown> {
  return {
    prNumber: 4,
    round: 1,
    baseCommitSha: GIT_A,
    headCommitSha: GIT_B,
    subjectTreeSha: GIT_C,
    verdict: "approved",
    findings: [
      {
        severity: "non-blocking",
        file: "src/a.ts",
        line: 2,
        issue: "nit",
        requiredFix: "rename",
      },
      { severity: "blocking", issue: "missing test" },
    ],
    reviewerSessionId: "ses_reviewer",
    githubReviewId: "101",
    githubCommentId: "202",
    githubMarker: "<!-- loomcode:review:4:1:abc -->",
    bodyDigest: SHA_D,
    reviewedAt: "2026-12-19T10:10:00.000Z",
  };
}

function verificationPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    checkName: "unit",
    command: ["node", "--test", "test/unit"],
    exitCode: 0,
    passed: true,
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:00:10.000Z",
    commitSha: GIT_A,
    baseCommitSha: GIT_B,
    treeKind: "subject",
    boundTreeSha: GIT_C,
    subjectTreeSha: GIT_C,
    outputSummary: "ok",
    runId: "run-1",
    ...overrides,
  };
}

function tddGreenPayload(): Record<string, unknown> {
  return {
    taskId: "task-001",
    kind: "unit",
    commitSha: GIT_A,
    subjectTreeSha: GIT_C,
    baseCommitSha: GIT_B,
    command: "node --test test/unit",
    exitCode: 0,
    passed: true,
    outputSummary: "21 passed",
    sessionId: "ses_author",
    runId: "run-green",
    recordedAt: "2026-12-19T10:15:00.000Z",
  };
}

function tddRedPayload(): Record<string, unknown> {
  return {
    taskId: "task-001",
    kind: "e2e",
    testCommitSha: GIT_A,
    preImplementationSubjectTreeSha: GIT_C,
    subjectTreeSha: GIT_C,
    baseCommitSha: GIT_B,
    testPaths: ["test/e2e/"],
    command: ["node", "--test", "test/e2e"],
    exitCode: 1,
    failureParser: { kind: "tap" },
    failingTestCount: 3,
    outputSummary: "not ok 1 - scenario",
    sessionId: "ses_author",
    runId: "run-red",
    recordedAt: "2026-12-19T10:16:00.000Z",
  };
}

function tddGatePayload(): Record<string, unknown> {
  const attestation = {
    id: "red-1",
    domain: "loomcode/plugin-tdd-red/v1",
    signerFingerprint: FP,
    signature: "c2lnbmF0dXJl",
    payloadSha256: SHA_A,
  };
  return {
    taskId: "task-002",
    finalCommitSha: GIT_A,
    finalSubjectTreeSha: GIT_C,
    baseCommitSha: GIT_B,
    redAttestations: [attestation],
    greenEvidence: [
      {
        id: "green-1",
        domain: "loomcode/plugin-verification/v1",
        signerFingerprint: FP,
        signature: "c2lnbmF0dXJl",
        payloadSha256: SHA_B,
      },
    ],
    recordedAt: "2026-12-19T10:17:00.000Z",
  };
}

function mergedTreePayload(): Record<string, unknown> {
  return {
    prNumber: 4,
    baseCommitSha: GIT_A,
    reviewedHeadCommit: GIT_B,
    reviewedSubjectTreeSha: GIT_C,
    mergeMethod: "merge",
    mergeCommitSha: GIT_D,
    mergedTreeSha: GIT_C,
    verified: true,
    checkedAt: "2026-12-19T10:20:00.000Z",
    runId: "run-merged",
  };
}

function versionValidationPayload(): Record<string, unknown> {
  return {
    version: "v0.1.0",
    releaseType: "initial",
    planRevision: 9,
    planContentSha256: SHA_A,
    previousTag: null,
    rule: "initial-bootstrap",
    valid: true,
    commitSha: GIT_A,
    baseCommitSha: GIT_B,
    recordedAt: "2026-12-19T10:21:00.000Z",
  };
}

function tagPayload(): Record<string, unknown> {
  return {
    version: "v0.1.0",
    candidateTreeSha: GIT_C,
    releasePr: 15,
    mergeCommit: GIT_D,
    verifiedAt: "2026-12-19T10:22:00.000Z",
    signerFingerprint: FP,
  };
}

function approvalProof(): DeveloperAuthorizationProof {
  return {
    proofId: "proof-1",
    purpose: "approval",
    nonce: NONCE,
    issuedAt,
    expiresAt,
    target: {
      kind: "approval",
      artifact: ".loom/requirements/requirements.md",
      documentId: "requirements",
      revision: 5,
      contentSha256: SHA_A,
    },
    session: {
      sessionID: "ses_dev",
      agent: "build",
      origin: "interactive-tui",
      metadataInteractive: true,
    },
    origin: "interactive-command",
    confirmation: {
      method: "permission-assert",
      confirmed: true,
      confirmedAt,
      nonce: NONCE,
      targetDigest: "",
    },
    developerIdentity: { id: "codingpotato", keyFingerprint: FP },
    proofSignature: "cHJvb2Ytc2ln",
  };
}

function proofContext(
  mod: EvidenceModule,
  proof: DeveloperAuthorizationProof,
  overrides: Partial<ProofValidationContext> = {},
): ProofValidationContext {
  return {
    now,
    purpose: "approval",
    expectedTarget: proof.target,
    authoritativeDeveloperIdentity: { id: "codingpotato", keyFingerprint: FP },
    interactiveDeveloperAgents: ["build", "plan"],
    orchestrationSessionIds: [],
    adapterSessionMetadata: {
      sessionID: "ses_dev",
      agent: "build",
      origin: "interactive-tui",
      metadataInteractive: true,
    },
    pluginFingerprint: FP,
    verifyPluginSignature: () => true,
    ...overrides,
  };
}

test("canonicalJson sorts object keys recursively, preserves arrays, and rejects unsupported values", async () => {
  const mod = await loadEvidence();
  assert.equal(
    mod.canonicalJson({ z: 1, a: { b: [3, { y: true, x: null }], a: "text" } }),
    '{"a":{"a":"text","b":[3,{"x":null,"y":true}]},"z":1}',
  );
  assert.equal(
    mod.canonicalJson({ "b key": '"quoted"\n', a: -0 }),
    '{"a":0,"b key":"\\"quoted\\"\\n"}',
  );
  assert.equal(mod.canonicalJson("plain"), '"plain"');
  assert.equal(mod.canonicalJson([true, false, null]), "[true,false,null]");

  assert.throws(() => mod.canonicalJson(undefined));
  assert.throws(() => mod.canonicalJson(() => 1));
  assert.throws(() => mod.canonicalJson(Symbol("x")));
  assert.throws(() => mod.canonicalJson(1n));
  assert.throws(() => mod.canonicalJson(Number.NaN));
  assert.throws(() => mod.canonicalJson(Number.POSITIVE_INFINITY));
  assert.throws(() => mod.canonicalJson(new Date("2026-01-01T00:00:00.000Z")));
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => mod.canonicalJson(cyclic));
  const withUndefined = { a: undefined };
  assert.throws(() => mod.canonicalJson(withUndefined));
});

test("sha256Hex hashes UTF-8 strings and bytes", async () => {
  const mod = await loadEvidence();
  assert.equal(
    mod.sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(
    mod.sha256Hex(new TextEncoder().encode("abc")),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("exactly the eight architecture-approved signing domains are exported", async () => {
  const mod = await loadEvidence();
  assert.deepEqual([...mod.SIGNING_DOMAINS].sort(), [
    "loomcode/developer-acceptance/v1",
    "loomcode/developer-approval/v1",
    "loomcode/plugin-review/v1",
    "loomcode/plugin-tag/v1",
    "loomcode/plugin-tdd-gate/v1",
    "loomcode/plugin-tdd-red/v1",
    "loomcode/plugin-verification/v1",
    "loomcode/plugin-version-validation/v1",
  ]);
  assert.equal(new Set(mod.SIGNING_DOMAINS).size, 8);
  assert.equal(Object.values(mod.DOMAINS).length, 8);
});

test("signaturePreimage uses the standard envelope preimage with sorted canonical payload", async () => {
  const mod = await loadEvidence();
  assert.equal(
    mod.signaturePreimage(
      "loomcode/plugin-review/v1",
      { kind: "plugin", fingerprint: FP },
      { b: 2, a: 1 },
    ),
    `loomcode/plugin-review/v1\n{"payload":{"a":1,"b":2},"signer":{"fingerprint":"${FP}","kind":"plugin"}}`,
  );
});

test("proof and target digests are SHA-256 over canonical JSON", async () => {
  const mod = await loadEvidence();
  const target = {
    kind: "approval",
    artifact: ".loom/requirements/requirements.md",
    documentId: "requirements",
    revision: 5,
    contentSha256: SHA_A,
  };
  assert.equal(mod.computeTargetDigest(target), mod.sha256Hex(mod.canonicalJson(target)));
  assert.equal(mod.computeProofDigest({ b: 1, a: 2 }), mod.sha256Hex('{"a":2,"b":1}'));
});

test("validateSignedEnvelope validates envelope shape, domain, signer, and payload hook", async () => {
  const mod = await loadEvidence();
  const envelope = {
    version: 1,
    domain: "loomcode/plugin-review/v1",
    signer: { kind: "plugin", fingerprint: FP },
    payload: { prNumber: 4 },
    signature: "c2ln",
  };
  assert.deepEqual(mod.validateSignedEnvelope(envelope), envelope);
  let payloadSeen: unknown;
  assert.deepEqual(
    mod.validateSignedEnvelope(envelope, {
      domain: "loomcode/plugin-review/v1",
      signerKind: "plugin",
      fingerprint: FP,
      validatePayload: (payload: unknown) => {
        payloadSeen = payload;
      },
    }),
    envelope,
  );
  assert.deepEqual(payloadSeen, { prNumber: 4 });

  const invalidCases: Array<[unknown, RegExp]> = [
    [null, /object/],
    [{ ...envelope, version: 2 }, /version/],
    [{ ...envelope, domain: "loomcode/unknown/v1" }, /domain/],
    [{ ...envelope, signer: { kind: "robot", fingerprint: FP } }, /signer/],
    [{ ...envelope, signer: { kind: "plugin", fingerprint: "" } }, /fingerprint/],
    [{ ...envelope, payload: null }, /payload/],
    [{ ...envelope, payload: [] }, /payload/],
    [{ ...envelope, signature: "" }, /signature/],
  ];
  for (const [invalid, pattern] of invalidCases) {
    expectEvidenceError(() => mod.validateSignedEnvelope(invalid), pattern.source);
  }
  expectEvidenceError(() => mod.validateSignedEnvelope({ ...envelope, unknown: true }), "unknown");
  expectEvidenceError(
    () => mod.validateSignedEnvelope(envelope, { domain: "loomcode/plugin-tag/v1" }),
    "domain",
  );
  expectEvidenceError(() => mod.validateSignedEnvelope(envelope, { signerKind: "developer" }));
  expectEvidenceError(() => mod.validateSignedEnvelope(envelope, { fingerprint: SHA_A }));
  expectEvidenceError(() =>
    mod.validateSignedEnvelope(envelope, {
      validatePayload: () => {
        throw new Error("bad payload");
      },
    }),
  );
});

test("verifySignedEnvelope verifies signature callback and rejects failed verification", async () => {
  const mod = await loadEvidence();
  const envelope = {
    version: 1,
    domain: "loomcode/plugin-verification/v1",
    signer: { kind: "plugin", fingerprint: FP },
    payload: { ok: true },
    signature: "c2ln",
  };
  const calls: unknown[] = [];
  assert.deepEqual(
    mod.verifySignedEnvelope(
      envelope,
      (domain, payload, signature, fingerprint) => {
        calls.push([domain, payload, signature, fingerprint]);
        return true;
      },
      { domain: "loomcode/plugin-verification/v1", signerKind: "plugin", fingerprint: FP },
    ),
    envelope,
  );
  assert.equal(calls.length, 1);
  expectEvidenceError(() => mod.verifySignedEnvelope(envelope, () => false), "signature|verif");
  expectEvidenceError(
    () =>
      mod.verifySignedEnvelope(envelope, () => {
        throw new Error("verifier error");
      }),
    "signature|verif|verifier error",
  );
  expectEvidenceError(
    () =>
      mod.verifySignedEnvelope(envelope, () => {
        throw "verifier exploded";
      }),
    "signature|verif|exploded",
  );
});

test("payload validators accept complete approval and acceptance records", async () => {
  const mod = await loadEvidence();
  assert.deepEqual(mod.validateApprovalPayload(approvalPayload()), approvalPayload());
  assert.deepEqual(mod.validateAcceptancePayload(acceptancePayload()), acceptancePayload());
  const zeroScenarios = { ...acceptancePayload(), scenarios: [] };
  assert.deepEqual(mod.validateAcceptancePayload(zeroScenarios), zeroScenarios);
});

test("payload validators reject invalid approval and acceptance records", async () => {
  const mod = await loadEvidence();
  for (const [field, value] of [
    ["artifact", ""],
    ["documentId", 1],
    ["revision", 0],
    ["revision", 1.5],
    ["contentSha256", "short"],
    ["commitSha", "xyz"],
    ["baseCommitSha", "0".repeat(39)],
    ["prNumber", 0],
    ["approver", { id: "codingpotato" }],
    ["approver", { id: "", keyFingerprint: FP }],
    ["approver", { id: "codingpotato", keyFingerprint: "bad" }],
    ["proofId", ""],
    ["nonce", ""],
    ["proofDigest", "bad"],
    ["approvedAt", "not-a-date"],
    ["approvedAt", "2026-13-40T00:00:00.000Z"],
    ["artifact", undefined],
  ] as Array<[string, unknown]>) {
    const payload = approvalPayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateApprovalPayload(payload), field);
  }
  expectEvidenceError(() => mod.validateApprovalPayload({ ...approvalPayload(), extra: true }));

  for (const [field, value] of [
    ["version", "0.1.0"],
    ["candidateTreeSha", "short"],
    ["releaseBranchHead", "bad"],
    ["baseCommitSha", ""],
    ["approver", { id: "x", keyFingerprint: "bad" }],
    ["proofId", ""],
    ["nonce", ""],
    ["proofDigest", "bad"],
    ["acceptedAt", "bad"],
    ["scenarios", [{ id: "US-01" }]],
    ["scenarios", [{ id: "", result: "passed" }]],
    ["scenarios", [{ id: "US-01", result: 1 }]],
    ["prNumber", -1],
  ] as Array<[string, unknown]>) {
    const payload = acceptancePayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateAcceptancePayload(payload), field);
  }
  expectEvidenceError(() =>
    mod.validateAcceptancePayload({ ...acceptancePayload(), scenarios: "none" }),
  );
  expectEvidenceError(() => mod.validateAcceptancePayload({ ...acceptancePayload(), extra: 1 }));
});

test("payload validators accept review, verification, TDD, gate, merged-tree, version, and tag records", async () => {
  const mod = await loadEvidence();
  const review = reviewPayload();
  assert.deepEqual(mod.validateReviewPayload(review), review);
  const verification = verificationPayload();
  assert.deepEqual(mod.validateVerificationPayload(verification), verification);
  const candidate = verificationPayload({
    treeKind: "candidate",
    boundTreeSha: GIT_C,
    candidateTreeSha: GIT_C,
    passed: false,
    exitCode: 1,
    command: "node --test test/e2e",
  });
  assert.deepEqual(mod.validateVerificationPayload(candidate), candidate);
  const candidateDistinct = verificationPayload({
    treeKind: "candidate",
    boundTreeSha: GIT_D,
    subjectTreeSha: GIT_C,
    candidateTreeSha: GIT_D,
    passed: false,
    exitCode: 1,
    command: "node --test test/e2e",
  });
  assert.deepEqual(mod.validateVerificationPayload(candidateDistinct), candidateDistinct);
  const green = tddGreenPayload();
  assert.deepEqual(mod.validateTddGreenPayload(green), green);
  const red = tddRedPayload();
  assert.deepEqual(mod.validateTddRedPayload(red), red);
  const redWithStringParser = {
    ...tddRedPayload(),
    failureParser: "^not ok",
    command: "node --test test/e2e",
  };
  assert.deepEqual(mod.validateTddRedPayload(redWithStringParser), redWithStringParser);
  const gate = tddGatePayload();
  assert.deepEqual(mod.validateTddGatePayload(gate), gate);
  const docsOnlyGate = {
    ...tddGatePayload(),
    redAttestations: [],
    greenEvidence: [],
    docsOnlyRationale: "documentation only",
  };
  assert.deepEqual(mod.validateTddGatePayload(docsOnlyGate), docsOnlyGate);
  const merged = mergedTreePayload();
  assert.deepEqual(mod.validateMergedTreeVerificationPayload(merged), merged);
  const version = versionValidationPayload();
  assert.deepEqual(mod.validateVersionValidationPayload(version), version);
  const versionWithTag = { ...versionValidationPayload(), previousTag: "v0.0.1" };
  assert.deepEqual(mod.validateVersionValidationPayload(versionWithTag), versionWithTag);
  const tag = tagPayload();
  assert.deepEqual(mod.validateTagPayload(tag), tag);
  const annotation = { ...tagPayload(), signature: "c2ln" };
  assert.deepEqual(mod.validateTagAnnotation(annotation), annotation);
});

test("payload validators reject invalid review, verification, TDD, and tag records", async () => {
  const mod = await loadEvidence();

  for (const [field, value] of [
    ["prNumber", 0],
    ["round", 0],
    ["baseCommitSha", "bad"],
    ["headCommitSha", "bad"],
    ["subjectTreeSha", "bad"],
    ["verdict", "rejected"],
    ["findings", "none"],
    ["reviewerSessionId", ""],
    ["githubReviewId", ""],
    ["githubCommentId", ""],
    ["githubMarker", ""],
    ["bodyDigest", "bad"],
    ["reviewedAt", "bad"],
  ] as Array<[string, unknown]>) {
    const payload = reviewPayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateReviewPayload(payload), field);
  }
  for (const finding of [
    null,
    { severity: "bad", issue: "x" },
    { severity: "blocking", issue: "" },
    { severity: "blocking", issue: "x", file: 1 },
    { severity: "blocking", issue: "x", line: 0 },
    { severity: "blocking", issue: "x", requiredFix: 1 },
    { severity: "blocking", issue: "x", extra: true },
  ]) {
    expectEvidenceError(() =>
      mod.validateReviewPayload({ ...reviewPayload(), findings: [finding] }),
    );
  }
  expectEvidenceError(() => mod.validateReviewPayload({ ...reviewPayload(), extra: 1 }));

  for (const [field, value] of [
    ["checkName", ""],
    ["command", []],
    ["command", ""],
    ["command", ["node", ""]],
    ["command", ["node", 1]],
    ["command", 1],
    ["exitCode", 1.2],
    ["exitCode", "0"],
    ["passed", "yes"],
    ["startedAt", "bad"],
    ["finishedAt", "bad"],
    ["commitSha", "bad"],
    ["baseCommitSha", "bad"],
    ["treeKind", "other"],
    ["boundTreeSha", "bad"],
    ["subjectTreeSha", "bad"],
    ["candidateTreeSha", "bad"],
    ["outputSummary", 1],
    ["runId", ""],
  ] as Array<[string, unknown]>) {
    const payload = verificationPayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateVerificationPayload(payload), field);
  }
  expectEvidenceError(() =>
    mod.validateVerificationPayload(
      verificationPayload({ boundTreeSha: GIT_D, subjectTreeSha: GIT_C }),
    ),
  );
  expectEvidenceError(() =>
    mod.validateVerificationPayload(
      verificationPayload({ treeKind: "candidate", boundTreeSha: GIT_C }),
    ),
  );
  expectEvidenceError(() =>
    mod.validateVerificationPayload(
      verificationPayload({ treeKind: "candidate", candidateTreeSha: GIT_C, boundTreeSha: GIT_D }),
    ),
  );
  expectEvidenceError(() =>
    mod.validateVerificationPayload({ ...verificationPayload(), extra: 1 }),
  );

  for (const [field, value] of [
    ["taskId", ""],
    ["taskId", "BAD_ID"],
    ["kind", "smoke"],
    ["commitSha", "bad"],
    ["subjectTreeSha", "bad"],
    ["baseCommitSha", "bad"],
    ["command", []],
    ["exitCode", "0"],
    ["passed", 1],
    ["outputSummary", 1],
    ["sessionId", ""],
    ["runId", ""],
    ["recordedAt", "bad"],
  ] as Array<[string, unknown]>) {
    const payload = tddGreenPayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateTddGreenPayload(payload), field);
  }
  expectEvidenceError(() => mod.validateTddGreenPayload({ ...tddGreenPayload(), extra: 1 }));

  for (const [field, value] of [
    ["taskId", "bad id"],
    ["kind", "smoke"],
    ["testCommitSha", "bad"],
    ["preImplementationSubjectTreeSha", "bad"],
    ["subjectTreeSha", "bad"],
    ["baseCommitSha", "bad"],
    ["testPaths", []],
    ["testPaths", [""]],
    ["testPaths", "test"],
    ["command", 3],
    ["exitCode", "1"],
    ["failureParser", null],
    ["failureParser", { kind: "xml" }],
    ["failureParser", { kind: "pattern" }],
    ["failureParser", { kind: "tap", pattern: "x" }],
    ["failureParser", { kind: "pattern", pattern: "" }],
    ["failureParser", { kind: "pattern", pattern: "a".repeat(501) }],
    ["failingTestCount", -1],
    ["failingTestCount", 1.5],
    ["outputSummary", 1],
    ["sessionId", ""],
    ["runId", ""],
    ["recordedAt", "bad"],
  ] as Array<[string, unknown]>) {
    const payload = tddRedPayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateTddRedPayload(payload), field);
  }
  assert.deepEqual(
    mod.validateTddRedPayload({
      ...tddRedPayload(),
      failureParser: { kind: "pattern", pattern: "^not ok" },
    }),
    { ...tddRedPayload(), failureParser: { kind: "pattern", pattern: "^not ok" } },
  );
  expectEvidenceError(() => mod.validateTddRedPayload({ ...tddRedPayload(), extra: 1 }));

  const badAttestation = {
    id: "red-1",
    domain: "loomcode/plugin-verification/v1",
    signerFingerprint: FP,
    signature: "sig",
    payloadSha256: SHA_A,
  };
  expectEvidenceError(() =>
    mod.validateTddGatePayload({ ...tddGatePayload(), redAttestations: [badAttestation] }),
  );
  expectEvidenceError(() =>
    mod.validateTddGatePayload({ ...tddGatePayload(), redAttestations: "none" }),
  );
  expectEvidenceError(() =>
    mod.validateTddGatePayload({ ...tddGatePayload(), greenEvidence: [badAttestation] }),
  );
  expectEvidenceError(() =>
    mod.validateTddGatePayload({ ...tddGatePayload(), docsOnlyRationale: "" }),
  );
  expectEvidenceError(() =>
    mod.validateTddGatePayload({
      ...tddGatePayload(),
      redAttestations: [],
      greenEvidence: [],
    }),
  );
  expectEvidenceError(() =>
    mod.validateTddGatePayload({ ...tddGatePayload(), finalCommitSha: "bad" }),
  );
  expectEvidenceError(() => mod.validateTddGatePayload({ ...tddGatePayload(), extra: 1 }));
  expectEvidenceError(() =>
    mod.validateTddGatePayload({
      ...tddGatePayload(),
      redAttestations: [
        { ...(tddGatePayload().redAttestations as Array<Record<string, unknown>>)[0], id: "" },
      ],
    }),
  );

  for (const [field, value] of [
    ["prNumber", 0],
    ["baseCommitSha", "bad"],
    ["reviewedHeadCommit", "bad"],
    ["reviewedSubjectTreeSha", "bad"],
    ["mergeMethod", "octopus"],
    ["mergeCommitSha", "bad"],
    ["mergedTreeSha", "bad"],
    ["verified", "true"],
    ["checkedAt", "bad"],
    ["runId", ""],
  ] as Array<[string, unknown]>) {
    const payload = mergedTreePayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateMergedTreeVerificationPayload(payload), field);
  }
  expectEvidenceError(() =>
    mod.validateMergedTreeVerificationPayload({ ...mergedTreePayload(), extra: 1 }),
  );
  expectEvidenceError(() =>
    mod.validateMergedTreeVerificationPayload({
      ...mergedTreePayload(),
      mergedTreeSha: GIT_A,
    }),
  );

  for (const [field, value] of [
    ["version", "0.1.0"],
    ["releaseType", ""],
    ["planRevision", 0],
    ["planContentSha256", "bad"],
    ["previousTag", 5],
    ["rule", ""],
    ["valid", "yes"],
    ["commitSha", "bad"],
    ["baseCommitSha", "bad"],
    ["recordedAt", "bad"],
  ] as Array<[string, unknown]>) {
    const payload = versionValidationPayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateVersionValidationPayload(payload), field);
  }
  expectEvidenceError(() =>
    mod.validateVersionValidationPayload({ ...versionValidationPayload(), extra: 1 }),
  );

  for (const [field, value] of [
    ["version", "v1.0"],
    ["candidateTreeSha", "bad"],
    ["releasePr", 0],
    ["mergeCommit", "bad"],
    ["verifiedAt", "bad"],
    ["signerFingerprint", ""],
  ] as Array<[string, unknown]>) {
    const payload = tagPayload();
    payload[field] = value;
    expectEvidenceError(() => mod.validateTagPayload(payload), field);
    expectEvidenceError(() =>
      mod.validateTagAnnotation({ ...tagPayload(), [field]: value, signature: "c2ln" }),
    );
  }
  expectEvidenceError(() => mod.validateTagPayload({ ...tagPayload(), signature: "extra" }));
  expectEvidenceError(() => mod.validateTagAnnotation({ ...tagPayload(), signature: "" }));
  expectEvidenceError(() => mod.validateTagAnnotation({ ...tagPayload(), extra: 1 }));
});

test("validateDeveloperAuthorizationProof accepts signed approval and acceptance proofs", async () => {
  const mod = await loadEvidence();
  const proof = approvalProof();
  proof.confirmation.targetDigest = mod.computeTargetDigest(proof.target);
  const domainCalls: Array<{
    domain: string;
    fingerprint: string;
    payload: unknown;
    signature: string;
  }> = [];
  const context = proofContext(mod, proof, {
    verifyPluginSignature: (domain, payload, signature, fingerprint) => {
      domainCalls.push({ domain, payload, signature, fingerprint });
      return true;
    },
  });
  const validated = mod.validateDeveloperAuthorizationProof(proof, context);
  assert.equal(validated.domain, "loomcode/developer-approval/v1");
  assert.equal(
    validated.proofDigest,
    mod.sha256Hex(mod.canonicalJson(validated.proofWithoutSignature)),
  );
  assert.equal("proofSignature" in validated.proofWithoutSignature, false);
  assert.equal(domainCalls.length, 1);
  assert.equal(domainCalls[0].domain, "loomcode/developer-approval/v1");
  assert.equal(domainCalls[0].fingerprint, FP);
  assert.equal(domainCalls[0].signature, proof.proofSignature);

  const acceptance = {
    ...approvalProof(),
    purpose: "acceptance",
    target: {
      kind: "acceptance",
      version: "v0.1.0",
      candidateTreeSha: GIT_A,
      releaseBranchHead: GIT_B,
    },
    session: {
      sessionID: "ses_dev_cli",
      agent: "plan",
      origin: "interactive-cli",
      metadataInteractive: true,
    },
    confirmation: {
      method: "form",
      confirmed: true,
      confirmedAt,
      nonce: NONCE,
      targetDigest: "",
    },
  } satisfies DeveloperAuthorizationProof;
  acceptance.confirmation.targetDigest = mod.computeTargetDigest(acceptance.target);
  const acceptanceCtx = proofContext(mod, acceptance, {
    purpose: "acceptance",
    expectedTarget: acceptance.target,
    adapterSessionMetadata: {
      sessionID: "ses_dev_cli",
      agent: "plan",
      origin: "interactive-cli",
      metadataInteractive: true,
    },
  });
  const validatedAcceptance = mod.validateDeveloperAuthorizationProof(acceptance, acceptanceCtx);
  assert.equal(validatedAcceptance.domain, "loomcode/developer-acceptance/v1");
});

test("validateDeveloperAuthorizationProof rejects tool, orchestrated, mismatched, expired, and tampered proofs", async () => {
  const mod = await loadEvidence();
  const baseProof = (): DeveloperAuthorizationProof => {
    const proof = approvalProof();
    proof.confirmation.targetDigest = mod.computeTargetDigest(proof.target);
    return proof;
  };
  const reject = (
    mutate: (proof: DeveloperAuthorizationProof, context: ProofValidationContext) => void,
    messagePart?: string,
  ): void => {
    const proof = baseProof();
    const context = proofContext(mod, proof);
    mutate(proof, context);
    expectEvidenceError(() => mod.validateDeveloperAuthorizationProof(proof, context), messagePart);
  };

  reject((proof) => {
    proof.toolCallId = "call-1";
  }, "toolCallId");
  reject((proof) => {
    (proof as unknown as Record<string, unknown>).extra = true;
  }, "unknown");
  reject((proof) => {
    proof.origin = "tool";
  });
  reject((proof) => {
    proof.purpose = "other";
  }, "purpose");
  reject((proof) => {
    proof.nonce = "short";
  }, "nonce");
  reject((proof) => {
    proof.issuedAt = "bad";
  }, "issuedAt");
  reject((proof) => {
    proof.expiresAt = issuedAt;
  }, "expires");
  reject((proof) => {
    proof.expiresAt = "2026-12-19T10:05:00.001Z";
  }, "five|duration|expires");
  reject((_, context) => {
    context.now = "2026-12-19T09:58:00.000Z";
  }, "future|not yet|issued");
  reject((_, context) => {
    context.now = "2026-12-19T10:05:00.000Z";
  }, "expired");
  reject((proof) => {
    proof.confirmation.confirmedAt = "2026-12-19T09:58:00.000Z";
  }, "confirmedAt");
  reject((proof) => {
    proof.confirmation.confirmedAt = "2026-12-19T10:04:01.000Z";
  }, "confirmedAt");
  reject((proof) => {
    proof.confirmation.nonce = "0".repeat(32);
  }, "confirmation.nonce|nonce");
  reject((proof) => {
    proof.confirmation.targetDigest = SHA_A;
  }, "targetDigest");
  reject((proof) => {
    proof.confirmation.confirmed = false;
  }, "confirmed");
  reject((proof) => {
    proof.confirmation.method = "auto";
  }, "method");
  reject((proof) => {
    proof.session.metadataInteractive = false;
  }, "interactive|metadata");
  reject((proof) => {
    proof.session.agent = "unknown-agent";
  }, "allowlist|agent");
  reject((proof, context) => {
    proof.session.agent = "loom-author";
    context.interactiveDeveloperAgents = ["build", "loom-author"];
    (
      context as unknown as { adapterSessionMetadata: Record<string, unknown> }
    ).adapterSessionMetadata = {
      sessionID: "ses_dev",
      agent: "loom-author",
      origin: "interactive-tui",
      metadataInteractive: true,
    };
  }, "loom|agent|allowlist");
  reject((proof) => {
    proof.session.agent = "loom-author";
  }, "loom|agent|allowlist");
  reject((_, context) => {
    context.orchestrationSessionIds = ["ses_dev"];
  }, "orchestrat");
  reject((_, context) => {
    context.adapterSessionMetadata = null;
  }, "session");
  reject((_, context) => {
    context.adapterSessionMetadata = {
      sessionID: "other",
      agent: "build",
      origin: "interactive-tui",
      metadataInteractive: true,
    };
  }, "session");
  reject((_, context) => {
    context.adapterSessionMetadata = {
      sessionID: "ses_dev",
      agent: "plan",
      origin: "interactive-tui",
      metadataInteractive: true,
    };
  }, "session");
  reject((proof) => {
    proof.developerIdentity = { id: "someone-else", keyFingerprint: FP };
  }, "identity");
  reject((proof) => {
    proof.developerIdentity.keyFingerprint = SHA_A;
  }, "identity");
  reject((_, context) => {
    context.expectedTarget = {
      kind: "approval",
      artifact: ".loom/architecture/architecture.md",
      documentId: "architecture",
      revision: 1,
      contentSha256: SHA_B,
    };
  }, "target");
  reject((proof, context) => {
    context.purpose = "acceptance";
  }, "purpose");
  reject((_, context) => {
    context.purpose = "other";
  });
  reject((_, context) => {
    context.verifyPluginSignature = () => false;
  }, "signature");
  reject((proof) => {
    proof.proofId = "";
  }, "proofId");
  reject((proof) => {
    proof.proofSignature = "";
  }, "signature");
  reject((proof) => {
    proof.target = { kind: "approval", artifact: "x" };
  }, "target");
  reject((proof) => {
    proof.target = { kind: "other" };
  }, "target");
  reject((proof) => {
    proof.session = { ...proof.session, origin: "tool" };
  }, "origin");
  reject((proof) => {
    proof.confirmation = { ...proof.confirmation, nonce: 1 };
  });
  reject((proof) => {
    proof.developerIdentity = { id: "codingpotato", keyFingerprint: "bad" };
  });
  reject((proof) => {
    proof.confirmation = { ...proof.confirmation, targetDigest: 1 };
  });
  reject((proof) => {
    proof.session = { ...proof.session, sessionID: "" };
  });
  reject((proof) => {
    proof.proofId = 5 as unknown as string;
  });
  reject((proof) => {
    (proof as unknown as Record<string, unknown>).confirmation = null;
  });
  reject((proof) => {
    proof.issuedAt = "2026-12-19T09:59:00.000Z";
    proof.expiresAt = "2026-12-19T10:04:00.000Z";
    proof.confirmation.confirmedAt = "2026-12-19T10:04:00.000Z";
  });
  reject((_, context) => {
    context.now = "2026-12-19T09:59:00.000Z";
    context.purpose = "approval";
  });
  const badContextProof = baseProof();
  expectEvidenceError(() =>
    mod.validateDeveloperAuthorizationProof(badContextProof, {
      ...proofContext(mod, badContextProof),
      now: "not-a-date",
    }),
  );
  expectEvidenceError(() =>
    mod.validateDeveloperAuthorizationProof(baseProof(), null as unknown as ProofValidationContext),
  );
  expectEvidenceError(() =>
    mod.validateDeveloperAuthorizationProof(badContextProof, {
      ...proofContext(mod, badContextProof),
      now: new Date("invalid"),
    }),
  );
  expectEvidenceError(() =>
    mod.validateDeveloperAuthorizationProof(badContextProof, {
      ...proofContext(mod, badContextProof),
      orchestrationSessionIds: "none" as unknown as string[],
    }),
  );
  expectEvidenceError(() =>
    mod.validateDeveloperAuthorizationProof(badContextProof, {
      ...proofContext(mod, badContextProof),
      verifyPluginSignature: "bad" as unknown as ProofValidationContext["verifyPluginSignature"],
    }),
  );
  expectEvidenceError(
    () =>
      mod.validateDeveloperAuthorizationProof(badContextProof, {
        ...proofContext(mod, badContextProof),
        verifyPluginSignature: () => {
          throw "plugin verify failed";
        },
      }),
    "signature|verif",
  );
  const approvalTarget = baseProof().target;
  assert.throws(() => mod.computeTargetDigest({ kind: "acceptance", version: "bad" }));
  expectEvidenceError(() =>
    mod.validateDeveloperAuthorizationProof(
      { ...baseProof(), purpose: "acceptance", target: approvalTarget },
      proofContext(mod, baseProof(), { purpose: "acceptance", expectedTarget: approvalTarget }),
    ),
  );
});
