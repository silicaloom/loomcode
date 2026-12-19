import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import {
  EXPIRES_AT,
  ISSUED_AT,
  NOW,
  acceptancePayloadFor,
  acceptanceTarget,
  approvalPayloadFor,
  approvalTarget,
  initializeTestProvider,
  loadKeyModules,
  makeAcceptanceProof,
  makeApprovalProof,
  makeTempDir,
  proofContextFor,
  type DeveloperAuthorizationProof,
  type ProofValidationContext,
} from "../helpers/keys.ts";

function assertEvidenceError(error: unknown, message?: RegExp): true {
  const failure = error as { code?: string; message: string; nextAction?: string; path?: string };
  assert.equal(failure.code, "EVIDENCE_INVALID");
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  assert.ok(failure.path && failure.path.length > 0);
  if (message) {
    assert.match(failure.message, message);
  }
  return true;
}

test("interactive approval and acceptance proofs bind authoritative identity and sign developer evidence", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const metadata = new Map<string, Record<string, unknown>>([
    [
      "ses_dev",
      {
        sessionID: "ses_dev",
        agent: "build",
        origin: "interactive-tui",
        metadataInteractive: true,
      },
    ],
    [
      "ses_dev_cli",
      {
        sessionID: "ses_dev_cli",
        agent: "plan",
        origin: "interactive-cli",
        metadataInteractive: true,
      },
    ],
  ]);
  const store = new modules.nonceStore.FileNonceStore({
    filePath: join(dir, "home/.local/share/opencode/loomcode/nonces/loomcode-test.json"),
    now: () => new Date(NOW),
  });
  const setup = await initializeTestProvider(modules, dir, {
    adapterSessionMetadata: (sessionID: string) => metadata.get(sessionID) ?? null,
    orchestrationSessionIds: () => [],
    nonceStore: store,
  });
  const { provider } = setup;
  const { DOMAINS } = modules.evidence;
  const pluginFingerprint = provider.pluginKeyFingerprint();
  const identity = provider.authoritativeDeveloperIdentity();

  const approvalProof = await makeApprovalProof(modules.evidence, provider, {
    nonce: "a".repeat(32),
  });
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.developerApproval,
      approvalProof.proofWithoutSignature,
      approvalProof.proof.proofSignature,
      pluginFingerprint,
    ),
    true,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.developerAcceptance,
      approvalProof.proofWithoutSignature,
      approvalProof.proof.proofSignature,
      pluginFingerprint,
    ),
    false,
  );
  assert.equal(
    approvalProof.proof.confirmation.targetDigest,
    modules.evidence.computeTargetDigest(approvalProof.proof.target),
  );
  assert.equal(
    approvalProof.proofDigest,
    modules.evidence.sha256Hex(modules.evidence.canonicalJson(approvalProof.proofWithoutSignature)),
  );
  const approvalContext: ProofValidationContext = proofContextFor(
    modules.evidence,
    approvalProof.proof,
    {
      pluginFingerprint,
      verifyPluginSignature: (domain, payload, signature, fingerprint) =>
        provider.verifyPlugin(domain, payload, signature, fingerprint),
    },
  );
  const validatedApproval = modules.evidence.validateDeveloperAuthorizationProof(
    approvalProof.proof,
    approvalContext,
  );
  assert.equal(validatedApproval.domain, DOMAINS.developerApproval);
  assert.equal(validatedApproval.proofDigest, approvalProof.proofDigest);

  const approvalPayload = approvalPayloadFor(approvalProof.proof, approvalProof.proofDigest);
  assert.deepEqual(approvalPayload.approver, identity);
  const approvalEnvelope = await provider.signDeveloper(
    DOMAINS.developerApproval,
    approvalPayload,
    approvalProof.proof,
  );
  assert.equal(await store.has("a".repeat(32)), true);
  await assert.rejects(
    () =>
      modules.nonceStore.validateAndConsumeDeveloperProof(
        approvalProof.proof,
        approvalContext,
        store,
      ),
    (error: unknown) => assertEvidenceError(error, /replay|used|nonce/i),
  );
  assert.equal(approvalEnvelope.signer.kind, "developer");
  assert.equal(approvalEnvelope.signer.fingerprint, identity.keyFingerprint);
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      approvalPayload,
      approvalEnvelope.signature,
      identity.keyFingerprint,
    ),
    true,
  );
  const approvalPath = join(dir, "repo/.loom/evidence/approvals/requirements-r6.json");
  await mkdir(join(dir, "repo/.loom/evidence/approvals"), { recursive: true });
  await writeFile(approvalPath, modules.evidence.canonicalJson(approvalEnvelope), "utf8");

  const acceptanceProof = await makeAcceptanceProof(modules.evidence, provider, {
    nonce: "b".repeat(32),
  });
  const acceptanceContext = proofContextFor(modules.evidence, acceptanceProof.proof, {
    pluginFingerprint,
    verifyPluginSignature: (domain, payload, signature, fingerprint) =>
      provider.verifyPlugin(domain, payload, signature, fingerprint),
  });
  const validatedAcceptance = modules.evidence.validateDeveloperAuthorizationProof(
    acceptanceProof.proof,
    acceptanceContext,
  );
  assert.equal(validatedAcceptance.domain, DOMAINS.developerAcceptance);
  const acceptancePayload = acceptancePayloadFor(
    acceptanceProof.proof,
    acceptanceProof.proofDigest,
  );
  const acceptanceEnvelope = await provider.signDeveloper(
    DOMAINS.developerAcceptance,
    acceptancePayload,
    acceptanceProof.proof,
  );
  assert.equal(await store.has("b".repeat(32)), true);
  await assert.rejects(
    () =>
      modules.nonceStore.validateAndConsumeDeveloperProof(
        acceptanceProof.proof,
        acceptanceContext,
        store,
      ),
    (error: unknown) => assertEvidenceError(error, /replay|used|nonce/i),
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerAcceptance,
      acceptancePayload,
      acceptanceEnvelope.signature,
      identity.keyFingerprint,
    ),
    true,
  );
  const acceptancePath = join(dir, "repo/.loom/evidence/acceptance/v0.1.0.json");
  await mkdir(join(dir, "repo/.loom/evidence/acceptance"), { recursive: true });
  await writeFile(acceptancePath, modules.evidence.canonicalJson(acceptanceEnvelope), "utf8");

  const fresh = await modules.protectedKeys.ProtectedKeyProvider.open({
    trustConfigPath: setup.trustConfigPath,
    credentialStore: setup.store,
    now: () => new Date(NOW),
  });
  const storedApproval = JSON.parse(
    await readFile(approvalPath, "utf8"),
  ) as typeof approvalEnvelope;
  const storedAcceptance = JSON.parse(
    await readFile(acceptancePath, "utf8"),
  ) as typeof acceptanceEnvelope;
  assert.equal(
    fresh.verifyDeveloper(
      DOMAINS.developerApproval,
      storedApproval.payload,
      storedApproval.signature,
      storedApproval.signer.fingerprint,
    ),
    true,
  );
  assert.equal(
    fresh.verifyDeveloper(
      DOMAINS.developerAcceptance,
      storedAcceptance.payload,
      storedAcceptance.signature,
      storedAcceptance.signer.fingerprint,
    ),
    true,
  );
  assert.equal(
    fresh.verifyDeveloper(
      DOMAINS.developerApproval,
      storedAcceptance.payload,
      storedAcceptance.signature,
      storedAcceptance.signer.fingerprint,
    ),
    false,
  );
});

