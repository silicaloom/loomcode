import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import {
  GIT_A,
  GIT_D,
  NOW,
  approvalPayloadFor,
  acceptancePayloadFor,
  defaultInteractiveCallbacks,
  initializeTestProvider,
  loadKeyModules,
  makeAcceptanceProof,
  makeApprovalProof,
  makeTempDir,
  proofContextFor,
  type DeveloperAuthorizationProof,
  type ProofValidationContext,
} from "../helpers/keys.ts";

function assertFailure(
  error: unknown,
  options: { code?: RegExp; message?: RegExp; keyErrorOnly?: boolean } = {},
): true {
  const failure = error as {
    code?: string;
    message: string;
    nextAction?: string;
    path?: string;
  };
  assert.ok(failure.message.length > 0);
  assert.ok(failure.nextAction && failure.nextAction.length > 0, "nextAction must be actionable");
  assert.ok(failure.path && failure.path.length > 0, "path must be present");
  if (options.keyErrorOnly ?? true) {
    assert.match(failure.code ?? "", /^KEY_/);
  } else {
    assert.match(failure.code ?? "", /^(KEY_|EVIDENCE_)/);
  }
  if (options.code) {
    assert.match(failure.code ?? "", options.code);
  }
  if (options.message) {
    assert.match(failure.message, options.message);
  }
  return true;
}

async function readTrustJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

test("initialize generates and pins Ed25519 plugin and developer keys without private key material", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir);
  const trust = setup.provider.trustConfig();

  assert.equal(trust.version, 1);
  assert.equal(trust.developerIdentity.id, "codingpotato");
  assert.match(trust.developerIdentity.keyFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(trust.activeKeys.developer, trust.developerIdentity.keyFingerprint);
  assert.equal(trust.activeKeys.plugin, setup.provider.pluginKeyFingerprint());
  assert.equal(trust.keys[trust.activeKeys.plugin]?.kind, "plugin");
  assert.equal(trust.keys[trust.activeKeys.plugin]?.algorithm, "ed25519");
  assert.equal(trust.keys[trust.activeKeys.developer]?.kind, "developer");
  assert.equal(trust.keys[trust.activeKeys.developer]?.algorithm, "ed25519");
  assert.equal(trust.keys[trust.activeKeys.plugin]?.createdAt, NOW);
  assert.equal(trust.keys[trust.activeKeys.developer]?.createdAt, NOW);
  assert.match(trust.keys[trust.activeKeys.plugin]?.publicKeyPem ?? "", /BEGIN PUBLIC KEY/);
  assert.deepEqual(trust.interactiveDeveloperAgents, ["build", "plan"]);
  assert.deepEqual(trust.keyStorage, {
    developer: {
      provider: "in-process-broker",
      reference: "loomcode:loomcode-test:developer",
    },
    plugin: { provider: "in-process-broker", reference: "loomcode:loomcode-test:plugin" },
  });
  assert.equal(trust.worktreeRoot, setup.worktreeRoot);
  assert.deepEqual(setup.provider.authoritativeDeveloperIdentity(), trust.developerIdentity);

  const fileText = await readFile(setup.trustConfigPath, "utf8");
  assert.doesNotMatch(fileText, /PRIVATE KEY/);
  const pluginPrivateKey = await setup.store.loadPrivateKey(trust.keyStorage.plugin.reference);
  const developerPrivateKey = await setup.store.loadPrivateKey(
    trust.keyStorage.developer.reference,
  );
  assert.ok(pluginPrivateKey && pluginPrivateKey.includes("PRIVATE KEY"));
  assert.ok(developerPrivateKey && developerPrivateKey.includes("PRIVATE KEY"));
  assert.equal(fileText.includes(pluginPrivateKey), false);
  assert.equal(fileText.includes(developerPrivateKey), false);
  assert.equal((await stat(setup.trustConfigPath)).mode & 0o777, 0o600);
  assert.equal(await setup.store.hasKey?.(trust.keyStorage.plugin.reference), true);
  assert.equal(await setup.store.hasKey?.(trust.keyStorage.developer.reference), true);
});

test("initialize fails closed when trust config already exists or options are invalid", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  await initializeTestProvider(modules, dir);
  await assert.rejects(
    () => initializeTestProvider(modules, dir),
    (error: unknown) => assertFailure(error, { code: /ALREADY|EXIST/i, message: /exist/i }),
  );
  const otherDir = await makeTempDir(t);
  await assert.rejects(
    () => initializeTestProvider(modules, otherDir, { developerIdentityId: "" }),
    (error: unknown) => assertFailure(error, { code: /INVALID|PROVISION/i }),
  );
  const rsa = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const ec = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  for (const [name, privateKeyPem] of [
    ["rsa", rsa.privateKey],
    ["ec", ec.privateKey],
  ] as Array<[string, string]>) {
    const keyDir = await makeTempDir(t);
    await assert.rejects(
      () =>
        initializeTestProvider(modules, keyDir, {
          developerPrivateKeyPem: privateKeyPem,
        }),
      (error: unknown) => assertFailure(error, { code: /INVALID/i, message: /ed25519|private/i }),
      `${name} private key must be rejected`,
    );
  }
});

