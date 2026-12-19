import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { loadCoreModule, validRawConfig } from "../helpers/fixtures.ts";
import {
  EXPIRES_AT,
  ISSUED_AT,
  NOW,
  approvalPayloadFor,
  defaultInteractiveCallbacks,
  approvalTarget,
  initializeTestProvider,
  loadKeyModules,
  makeApprovalProof,
  makeTempDir,
  proofContextFor,
  type DeveloperAuthorizationProof,
  type KeyModules,
  type ProofValidationContext,
} from "../helpers/keys.ts";

interface ConfigModule {
  parseProjectConfig(raw: unknown): Record<string, unknown>;
}

async function loadConfigModule(): Promise<ConfigModule> {
  return loadCoreModule<ConfigModule>("src/core/config.ts");
}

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

function assertAnyFailure(error: unknown): true {
  const failure = error as { code?: string; message: string; nextAction?: string; path?: string };
  assert.match(failure.code ?? "", /^(EVIDENCE_|KEY_)/);
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  assert.ok(failure.path && failure.path.length > 0);
  return true;
}

function assertKeyError(error: unknown, code?: RegExp): true {
  const failure = error as { code?: string; message: string; nextAction?: string; path?: string };
  assert.match(failure.code ?? "", /^KEY_/);
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  assert.ok(failure.path && failure.path.length > 0);
  if (code) {
    assert.match(failure.code ?? "", code);
  }
  return true;
}

function contextFor(
  modules: KeyModules,
  provider: {
    pluginKeyFingerprint(): string;
    authoritativeDeveloperIdentity(): { id: string; keyFingerprint: string };
    verifyPlugin: ProofValidationContext["verifyPluginSignature"];
  },
  proof: DeveloperAuthorizationProof,
  overrides: Partial<ProofValidationContext> = {},
): ProofValidationContext {
  return proofContextFor(modules.evidence, proof, {
    authoritativeDeveloperIdentity: provider.authoritativeDeveloperIdentity(),
    pluginFingerprint: provider.pluginKeyFingerprint(),
    verifyPluginSignature: (domain, payload, signature, fingerprint) =>
      provider.verifyPlugin(domain, payload, signature, fingerprint),
    ...overrides,
  });
}

test("tampered, forged, wrong-domain, wrong-key, and revoked signed evidence fails verification", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const { provider } = await initializeTestProvider(modules, dir, {
    ...defaultInteractiveCallbacks(),
  });
  const { DOMAINS } = modules.evidence;
  const pluginFingerprint = provider.pluginKeyFingerprint();
  const developerFingerprint = provider.authoritativeDeveloperIdentity().keyFingerprint;
  const evidenceDir = join(dir, "repo/.loom/evidence/verification");
  await mkdir(evidenceDir, { recursive: true });

  const payload = {
    checkName: "unit",
    command: ["node", "--test", "test/unit"],
    exitCode: 0,
    passed: true,
    runId: "run-1",
  };
  const envelope = await provider.signPlugin(DOMAINS.pluginVerification, payload);
  const evidencePath = join(evidenceDir, "reviewed-merged-run-1.json");
  await writeFile(evidencePath, modules.evidence.canonicalJson(envelope), "utf8");
  const stored = JSON.parse(await readFile(evidencePath, "utf8")) as typeof envelope;
  assert.deepEqual(
    modules.evidence.validateSignedEnvelope(stored, {
      domain: DOMAINS.pluginVerification,
      signerKind: "plugin",
      fingerprint: pluginFingerprint,
    }),
    envelope,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginVerification,
      stored.payload,
      stored.signature,
      stored.signer.fingerprint,
    ),
    true,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginVerification,
      { ...payload, passed: false },
      stored.signature,
      stored.signer.fingerprint,
    ),
    false,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginReview,
      stored.payload,
      stored.signature,
      stored.signer.fingerprint,
    ),
    false,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginVerification,
      stored.payload,
      stored.signature,
      "0".repeat(64),
    ),
    false,
  );
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginVerification,
      stored.payload,
      "A".repeat(88),
      stored.signer.fingerprint,
    ),
    false,
  );
  assert.throws(
    () =>
      modules.evidence.validateSignedEnvelope(
        { ...stored, signer: { kind: "plugin", fingerprint: "0".repeat(64) } },
        {
          domain: DOMAINS.pluginVerification,
          signerKind: "plugin",
          fingerprint: pluginFingerprint,
        },
      ),
    (error: unknown) => assertEvidenceError(error),
  );
  assert.throws(
    () =>
      modules.evidence.validateSignedEnvelope(
        { ...stored, signature: "" },
        { domain: DOMAINS.pluginVerification },
      ),
    (error: unknown) => assertEvidenceError(error),
  );

  const built = await makeApprovalProof(modules.evidence, provider);
  const approvalPayload = approvalPayloadFor(built.proof, built.proofDigest);
  const approvalEnvelope = await provider.signDeveloper(
    DOMAINS.developerApproval,
    approvalPayload,
    built.proof,
  );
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
      DOMAINS.developerApproval,
      { ...approvalPayload, approver: { id: "intruder", keyFingerprint: developerFingerprint } },
      approvalEnvelope.signature,
      developerFingerprint,
    ),
    false,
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
      approvalPayload,
      approvalEnvelope.signature,
      pluginFingerprint,
    ),
    false,
  );

  await provider.rotateDeveloperKey();
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      approvalPayload,
      approvalEnvelope.signature,
      developerFingerprint,
    ),
    true,
  );
  await provider.revokeKey(developerFingerprint);
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      approvalPayload,
      approvalEnvelope.signature,
      developerFingerprint,
    ),
    false,
  );
});

