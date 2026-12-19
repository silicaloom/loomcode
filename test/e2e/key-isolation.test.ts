import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";

import {
  NOW,
  approvalPayloadFor,
  defaultInteractiveCallbacks,
  initializeTestProvider,
  loadKeyModules,
  makeApprovalProof,
  makeTempDir,
} from "../helpers/keys.ts";

function assertKeyError(error: unknown, code: RegExp): true {
  const failure = error as { code?: string; message: string; nextAction?: string; path?: string };
  assert.match(failure.code ?? "", /^KEY_/);
  assert.match(failure.code ?? "", code);
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  assert.ok(failure.path && failure.path.length > 0);
  return true;
}

function errorText(error: unknown): string {
  const failure = error as {
    message?: string;
    stack?: string;
    context?: unknown;
    cause?: unknown;
  };
  return [
    failure.message ?? "",
    failure.stack ?? "",
    JSON.stringify(failure.context ?? null),
    String(failure.cause ?? ""),
  ].join("\n");
}

test("key material never appears in trust config, evidence, errors, or logs", async (t) => {
  const modules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir, {
    ...defaultInteractiveCallbacks(),
  });
  const { provider, store, trustConfigPath } = setup;
  const { DOMAINS } = modules.evidence;
  const trust = provider.trustConfig();
  const repoDir = join(dir, "repo");
  const evidenceDir = join(repoDir, ".loom/evidence/reviews");
  await mkdir(evidenceDir, { recursive: true });
  const pluginPrivate = await store.loadPrivateKey(trust.keyStorage.plugin.reference);
  const developerPrivate = await store.loadPrivateKey(trust.keyStorage.developer.reference);
  assert.ok(pluginPrivate && pluginPrivate.includes("PRIVATE KEY"));
  assert.ok(developerPrivate && developerPrivate.includes("PRIVATE KEY"));

  const pluginEnvelope = await provider.signPlugin(DOMAINS.pluginReview, {
    prNumber: 4,
    round: 1,
    verdict: "approved",
  });
  const proof = await makeApprovalProof(modules.evidence, provider);
  const approvalPayload = approvalPayloadFor(proof.proof, proof.proofDigest);
  const approvalEnvelope = await provider.signDeveloper(
    DOMAINS.developerApproval,
    approvalPayload,
    proof.proof,
  );
  const reviewPath = join(evidenceDir, "pr-4-r1.json");
  const approvalPath = join(dir, "repo/.loom/evidence/approvals/requirements-r6.json");
  await mkdir(dirname(approvalPath), { recursive: true });
  await writeFile(reviewPath, modules.evidence.canonicalJson(pluginEnvelope), "utf8");
  await writeFile(approvalPath, modules.evidence.canonicalJson(approvalEnvelope), "utf8");

  const trustText = await readFile(trustConfigPath, "utf8");
  const reviewText = await readFile(reviewPath, "utf8");
  const approvalText = await readFile(approvalPath, "utf8");
  for (const text of [trustText, reviewText, approvalText]) {
    assert.doesNotMatch(text, /PRIVATE KEY/);
    assert.equal(text.includes(pluginPrivate), false);
    assert.equal(text.includes(developerPrivate), false);
    assert.equal(text.includes("privateKey"), false);
  }
  assert.equal(relative(repoDir, trustConfigPath).startsWith(".."), true);
  assert.deepEqual((await readdir(dirname(trustConfigPath))).sort(), ["trust.json"]);
  assert.equal(trust.keyStorage.plugin.provider, "in-process-broker");
  assert.equal(trust.keyStorage.developer.provider, "in-process-broker");
  assert.match(trust.keys[trust.activeKeys.plugin]?.publicKeyPem ?? "", /BEGIN PUBLIC KEY/);
  assert.doesNotMatch(trust.keys[trust.activeKeys.plugin]?.publicKeyPem ?? "", /PRIVATE KEY/);
  assert.equal(
    provider.verifyPlugin(
      DOMAINS.pluginReview,
      pluginEnvelope.payload,
      pluginEnvelope.signature,
      pluginEnvelope.signer.fingerprint,
    ),
    true,
  );
  assert.equal(
    provider.verifyDeveloper(
      DOMAINS.developerApproval,
      approvalEnvelope.payload,
      approvalEnvelope.signature,
      approvalEnvelope.signer.fingerprint,
    ),
    true,
  );

  const errors: unknown[] = [];
  const missingDir = await makeTempDir(t);
  const missing = await initializeTestProvider(modules, missingDir);
  await missing.store.deleteKey(missing.provider.trustConfig().keyStorage.plugin.reference);
  try {
    await modules.protectedKeys.ProtectedKeyProvider.open({
      trustConfigPath: missing.trustConfigPath,
      credentialStore: missing.store,
      now: () => new Date(NOW),
    });
  } catch (error) {
    errors.push(error);
  }
  await missing.store.generateKeyPair(missing.provider.trustConfig().keyStorage.plugin.reference);
  try {
    await modules.protectedKeys.ProtectedKeyProvider.open({
      trustConfigPath: missing.trustConfigPath,
      credentialStore: missing.store,
      now: () => new Date(NOW),
    });
  } catch (error) {
    errors.push(error);
  }
  await provider.revokeKey(trust.activeKeys.plugin);
  try {
    await provider.signPlugin(DOMAINS.pluginReview, { prNumber: 4 });
  } catch (error) {
    errors.push(error);
  }
  assert.equal(errors.length, 3);
  for (const error of errors) {
    const text = errorText(error);
    assert.equal(text.includes(pluginPrivate), false);
    assert.equal(text.includes(developerPrivate), false);
    assert.doesNotMatch(text, /PRIVATE KEY/);
  }
  assertKeyError(errors[0], /MISSING/i);
  assertKeyError(errors[1], /MISMATCH/i);
  assertKeyError(errors[2], /REVOKED/i);

  // The trust config directory contains no leftover temporary files after atomic writes.
  assert.deepEqual((await readdir(dirname(trustConfigPath))).sort(), ["trust.json"]);
});