test("signPlugin and verifyPlugin use the standard envelope preimage and reject tampering", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const { provider } = await initializeTestProvider(modules, dir);
  const { DOMAINS } = modules.evidence;
  const pluginFingerprint = provider.pluginKeyFingerprint();
  const payload = {
    checkName: "unit",
    command: ["node", "--test", "test/unit"],
    exitCode: 0,
    passed: true,
  };

  const envelope = await provider.signPlugin(DOMAINS.pluginVerification, payload);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.domain, DOMAINS.pluginVerification);
  assert.deepEqual(envelope.signer, { kind: "plugin", fingerprint: pluginFingerprint });
  assert.deepEqual(envelope.payload, payload);
  assert.ok(envelope.signature.length > 0);
  assert.deepEqual(
    modules.evidence.validateSignedEnvelope(envelope, {
      domain: DOMAINS.pluginVerification,
      signerKind: "plugin",
      fingerprint: pluginFingerprint,
    }),
    envelope,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginVerification,
      payload,
      envelope.signature,
      pluginFingerprint,
    ),
    true,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginVerification,
      { ...payload, passed: false },
      envelope.signature,
      pluginFingerprint,
    ),
    false,
  );
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginReview, payload, envelope.signature, pluginFingerprint),
    false,
  );
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginVerification, payload, envelope.signature, "0".repeat(64)),
    false,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginVerification,
      payload,
      `${envelope.signature.slice(0, -4)}AAAA`,
      pluginFingerprint,
    ),
    false,
  );
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginVerification, payload, "not-base64!", pluginFingerprint),
    false,
  );
  assert.equal(
    provider.verifyPlugin("loomcode/unknown/v1", payload, envelope.signature, pluginFingerprint),
    false,
  );

  await assert.rejects(
    () => provider.signPlugin("loomcode/unknown/v1", payload),
    (error: unknown) => assertFailure(error, { message: /domain/i }),
  );
  await assert.rejects(
    () => provider.signPlugin(DOMAINS.pluginVerification, { bad: undefined }),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false }),
  );
});

test("tag payloads sign and verify via signPlugin with signature excluded from the signed payload", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const { provider } = await initializeTestProvider(modules, dir);
  const { DOMAINS } = modules.evidence;
  const payload = {
    version: "v0.1.0",
    candidateTreeSha: GIT_D,
    releasePr: 15,
    mergeCommit: GIT_A,
    verifiedAt: NOW,
    signerFingerprint: provider.pluginKeyFingerprint(),
  };
  const envelope = await provider.signPlugin(DOMAINS.pluginTag, payload);
  assert.equal(Object.prototype.hasOwnProperty.call(envelope.payload, "signature"), false);
  assert.deepEqual(modules.evidence.validateTagPayload(payload), payload);
  const annotation = { ...payload, signature: envelope.signature };
  assert.deepEqual(modules.evidence.validateTagAnnotation(annotation), annotation);
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginTag,
      payload,
      envelope.signature,
      envelope.signer.fingerprint,
    ),
    true,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginTag,
      { ...payload, releasePr: 16 },
      envelope.signature,
      envelope.signer.fingerprint,
    ),
    false,
  );
});