test("self-approval, tool-origin, orchestrated-session, non-allowlisted, mismatched, expired, and replayed proofs never sign evidence", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  let adapterMetadata: Record<string, unknown> | null = null;
  let orchestrationIds: string[] = [];
  const store = new modules.nonceStore.FileNonceStore({
    filePath: join(dir, "home/.local/share/opencode/loomcode/nonces/loomcode-test.json"),
    now: () => new Date(NOW),
  });
  const setup = await initializeTestProvider(modules, dir, {
    adapterSessionMetadata: (sessionID: string) => {
      if (sessionID !== "ses_dev") {
        return null;
      }
      return (
        adapterMetadata ?? {
          sessionID: "ses_dev",
          agent: "build",
          origin: "interactive-tui",
          metadataInteractive: true,
        }
      );
    },
    orchestrationSessionIds: () => orchestrationIds,
    nonceStore: store,
  });
  const { provider } = setup;
  const { DOMAINS } = modules.evidence;

  const valid = await makeApprovalProof(modules.evidence, provider, { nonce: "1".repeat(32) });
  const validContext = contextFor(modules, provider, valid.proof);
  const validated = modules.evidence.validateDeveloperAuthorizationProof(valid.proof, validContext);
  assert.equal(validated.proofDigest, valid.proofDigest);
  const validPayload = approvalPayloadFor(valid.proof, valid.proofDigest);
  const validEnvelope = await provider.signDeveloper(
    DOMAINS.developerApproval,
    validPayload,
    valid.proof,
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      validPayload,
      validEnvelope.signature,
      provider.authoritativeDeveloperIdentity().keyFingerprint,
    ),
    true,
  );
  await assert.rejects(
    () => provider.signDeveloper(DOMAINS.developerApproval, validPayload, valid.proof),
    (error: unknown) => assertEvidenceError(error, /replay|used|nonce/i),
  );
  await assert.rejects(
    () => modules.nonceStore.validateAndConsumeDeveloperProof(valid.proof, validContext, store),
    (error: unknown) => assertEvidenceError(error, /replay|used|nonce/i),
  );

  const rejectProof = async (
    options: Parameters<typeof makeApprovalProof>[2],
    contextOverrides: Partial<ProofValidationContext> = {},
    message?: RegExp,
  ): Promise<void> => {
    const built = await makeApprovalProof(modules.evidence, provider, options);
    if (options?.session) {
      adapterMetadata = options.session;
    }
    const context = contextFor(modules, provider, built.proof, contextOverrides);
    assert.throws(
      () => modules.evidence.validateDeveloperAuthorizationProof(built.proof, context),
      (error: unknown) => assertEvidenceError(error, message),
    );
    if (
      contextOverrides.expectedTarget === undefined &&
      contextOverrides.now === undefined &&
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
    adapterMetadata = null;
  };

  await rejectProof({ origin: "tool" }, {}, /origin|interactive/i);
  await rejectProof({ extra: { toolCallId: "call-1" } }, {}, /toolCallId/i);
  await rejectProof(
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
  await rejectProof(
    {
      session: {
        sessionID: "ses_dev",
        agent: "unknown",
        origin: "interactive-tui",
        metadataInteractive: true,
      },
    },
    {},
    /allowlist|agent/i,
  );
  await rejectProof({ confirmation: { targetDigest: "0".repeat(64) } }, {}, /targetDigest/i);
  await rejectProof(
    { confirmation: { confirmedAt: "2026-12-19T09:58:00.000Z" } },
    {},
    /confirmedAt/i,
  );
  await rejectProof(
    { confirmation: { confirmedAt: "2026-12-19T10:04:01.000Z" } },
    {},
    /confirmedAt/i,
  );
  await rejectProof({ expiresAt: "2026-12-19T10:05:00.001Z" }, {}, /five|duration|expires/i);
  await rejectProof({}, { now: "2026-12-19T10:05:00.000Z" }, /expired/i);
  await rejectProof({}, { expectedTarget: { ...approvalTarget(), revision: 6 } }, /target/i);
  await rejectProof(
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

  const metadataProof = await makeApprovalProof(modules.evidence, provider, {
    nonce: "2".repeat(32),
  });
  adapterMetadata = {
    sessionID: "ses_dev",
    agent: "plan",
    origin: "interactive-tui",
    metadataInteractive: true,
  };
  assert.throws(
    () =>
      modules.evidence.validateDeveloperAuthorizationProof(
        metadataProof.proof,
        contextFor(modules, provider, metadataProof.proof, {
          adapterSessionMetadata: adapterMetadata,
        }),
      ),
    (error: unknown) => assertEvidenceError(error, /session/i),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(metadataProof.proof, metadataProof.proofDigest),
        metadataProof.proof,
      ),
    (error: unknown) => assertEvidenceError(error, /session/i),
  );
  adapterMetadata = null;

  orchestrationIds = ["ses_dev"];
  const orchestrated = await makeApprovalProof(modules.evidence, provider, {
    nonce: "3".repeat(32),
  });
  assert.throws(
    () =>
      modules.evidence.validateDeveloperAuthorizationProof(
        orchestrated.proof,
        contextFor(modules, provider, orchestrated.proof, {
          orchestrationSessionIds: orchestrationIds,
        }),
      ),
    (error: unknown) => assertEvidenceError(error, /orchestrat/i),
  );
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

  // Wrong plugin key signature and wrong decision domain.
  const otherDir = await makeTempDir(t);
  const other = await initializeTestProvider(modules, otherDir);
  const wrongKeyProof = await makeApprovalProof(modules.evidence, other.provider, {
    nonce: "4".repeat(32),
    developerIdentity: provider.authoritativeDeveloperIdentity(),
  });
  assert.throws(
    () =>
      modules.evidence.validateDeveloperAuthorizationProof(
        wrongKeyProof.proof,
        contextFor(modules, provider, wrongKeyProof.proof),
      ),
    (error: unknown) => assertEvidenceError(error, /signature|verif/i),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        approvalPayloadFor(wrongKeyProof.proof, wrongKeyProof.proofDigest),
        wrongKeyProof.proof,
      ),
    (error: unknown) => assertEvidenceError(error, /signature|verif/i),
  );

  const wrongDomain = await makeApprovalProof(modules.evidence, provider, {
    nonce: "5".repeat(32),
    signDomain: DOMAINS.developerAcceptance,
  });
  assert.throws(
    () =>
      modules.evidence.validateDeveloperAuthorizationProof(
        wrongDomain.proof,
        contextFor(modules, provider, wrongDomain.proof),
      ),
    (error: unknown) => assertEvidenceError(error, /signature|verif/i),
  );
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerAcceptance,
        approvalPayloadFor(wrongDomain.proof, wrongDomain.proofDigest),
        wrongDomain.proof,
      ),
    (error: unknown) => assertEvidenceError(error),
  );

  // Repository display label is ignored; authoritative identity must be bound.
  const configModule = await loadConfigModule();
  const parsed = configModule.parseProjectConfig({
    ...validRawConfig(),
    developerLabel: "display-only",
  });
  assert.equal(parsed.developerLabel, "display-only");
  assert.equal(provider.authoritativeDeveloperIdentity().id, "codingpotato");
  const displayLabelPayload = approvalPayloadFor(valid.proof, valid.proofDigest, {
    approver: { id: "display-only", keyFingerprint: valid.proof.developerIdentity.keyFingerprint },
  });
  await assert.rejects(
    () => provider.signDeveloper(DOMAINS.developerApproval, displayLabelPayload, valid.proof),
    (error: unknown) => assertEvidenceError(error),
  );
  for (const overrides of [
    { proofId: "other" },
    { nonce: "6".repeat(32) },
    { proofDigest: "0".repeat(64) },
    { artifact: ".loom/architecture/architecture.md" },
  ]) {
    await assert.rejects(
      () =>
        provider.signDeveloper(
          DOMAINS.developerApproval,
          approvalPayloadFor(valid.proof, valid.proofDigest, overrides),
          valid.proof,
        ),
      (error: unknown) => assertEvidenceError(error),
    );
  }
  await assert.rejects(
    () =>
      provider.signDeveloper(
        DOMAINS.developerApproval,
        validPayload,
        undefined as unknown as DeveloperAuthorizationProof,
      ),
    (error: unknown) => assertAnyFailure(error),
  );
});