test("proof validation rejects self-approval, wrong purpose/target, timing, confirmation, and identity violations", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  let metadata: Record<string, unknown> | null = null;
  let orchestrationIds: string[] = [];
  const setup = await initializeTestProvider(modules, dir, {
    adapterSessionMetadata: (sessionID: string) => {
      if (sessionID !== "ses_dev") {
        return null;
      }
      return (
        metadata ?? {
          sessionID: "ses_dev",
          agent: "build",
          origin: "interactive-tui",
          metadataInteractive: true,
        }
      );
    },
    orchestrationSessionIds: () => orchestrationIds,
  });
  const { provider } = setup;
  const { DOMAINS } = modules.evidence;
  const pluginFingerprint = provider.pluginKeyFingerprint();
  const identity = provider.authoritativeDeveloperIdentity();

  const reject = async (
    options: Parameters<typeof makeApprovalProof>[2],
    contextOverrides: Partial<ProofValidationContext> = {},
    message?: RegExp,
    checkSign = true,
  ): Promise<void> => {
    const built = await makeApprovalProof(modules.evidence, provider, options);
    if (options?.session) {
      metadata = options.session;
    }
    const context = proofContextFor(modules.evidence, built.proof, {
      authoritativeDeveloperIdentity: identity,
      pluginFingerprint,
      verifyPluginSignature: (domain, payload, signature, fingerprint) =>
        provider.verifyPlugin(domain, payload, signature, fingerprint),
      ...contextOverrides,
    });
    assert.throws(
      () => modules.evidence.validateDeveloperAuthorizationProof(built.proof, context),
      (error: unknown) => assertEvidenceError(error, message),
    );
    if (
      checkSign &&
      contextOverrides.expectedTarget === undefined &&
      contextOverrides.now === undefined &&
      contextOverrides.purpose === undefined &&
      contextOverrides.orchestrationSessionIds === undefined
    ) {
      await assert.rejects(
        () =>
          provider.signDeveloper(
            DOMAINS.developerApproval,
            approvalPayloadFor(built.proof, built.proofDigest),
            built.proof,
          ),
        (error: unknown) => assertEvidenceError(error, message),
      );
    }
    metadata = null;
  };

  await reject({ origin: "tool" }, {}, /origin|interactive/i);
  await reject(
    { origin: "interactive-command", extra: { toolCallId: "call-1" } },
    {},
    /toolCallId/i,
  );
  await reject(
    {
      session: {
        sessionID: "ses_dev",
        agent: "loom-author",
        origin: "interactive-tui",
        metadataInteractive: true,
      },
    },
    {},
    /allowlist|agent/i,
  );
  await reject(
    {
      session: {
        sessionID: "ses_dev",
        agent: "build",
        origin: "interactive-tui",
        metadataInteractive: false,
      },
    },
    {},
    /interactive|metadata/i,
  );
  await reject({}, { orchestrationSessionIds: ["ses_dev"] }, /orchestrat/i);
  await reject({}, { purpose: "acceptance" }, /purpose/i, false);
  await reject({ signDomain: DOMAINS.developerAcceptance }, {}, /signature|verif/i);
  await reject({}, { expectedTarget: { ...approvalTarget(), revision: 6 } }, /target/i);
  await reject(
    { target: { ...approvalTarget(), artifact: ".loom/architecture/architecture.md" } },
    { expectedTarget: approvalTarget() },
    /target/i,
  );
  await reject({ confirmation: { targetDigest: "0".repeat(64) } }, {}, /targetDigest/i);
  await reject({ confirmation: { nonce: "0".repeat(32) } }, {}, /nonce/i);
  await reject({ confirmation: { confirmed: false } }, {}, /confirmed/i);
  await reject({ confirmation: { method: "auto" } }, {}, /method/i);
  await reject({ confirmation: { confirmedAt: "2026-12-19T09:58:00.000Z" } }, {}, /confirmedAt/i);
  await reject({ confirmation: { confirmedAt: "2026-12-19T10:04:01.000Z" } }, {}, /confirmedAt/i);
  await reject({ expiresAt: "2026-12-19T10:05:00.001Z" }, {}, /five|duration|expires/i);
  await reject({ expiresAt: ISSUED_AT }, {}, /expires/i);
  await reject({ issuedAt: "bad" }, {}, /issuedAt/i);
  await reject({}, { now: "2026-12-19T09:58:00.000Z" }, /future|issued|not yet/i);
  await reject({}, { now: "2026-12-19T10:05:00.000Z" }, /expired/i);
  await reject(
    { developerIdentity: { id: "intruder", keyFingerprint: identity.keyFingerprint } },
    {},
    /identity/i,
  );
  await reject(
    { developerIdentity: { id: identity.id, keyFingerprint: "0".repeat(64) } },
    {},
    /identity/i,
  );

  metadata = {
    sessionID: "ses_dev",
    agent: "plan",
    origin: "interactive-tui",
    metadataInteractive: true,
  };
  const metadataProof = await makeApprovalProof(modules.evidence, provider);
  assert.throws(
    () =>
      modules.evidence.validateDeveloperAuthorizationProof(
        metadataProof.proof,
        proofContextFor(modules.evidence, metadataProof.proof, {
          adapterSessionMetadata: metadata,
        }),
      ),
    (error: unknown) => assertEvidenceError(error, /session/i),
  );
  metadata = null;
  orchestrationIds = ["ses_dev"];
  const orchestrated = await makeApprovalProof(modules.evidence, provider);
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(orchestrated.proof, orchestrated.proofDigest),
        orchestrated.proof,
      ),
    (error: unknown) => assertEvidenceError(error, /orchestrat/i),
  );
  orchestrationIds = [];

  const validProof = await makeApprovalProof(modules.evidence, provider, {
    proofId: "proof-valid",
    nonce: "c".repeat(32),
  });
  const acceptanceProof = await makeAcceptanceProof(modules.evidence, provider, {
    proofId: "proof-acceptance",
    nonce: "d".repeat(32),
  });
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerAcceptance,
        acceptancePayloadFor(acceptanceProof.proof, acceptanceProof.proofDigest),
        validProof.proof,
      ),
    (error: unknown) => assertEvidenceError(error, /purpose/i),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(validProof.proof, validProof.proofDigest, {
          approver: { id: "repository-label", keyFingerprint: identity.keyFingerprint },
        }),
        validProof.proof,
      ),
    (error: unknown) => assertEvidenceError(error),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(validProof.proof, validProof.proofDigest, {
          proofDigest: "0".repeat(64),
        }),
        validProof.proof,
      ),
    (error: unknown) => assertEvidenceError(error),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(validProof.proof, validProof.proofDigest),
        undefined as unknown as DeveloperAuthorizationProof,
      ),
    (error: unknown) => assertEvidenceError(error),
  );
  assert.equal(acceptanceProof.proof.target.kind, acceptanceTarget().kind);
  assert.equal(EXPIRES_AT > NOW, true);
});