test("signDeveloper signs approval and acceptance only with valid interactive proofs and authoritative identity", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  let adapterMetadata: Record<string, unknown> | null = null;
  let orchestrationIds: string[] = [];
  const setup = await initializeTestProvider(modules, dir, {
    adapterSessionMetadata: (sessionID: string) => {
      if (sessionID === "ses_dev") {
        return (
          adapterMetadata ?? {
            sessionID: "ses_dev",
            agent: "build",
            origin: "interactive-tui",
            metadataInteractive: true,
          }
        );
      }
      if (sessionID === "ses_dev_cli") {
        return (
          adapterMetadata ?? {
            sessionID: "ses_dev_cli",
            agent: "plan",
            origin: "interactive-cli",
            metadataInteractive: true,
          }
        );
      }
      return null;
    },
    orchestrationSessionIds: () => orchestrationIds,
  });
  const { provider } = setup;
  const { DOMAINS } = modules.evidence;
  const developerFingerprint = provider.authoritativeDeveloperIdentity().keyFingerprint;
  const pluginFingerprint = provider.pluginKeyFingerprint();

  const approval = await makeApprovalProof(modules.evidence, provider);
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.developerApproval,
      approval.proofWithoutSignature,
      approval.proof.proofSignature,
      pluginFingerprint,
    ),
    true,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.developerAcceptance,
      approval.proofWithoutSignature,
      approval.proof.proofSignature,
      pluginFingerprint,
    ),
    false,
  );
  const approvalPayload = approvalPayloadFor(approval.proof, approval.proofDigest);
  const approvalEnvelope = await provider.signDeveloper(
    DOMAINS.developerApproval,
    approvalPayload,
    approval.proof,
  );
  assert.deepEqual(approvalEnvelope.signer, {
    kind: "developer",
    fingerprint: developerFingerprint,
  });
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      approvalPayload,
      approvalEnvelope.signature,
      developerFingerprint,
    ),
    true,
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerAcceptance,
      approvalPayload,
      approvalEnvelope.signature,
      developerFingerprint,
    ),
    false,
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      { ...approvalPayload, revision: 6 },
      approvalEnvelope.signature,
      developerFingerprint,
    ),
    false,
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      approvalPayload,
      approvalEnvelope.signature,
      pluginFingerprint,
    ),
    false,
  );

  const acceptance = await makeAcceptanceProof(modules.evidence, provider, {
    nonce: "b".repeat(32),
  });
  const acceptancePayload = acceptancePayloadFor(acceptance.proof, acceptance.proofDigest);
  const acceptanceEnvelope = await provider.signDeveloper(
    DOMAINS.developerAcceptance,
    acceptancePayload,
    acceptance.proof,
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerAcceptance,
      acceptancePayload,
      acceptanceEnvelope.signature,
      developerFingerprint,
    ),
    true,
  );

  // Signing is unreachable without a proof or with a mismatched proof/domain/payload.
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayload,
        undefined as unknown as DeveloperAuthorizationProof,
      ),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false }),
  );
  await assert.rejects(
    () => provider.signDeveloper(DOMAINS.developerAcceptance, approvalPayload, approval.proof),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false, message: /purpose/i }),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(DOMAINS.developerApproval, approvalPayload, {
        ...approval.proof,
        proofSignature: `${approval.proof.proofSignature.slice(0, -4)}AAAA`,
      }),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false, message: /signature/i }),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(DOMAINS.developerApproval, approvalPayload, {
        ...approval.proof,
        origin: "tool",
      }),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false }),
  );

  for (const overrides of [
    { approver: { id: "display-label", keyFingerprint: developerFingerprint } },
    { approver: { id: "codingpotato", keyFingerprint: "0".repeat(64) } },
    { proofId: "other-proof" },
    { nonce: "1".repeat(32) },
    { proofDigest: "0".repeat(64) },
    { artifact: ".loom/architecture/architecture.md" },
    { documentId: "architecture" },
    { revision: 6 },
    { contentSha256: "b".repeat(64) },
  ]) {
    await assert.rejects(
      () =>
        provider.signDeveloper(
          DOMAINS.developerApproval,
          approvalPayloadFor(approval.proof, approval.proofDigest, overrides),
          approval.proof,
        ),
      (error: unknown) => assertFailure(error, { keyErrorOnly: false }),
    );
  }
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerAcceptance,
        acceptancePayloadFor(acceptance.proof, acceptance.proofDigest, {
          candidateTreeSha: "4".repeat(40),
        }),
        acceptance.proof,
      ),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false }),
  );

  // Non-allowlisted agent, orchestrated session, adapter metadata mismatch, and expiry.
  const loomProof = await makeApprovalProof(modules.evidence, provider, {
    session: {
      sessionID: "ses_dev",
      agent: "loom-author",
      origin: "interactive-tui",
      metadataInteractive: true,
    },
  });
  adapterMetadata = {
    sessionID: "ses_dev",
    agent: "loom-author",
    origin: "interactive-tui",
    metadataInteractive: true,
  };
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(loomProof.proof, loomProof.proofDigest),
        loomProof.proof,
      ),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false, message: /agent|allowlist/i }),
  );
  adapterMetadata = null;
  orchestrationIds = ["ses_dev"];
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(approval.proof, approval.proofDigest),
        approval.proof,
      ),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false, message: /orchestrat/i }),
  );
  orchestrationIds = [];
  adapterMetadata = {
    sessionID: "ses_dev",
    agent: "plan",
    origin: "interactive-tui",
    metadataInteractive: true,
  };
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(approval.proof, approval.proofDigest),
        approval.proof,
      ),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false, message: /session/i }),
  );
  adapterMetadata = null;

  const expiredProof = await makeApprovalProof(modules.evidence, provider, {
    issuedAt: "2026-12-19T09:50:00.000Z",
    expiresAt: "2026-12-19T09:55:00.000Z",
    confirmation: { confirmedAt: "2026-12-19T09:50:30.000Z" },
  });
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(expiredProof.proof, expiredProof.proofDigest),
        expiredProof.proof,
      ),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false, message: /expired/i }),
  );
});