test("key lifecycle persists across fresh providers, preserves historical evidence, and fails closed on missing or invalid keys", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir);
  const { DOMAINS } = modules.evidence;
  const pluginFingerprint = setup.provider.pluginKeyFingerprint();
  const payload = { prNumber: 4, round: 1, verdict: "approved", subjectTreeSha: "3".repeat(40) };
  const envelope = await setup.provider.signPlugin(DOMAINS.pluginReview, payload);
  const evidenceDir = join(dir, "repo/.loom/evidence/reviews");
  await mkdir(evidenceDir, { recursive: true });
  const evidencePath = join(evidenceDir, "pr-4-r1.json");
  await writeFile(evidencePath, modules.evidence.canonicalJson(envelope), "utf8");
  const cachePath = join(dir, "cache/state.json");
  await mkdir(join(dir, "cache"), { recursive: true });
  await writeFile(cachePath, "{}", "utf8");
  await rm(cachePath, { force: true });

  const fresh = await modules.protectedKeys.ProtectedKeyProvider.open({
    trustConfigPath: setup.trustConfigPath,
    credentialStore: setup.store,
    now: () => new Date(NOW),
  });
  const stored = JSON.parse(await readFile(evidencePath, "utf8")) as typeof envelope;
  assert.equal(
    fresh.verifyPlugin(
      DOMAINS.pluginReview,
      stored.payload,
      stored.signature,
      stored.signer.fingerprint,
    ),
    true,
  );

  const rotated = await fresh.rotatePluginKey();
  const newPluginFingerprint = fresh.pluginKeyFingerprint();
  assert.notEqual(newPluginFingerprint, pluginFingerprint);
  assert.equal(rotated.keys[pluginFingerprint]?.retiredAt, NOW);
  assert.equal(rotated.keys[newPluginFingerprint]?.rotatedFrom, pluginFingerprint);
  assert.equal(
    fresh.verifyPlugin(
      DOMAINS.pluginReview,
      stored.payload,
      stored.signature,
      stored.signer.fingerprint,
    ),
    true,
  );
  const newEnvelope = await fresh.signPlugin(DOMAINS.pluginReview, payload);
  assert.equal(newEnvelope.signer.fingerprint, newPluginFingerprint);
  await fresh.revokeKey(pluginFingerprint);
  assert.equal(
    fresh.verifyPlugin(
      DOMAINS.pluginReview,
      stored.payload,
      stored.signature,
      stored.signer.fingerprint,
    ),
    false,
  );

  await fresh.revokeKey(newPluginFingerprint);
  await assert.rejects(
    () => fresh.signPlugin(DOMAINS.pluginReview, payload),
    (error: unknown) => assertKeyError(error, /REVOKED/i),
  );
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: setup.trustConfigPath,
        credentialStore: setup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertKeyError(error, /REVOKED/i),
  );

  const missingDir = await makeTempDir(t);
  const missingSetup = await initializeTestProvider(modules, missingDir);
  await missingSetup.store.deleteKey(
    missingSetup.provider.trustConfig().keyStorage.plugin.reference,
  );
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: missingSetup.trustConfigPath,
        credentialStore: missingSetup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertKeyError(error, /MISSING/i),
  );
  await assert.rejects(
    () =>
      modules.protectedKeys.ProtectedKeyProvider.open({
        trustConfigPath: join(missingDir, "missing-trust.json"),
        credentialStore: missingSetup.store,
        now: () => new Date(NOW),
      }),
    (error: unknown) => assertKeyError(error, /MISSING|NOT_FOUND/i),
  );

  const trustText = await readFile(setup.trustConfigPath, "utf8");
  const evidenceText = await readFile(evidencePath, "utf8");
  const pluginPrivate = await setup.store.loadPrivateKey(
    setup.provider.trustConfig().keyStorage.plugin.reference,
  );
  assert.ok(pluginPrivate);
  assert.doesNotMatch(trustText, /PRIVATE KEY/);
  assert.doesNotMatch(evidenceText, /PRIVATE KEY/);
  assert.equal(trustText.includes(pluginPrivate), false);
  assert.equal(evidenceText.includes(pluginPrivate), false);
  assert.equal(ISSUED_AT < EXPIRES_AT, true);
});

test("repository config trust overrides are rejected independently of local trust config", async () => {
  const configModule = await loadConfigModule();
  for (const field of ["trust", "keys", "publicKeys", "fingerprints", "keyPaths", "worktreeRoot"]) {
    assert.throws(
      () => configModule.parseProjectConfig({ ...validRawConfig(), [field]: { value: true } }),
      (error: unknown) => {
        const failure = error as { code?: string; nextAction?: string; message: string };
        assert.equal(failure.code, "CONFIG_INVALID");
        assert.ok(failure.nextAction && failure.nextAction.length > 0);
        assert.match(failure.message, /unknown|forbidden|not allowed/i);
        return true;
      },
    );
  }
});