test("signDeveloper fails closed when adapter session metadata, orchestration, or nonce store wiring is missing", async (t) => {
  const modules = await loadKeyModules();
  const { DOMAINS } = modules.evidence;
  const callbacks = defaultInteractiveCallbacks();
  const cases: Array<{
    name: string;
    overrides: Record<string, unknown>;
    message: RegExp;
  }> = [
    {
      name: "adapter metadata",
      overrides: { orchestrationSessionIds: () => [] },
      message: /adapter|session|metadata/i,
    },
    {
      name: "orchestration registry",
      overrides: {
        adapterSessionMetadata: callbacks.adapterSessionMetadata,
      },
      message: /orchestrat/i,
    },
    {
      name: "nonce store",
      overrides: { ...callbacks, nonceStore: undefined },
      message: /nonce/i,
    },
  ];
  for (const testCase of cases) {
    const dir = await makeTempDir(t);
    const setup = await initializeTestProvider(modules, dir, testCase.overrides);
    const built = await makeApprovalProof(modules.evidence, setup.provider);
    const payload = approvalPayloadFor(built.proof, built.proofDigest);
    await assert.rejects(
      () => setup.provider.signDeveloper(DOMAINS.developerApproval, payload, built.proof),
      (error: unknown) =>
        assertFailure(error, {
          code: /INVALID|MISSING/i,
          message: testCase.message,
        }),
    );
  }
});

test("signDeveloper rejects replayed proof nonces and shares durable nonce state across fresh providers", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir, {
    ...defaultInteractiveCallbacks(),
  });
  const { DOMAINS } = modules.evidence;
  const built = await makeApprovalProof(modules.evidence, setup.provider, {
    nonce: "9".repeat(32),
  });
  const payload = approvalPayloadFor(built.proof, built.proofDigest);
  const envelope = await setup.provider.signDeveloper(
    DOMAINS.developerApproval,
    payload,
    built.proof,
  );
  assert.equal(envelope.signer.kind, "developer");
  await assert.rejects(
    () => setup.provider.signDeveloper(DOMAINS.developerApproval, payload, built.proof),
    (error: unknown) =>
      assertFailure(error, {
        keyErrorOnly: false,
        code: /EVIDENCE_INVALID/,
        message: /replay|used|nonce/i,
      }),
  );

  const freshNonceStore = new modules.nonceStore.FileNonceStore({
    filePath: join(dir, "home/.local/share/opencode/loomcode/nonces/loomcode-test.json"),
    now: () => new Date(NOW),
  });
  const fresh = await modules.protectedKeys.ProtectedKeyProvider.open({
    ...setup.options,
    nonceStore: freshNonceStore,
  });
  await assert.rejects(
    () => fresh.signDeveloper(DOMAINS.developerApproval, payload, built.proof),
    (error: unknown) =>
      assertFailure(error, {
        keyErrorOnly: false,
        code: /EVIDENCE_INVALID/,
        message: /replay|used|nonce/i,
      }),
  );
});

test("key rotation, retirement, and revocation preserve historical verification while revoked keys fail", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const { provider, store } = await initializeTestProvider(modules, dir, {
    ...defaultInteractiveCallbacks(),
  });
  const { DOMAINS } = modules.evidence;
  const oldPlugin = provider.pluginKeyFingerprint();
  const oldDeveloper = provider.authoritativeDeveloperIdentity().keyFingerprint;
  const payload = { taskId: "task-002", exitCode: 0 };
  const oldPluginEnvelope = await provider.signPlugin(DOMAINS.pluginTddGate, payload);
  const oldApprovalProof = await makeApprovalProof(modules.evidence, provider);
  const oldApprovalPayload = approvalPayloadFor(
    oldApprovalProof.proof,
    oldApprovalProof.proofDigest,
  );
  const oldApprovalEnvelope = await provider.signDeveloper(
    DOMAINS.developerApproval,
    oldApprovalPayload,
    oldApprovalProof.proof,
  );

  const afterPluginRotation = await provider.rotatePluginKey();
  const newPlugin = provider.pluginKeyFingerprint();
  assert.notEqual(newPlugin, oldPlugin);
  assert.equal(afterPluginRotation.activeKeys.plugin, newPlugin);
  assert.equal(afterPluginRotation.keys[oldPlugin]?.retiredAt, NOW);
  assert.equal(afterPluginRotation.keys[newPlugin]?.rotatedFrom, oldPlugin);
  assert.equal(afterPluginRotation.keys[newPlugin]?.createdAt, NOW);
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginTddGate, payload, oldPluginEnvelope.signature, oldPlugin),
    true,
  );
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginTddGate, payload, oldPluginEnvelope.signature, newPlugin),
    false,
  );
  const newPluginEnvelope = await provider.signPlugin(DOMAINS.pluginTddGate, payload);
  assert.equal(newPluginEnvelope.signer.fingerprint, newPlugin);
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginTddGate, payload, newPluginEnvelope.signature, newPlugin),
    true,
  );
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginTddGate, payload, newPluginEnvelope.signature, oldPlugin),
    false,
  );

  const afterDeveloperRotation = await provider.rotateDeveloperKey();
  const newDeveloper = provider.authoritativeDeveloperIdentity().keyFingerprint;
  assert.notEqual(newDeveloper, oldDeveloper);
  assert.equal(afterDeveloperRotation.developerIdentity.id, "codingpotato");
  assert.equal(afterDeveloperRotation.developerIdentity.keyFingerprint, newDeveloper);
  assert.equal(afterDeveloperRotation.keys[oldDeveloper]?.retiredAt, NOW);
  assert.equal(afterDeveloperRotation.keys[newDeveloper]?.rotatedFrom, oldDeveloper);
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      oldApprovalPayload,
      oldApprovalEnvelope.signature,
      oldDeveloper,
    ),
    true,
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      oldApprovalPayload,
      oldApprovalEnvelope.signature,
      newDeveloper,
    ),
    false,
  );
  const newProof = await makeApprovalProof(modules.evidence, provider, {
    proofId: "proof-new",
    nonce: "2".repeat(32),
  });
  const newApprovalPayload = approvalPayloadFor(newProof.proof, newProof.proofDigest);
  const newApprovalEnvelope = await provider.signDeveloper(
    DOMAINS.developerApproval,
    newApprovalPayload,
    newProof.proof,
  );
  assert.equal(newApprovalEnvelope.signer.fingerprint, newDeveloper);
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      newApprovalPayload,
      newApprovalEnvelope.signature,
      newDeveloper,
    ),
    true,
  );

  const afterRevocation = await provider.revokeKey(oldPlugin);
  assert.equal(afterRevocation.keys[oldPlugin]?.revokedAt, NOW);
  assert.equal(
    provider.verifyPlugin(DOMAINS.pluginTddGate, payload, oldPluginEnvelope.signature, oldPlugin),
    false,
  );
  await provider.revokeKey(oldDeveloper);
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      oldApprovalPayload,
      oldApprovalEnvelope.signature,
      oldDeveloper,
    ),
    false,
  );

  await assert.rejects(
    () => provider.retireKey(newPlugin),
    (error: unknown) => assertFailure(error, { code: /ACTIVE|ROTATE/i }),
  );
  await assert.rejects(
    () => provider.retireKey("0".repeat(64)),
    (error: unknown) => assertFailure(error, { code: /MISSING|UNKNOWN|NOT_FOUND/i }),
  );
  await assert.rejects(
    () => provider.revokeKey("0".repeat(64)),
    (error: unknown) => assertFailure(error, { code: /MISSING|UNKNOWN|NOT_FOUND/i }),
  );

  const revokedActive = await provider.revokeKey(newPlugin);
  assert.equal(revokedActive.keys[newPlugin]?.revokedAt, NOW);
  await assert.rejects(
    () => provider.signPlugin(DOMAINS.pluginTddGate, payload),
    (error: unknown) => assertFailure(error, { code: /REVOKED/i }),
  );
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: join(dir, "home/.config/opencode/loomcode/trust.json"),
        credentialStore: store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertFailure(error, { code: /REVOKED/i }),
  );
});

test("fresh provider after reload/cache deletion verifies prior evidence and fails closed on missing or invalid plugin keys", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir);
  const { DOMAINS } = modules.evidence;
  const payload = { prNumber: 4, round: 1, verdict: "approved" };
  const envelope = await setup.provider.signPlugin(DOMAINS.pluginReview, payload);
  const pluginFingerprint = setup.provider.pluginKeyFingerprint();
  const originalTrustText = await readFile(setup.trustConfigPath, "utf8");
  const cacheFile = join(dir, "cache-marker");
  await writeFile(cacheFile, "rebuildable", "utf8");
  const { rm } = await import("node:fs/promises");
  await rm(cacheFile, { force: true });

  const fresh = await modules.protectedKeys.ProtectedKeyProvider.open({
    trustConfigPath: setup.trustConfigPath,
    credentialStore: setup.store,
    now: () => new Date(NOW),
  });
  assert.equal(
    fresh.verifyPlugin(DOMAINS.pluginReview, payload, envelope.signature, pluginFingerprint),
    true,
  );
  const freshEnvelope = await fresh.signPlugin(DOMAINS.pluginReview, { prNumber: 5, round: 1 });
  assert.equal(freshEnvelope.signer.fingerprint, pluginFingerprint);

  const pluginReference = setup.provider.trustConfig().keyStorage.plugin.reference;

  // Missing active plugin private key fails closed.
  await setup.store.deleteKey(pluginReference);
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: setup.trustConfigPath,
        credentialStore: setup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertFailure(error, { code: /MISSING/i, message: /plugin|key/i }),
  );

  // A different private key under the same reference is a mismatch against pinned public key.
  await setup.store.generateKeyPair(pluginReference);
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: setup.trustConfigPath,
        credentialStore: setup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertFailure(error, { code: /MISMATCH/i }),
  );

  // Missing active developer private key also fails closed.
  const devDir = await makeTempDir(t);
  const devSetup = await initializeTestProvider(modules, devDir);
  await devSetup.store.deleteKey(devSetup.provider.trustConfig().keyStorage.developer.reference);
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: devSetup.trustConfigPath,
        credentialStore: devSetup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertFailure(error, { code: /MISSING/i, message: /developer|key/i }),
  );

  // Invalid trust config fail closed.
  const validTrust = JSON.parse(originalTrustText) as Record<string, unknown>;
  const tamperedTrust = structuredClone(validTrust);
  const pluginKey = (tamperedTrust.keys as Record<string, Record<string, unknown>>)[
    (tamperedTrust.activeKeys as Record<string, string>).plugin
  ];
  assert.ok(pluginKey);
  pluginKey.publicKeyPem = "-----BEGIN PUBLIC KEY-----\ninvalid\n-----END PUBLIC KEY-----";
  await writeFile(setup.trustConfigPath, JSON.stringify(tamperedTrust), "utf8");
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: setup.trustConfigPath,
        credentialStore: setup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertFailure(error, { code: /INVALID/i }),
  );
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: join(dir, "missing/trust.json"),
        credentialStore: setup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertFailure(error, { code: /MISSING|NOT_FOUND/i }),
  );
});

test("trust config validation rejects malformed, mismatched, and repository-style overrides", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir);
  const trust = setup.provider.trustConfig();
  assert.deepEqual(modules.protectedKeys.validateTrustConfig(trust), trust);
  const raw = await readTrustJson(setup.trustConfigPath);
  const pluginFingerprint = trust.activeKeys.plugin;
  const developerFingerprint = trust.activeKeys.developer;
  const otherStore = new modules.credentialStore.InMemoryCredentialStore();
  const otherKey = await otherStore.generateKeyPair("other");
  const pluginRecord = (raw.keys as Record<string, Record<string, unknown>>)[pluginFingerprint];
  assert.ok(pluginRecord);
  const pluginKeyRecord = pluginRecord;
  const developerRecord = (raw.keys as Record<string, Record<string, unknown>>)[
    developerFingerprint
  ];
  assert.ok(developerRecord);
  const developerPrivatePem = await setup.store.loadPrivateKey(
    trust.keyStorage.developer.reference,
  );
  assert.ok(developerPrivatePem);
  const rsa = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const ec = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  assert.throws(
    () => modules.credentialStore.publicKeyFingerprint(rsa.publicKey),
    (error: unknown) => assertFailure(error, { code: /INVALID/i, message: /ed25519|public/i }),
  );
  assert.throws(
    () => modules.credentialStore.publicKeyFingerprint(developerPrivatePem),
    (error: unknown) =>
      assertFailure(error, { code: /INVALID/i, message: /public|private|ed25519/i }),
  );

  const invalidCases: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...raw, version: 2 }, /version/i],
    [{ ...raw, extra: true }, /unknown|extra/i],
    [
      { ...raw, developerIdentity: { id: "", keyFingerprint: developerFingerprint } },
      /identity|id/i,
    ],
    [
      { ...raw, developerIdentity: { id: "codingpotato", keyFingerprint: pluginFingerprint } },
      /developer|identity/i,
    ],
    [
      { ...raw, activeKeys: { ...(raw.activeKeys as object), plugin: "0".repeat(64) } },
      /active|missing/i,
    ],
    [
      {
        ...raw,
        activeKeys: { developer: pluginFingerprint, plugin: developerFingerprint },
      },
      /kind|active/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [pluginFingerprint]: { ...pluginKeyRecord, publicKeyPem: otherKey.publicKeyPem },
        },
      },
      /fingerprint|mismatch/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [pluginFingerprint]: { ...pluginKeyRecord, publicKeyPem: "not-a-pem" },
        },
      },
      /public|key|pem|invalid/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [developerFingerprint]: {
            ...developerRecord,
            publicKeyPem: developerPrivatePem,
          },
        },
      },
      /public|private|ed25519/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [developerFingerprint]: { ...developerRecord, publicKeyPem: rsa.publicKey },
        },
      },
      /public|ed25519|key/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [developerFingerprint]: { ...developerRecord, publicKeyPem: ec.publicKey },
        },
      },
      /public|ed25519|key/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [developerFingerprint]: {
            ...developerRecord,
            rotatedFrom: developerFingerprint,
          },
        },
      },
      /rotatedFrom|same|reference/i,
    ],
    [
      {
        ...raw,
        keyStorage: {
          developer: { provider: "in-process-broker", reference: "shared-reference" },
          plugin: { provider: "in-process-broker", reference: "shared-reference" },
        },
      },
      /keyStorage|credential|reference|share/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [pluginFingerprint]: { ...pluginKeyRecord, algorithm: "rsa" },
        },
      },
      /algorithm/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [pluginFingerprint]: { ...pluginKeyRecord, createdAt: "not-a-date" },
        },
      },
      /createdAt/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [pluginFingerprint]: { ...pluginKeyRecord, retiredAt: "bad" },
        },
      },
      /retiredAt/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [pluginFingerprint]: { ...pluginKeyRecord, revokedAt: "bad" },
        },
      },
      /revokedAt/i,
    ],
    [
      {
        ...raw,
        keys: {
          ...(raw.keys as object),
          [pluginFingerprint]: { ...pluginKeyRecord, extra: true },
        },
      },
      /unknown|extra/i,
    ],
    [{ ...raw, interactiveDeveloperAgents: ["build", "loom-author"] }, /agent|loom/i],
    [{ ...raw, interactiveDeveloperAgents: [] }, /agent/i],
    [
      {
        ...raw,
        keyStorage: {
          ...(raw.keyStorage as object),
          plugin: { provider: "file", reference: "loomcode:plugin" },
        },
      },
      /provider/i,
    ],
    [
      {
        ...raw,
        keyStorage: {
          ...(raw.keyStorage as object),
          plugin: { provider: "in-process-broker", reference: "" },
        },
      },
      /reference/i,
    ],
    [{ ...raw, worktreeRoot: "" }, /worktreeRoot/i],
    [{ ...raw, keys: [] }, /keys/i],
  ];
  for (const [invalid, pattern] of invalidCases) {
    assert.throws(
      () => modules.protectedKeys.validateTrustConfig(invalid),
      (error: unknown) => assertFailure(error, { code: /INVALID/i, message: pattern }),
    );
  }
  assert.equal(
    (await modules.protectedKeys.readTrustConfig(setup.trustConfigPath)).activeKeys.plugin,
    pluginFingerprint,
  );
  await modules.protectedKeys.writeTrustConfig(setup.trustConfigPath, trust);
  assert.deepEqual(await modules.protectedKeys.readTrustConfig(setup.trustConfigPath), trust);
  assert.equal(trust.developerIdentity.keyFingerprint, developerFingerprint);
});

test("provisionDeveloperKey binds a new identity to a new fingerprint, imports keys, and retires the old key", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir, {
    ...defaultInteractiveCallbacks(),
  });
  const { DOMAINS } = modules.evidence;
  const oldDeveloper = setup.provider.authoritativeDeveloperIdentity();
  const oldProof = await makeApprovalProof(modules.evidence, setup.provider);
  const oldPayload = approvalPayloadFor(oldProof.proof, oldProof.proofDigest);
  const oldEnvelope = await setup.provider.signDeveloper(
    DOMAINS.developerApproval,
    oldPayload,
    oldProof.proof,
  );

  const afterProvision = await setup.provider.provisionDeveloperKey({ id: "new-developer" });
  const newIdentity = setup.provider.authoritativeDeveloperIdentity();
  assert.equal(newIdentity.id, "new-developer");
  assert.notEqual(newIdentity.keyFingerprint, oldDeveloper.keyFingerprint);
  assert.equal(afterProvision.developerIdentity.id, "new-developer");
  assert.equal(afterProvision.developerIdentity.keyFingerprint, newIdentity.keyFingerprint);
  assert.equal(afterProvision.activeKeys.developer, newIdentity.keyFingerprint);
  assert.equal(afterProvision.keys[oldDeveloper.keyFingerprint]?.retiredAt, NOW);
  assert.equal(
    afterProvision.keys[newIdentity.keyFingerprint]?.rotatedFrom,
    oldDeveloper.keyFingerprint,
  );
  assert.equal(
    setup.provider.verifyDeveloper(
      DOMAINS.developerApproval,
      oldPayload,
      oldEnvelope.signature,
      oldDeveloper.keyFingerprint,
    ),
    true,
  );

  const newProof = await makeApprovalProof(modules.evidence, setup.provider, {
    proofId: "proof-provisioned",
    nonce: "2".repeat(32),
  });
  assert.deepEqual(newProof.proof.developerIdentity, newIdentity);
  const newPayload = approvalPayloadFor(newProof.proof, newProof.proofDigest);
  const newEnvelope = await setup.provider.signDeveloper(
    DOMAINS.developerApproval,
    newPayload,
    newProof.proof,
  );
  assert.equal(
    setup.provider.verifyDeveloper(
      DOMAINS.developerApproval,
      newPayload,
      newEnvelope.signature,
      newIdentity.keyFingerprint,
    ),
    true,
  );
  await assert.rejects(
    () => setup.provider.signDeveloper(DOMAINS.developerApproval, oldPayload, oldProof.proof),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false }),
  );

  const imported = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const afterImport = await setup.provider.provisionDeveloperKey({
    id: "imported-developer",
    privateKeyPem: imported.privateKey,
  });
  const importedIdentity = setup.provider.authoritativeDeveloperIdentity();
  assert.equal(importedIdentity.id, "imported-developer");
  assert.equal(
    importedIdentity.keyFingerprint,
    modules.credentialStore.publicKeyFingerprint(imported.publicKey),
  );
  assert.equal(afterImport.keys[importedIdentity.keyFingerprint]?.publicKeyPem, imported.publicKey);
  const trustText = await readFile(setup.trustConfigPath, "utf8");
  assert.equal(trustText.includes(imported.privateKey), false);
  assert.doesNotMatch(trustText, /PRIVATE KEY/);
  const importedProof = await makeApprovalProof(modules.evidence, setup.provider, {
    proofId: "proof-imported",
    nonce: "3".repeat(32),
  });
  const importedPayload = approvalPayloadFor(importedProof.proof, importedProof.proofDigest);
  const importedEnvelope = await setup.provider.signDeveloper(
    DOMAINS.developerApproval,
    importedPayload,
    importedProof.proof,
  );
  const rsa = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const ec = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  for (const [name, privateKeyPem] of [
    ["rsa", rsa.privateKey],
    ["ec", ec.privateKey],
  ] as Array<[string, string]>) {
    await assert.rejects(
      () =>
        setup.provider.provisionDeveloperKey({
          id: `bad-${name}`,
          privateKeyPem,
        }),
      (error: unknown) => assertFailure(error, { code: /INVALID/i, message: /ed25519|private/i }),
      `${name} import must be rejected`,
    );
  }
  assert.deepEqual(setup.provider.authoritativeDeveloperIdentity(), importedIdentity);
  assert.equal(importedEnvelope.signer.fingerprint, importedIdentity.keyFingerprint);

  await assert.rejects(
    () => setup.provider.provisionDeveloperKey({ id: "" }),
    (error: unknown) => assertFailure(error, { code: /INVALID/i }),
  );
  await assert.rejects(
    () => setup.provider.provisionDeveloperKey({ id: "bad-key", privateKeyPem: "not-a-key" }),
    (error: unknown) => assertFailure(error, { code: /INVALID|MISSING/i }),
  );
});

test("proof context helper rejects invalid proof shapes through the core validator", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const { provider } = await initializeTestProvider(modules, dir);
  const built = await makeApprovalProof(modules.evidence, provider);
  const context: ProofValidationContext = proofContextFor(modules.evidence, built.proof, {
    now: "2026-12-19T10:10:00.000Z",
  });
  assert.throws(
    () => modules.evidence.validateDeveloperAuthorizationProof(built.proof, context),
    (error: unknown) => assertFailure(error, { keyErrorOnly: false, message: /expired/i }),
  );
  assert.deepEqual(
    modules.evidence.validateApprovalPayload(approvalPayloadFor(built.proof, built.proofDigest)),
    approvalPayloadFor(built.proof, built.proofDigest),
  );
  assert.deepEqual(
    modules.evidence.validateAcceptancePayload({
      ...acceptancePayloadFor(built.proof, built.proofDigest),
      version: "v0.1.0",
      candidateTreeSha: "1".repeat(40),
      releaseBranchHead: "2".repeat(40),
      approver: { ...built.proof.developerIdentity },
      proofId: built.proof.proofId,
      nonce: built.proof.nonce,
      proofDigest: built.proofDigest,
      scenarios: [],
    }),
    {
      ...acceptancePayloadFor(built.proof, built.proofDigest),
      version: "v0.1.0",
      candidateTreeSha: "1".repeat(40),
      releaseBranchHead: "2".repeat(40),
      approver: { ...built.proof.developerIdentity },
      proofId: built.proof.proofId,
      nonce: built.proof.nonce,
      proofDigest: built.proofDigest,
      scenarios: [],
    },
  );
});
