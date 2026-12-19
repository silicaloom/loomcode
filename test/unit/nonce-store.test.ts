import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import {
  EXPIRES_AT,
  NOW,
  NONCE,
  initializeTestProvider,
  loadKeyModules,
  makeApprovalProof,
  makeTempDir,
  proofContextFor,
  type KeyModules,
  type NonceStore,
  type NonceStoreModule,
  type ProofValidationContext,
} from "../helpers/keys.ts";

function assertEvidenceFailure(error: unknown, message?: RegExp): true {
  const failure = error as { code?: string; message: string; nextAction?: string; path?: string };
  assert.equal(failure.code, "EVIDENCE_INVALID");
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  assert.ok(failure.path && failure.path.length > 0);
  if (message) {
    assert.match(failure.message, message);
  }
  return true;
}

async function loadNonceModule(): Promise<NonceStoreModule> {
  const modules = await loadKeyModules();
  return modules.nonceStore;
}

function nonceFile(dir: string): string {
  return join(dir, "home/.local/share/opencode/loomcode/nonces/loomcode-test.json");
}

test("FileNonceStore consumes nonces once and durably across fresh instances", async (t) => {
  const nonceModule = await loadNonceModule();
  const dir = await makeTempDir(t);
  const filePath = nonceFile(dir);
  const store = new nonceModule.FileNonceStore({
    filePath,
    now: () => new Date(NOW),
  });
  assert.equal(await store.has(NONCE), false);
  assert.deepEqual(await store.list(), {});

  const record = { proofId: "proof-1", purpose: "approval", expiresAt: EXPIRES_AT };
  assert.equal(await store.consume(NONCE, record), true);
  assert.equal(await store.consume(NONCE, record), false);
  assert.equal(await store.has(NONCE), true);
  assert.deepEqual(await store.list(), {
    [NONCE]: { ...record, usedAt: NOW },
  });
  const raw = JSON.parse(await readFile(filePath, "utf8")) as {
    version: number;
    nonces: Record<string, Record<string, unknown>>;
  };
  assert.equal(raw.version, 1);
  assert.deepEqual(raw.nonces[NONCE], { ...record, usedAt: NOW });
  assert.equal((await stat(filePath)).mode & 0o777, 0o600);

  const fresh = new nonceModule.FileNonceStore({
    filePath,
    now: () => new Date("2026-12-19T10:05:00.000Z"),
  });
  assert.equal(await fresh.has(NONCE), true);
  assert.equal(await fresh.consume(NONCE, record), false);
  assert.deepEqual(await fresh.list(), {
    [NONCE]: { ...record, usedAt: NOW },
  });
  const secondNonce = "f".repeat(32);
  assert.equal(
    await fresh.consume(secondNonce, {
      proofId: "proof-2",
      purpose: "acceptance",
      expiresAt: EXPIRES_AT,
    }),
    true,
  );
  assert.equal(Object.keys(await fresh.list()).length, 2);
});

test("FileNonceStore concurrent consumption has a single winner and uses the guard hook", async (t) => {
  const nonceModule = await loadNonceModule();
  const dir = await makeTempDir(t);
  let guardCalls = 0;
  const store = new nonceModule.FileNonceStore({
    filePath: nonceFile(dir),
    now: () => new Date(NOW),
    withGuard: async <T>(fn: () => Promise<T>): Promise<T> => {
      guardCalls += 1;
      return fn();
    },
  });
  const record = { proofId: "proof-race", purpose: "approval", expiresAt: EXPIRES_AT };
  const results = await Promise.all(Array.from({ length: 16 }, () => store.consume(NONCE, record)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(guardCalls, 16);
  assert.equal(Object.keys(await store.list()).length, 1);
});

test("FileNonceStore enforces single-use across concurrent instances and processes", async (t) => {
  const nonceModule = await loadNonceModule();
  const dir = await makeTempDir(t);
  const filePath = nonceFile(dir);
  const record = { proofId: "proof-cross", purpose: "approval", expiresAt: EXPIRES_AT };
  const stores = Array.from(
    { length: 8 },
    () =>
      new nonceModule.FileNonceStore({
        filePath,
        now: () => new Date(NOW),
      }),
  );
  const results = await Promise.all(stores.map((store) => store.consume(NONCE, record)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(Object.keys(await stores[0].list()).length, 1);

  const processNonce = "a".repeat(32);
  const moduleUrl = new URL("../../src/adapters/nonce-store.ts", import.meta.url).href;
  const script = `import { FileNonceStore } from ${JSON.stringify(moduleUrl)};
const store = new FileNonceStore({ filePath: ${JSON.stringify(filePath)} });
const result = await store.consume(${JSON.stringify(processNonce)}, ${JSON.stringify(record)});
process.stdout.write(String(result));`;
  const runChild = () => execFileAsync(process.execPath, ["--input-type=module", "-e", script]);
  const [first, second] = await Promise.all([runChild(), runChild()]);
  assert.equal(
    [first.stdout.trim(), second.stdout.trim()].filter((value) => value === "true").length,
    1,
  );
  assert.equal(await stores[0].has(processNonce), true);
});

test("FileNonceStore fails closed on held or stale locks without stealing live locks", async (t) => {
  const nonceModule = await loadNonceModule();
  const dir = await makeTempDir(t);
  const filePath = nonceFile(dir);
  const lockPath = `${filePath}.lock`;
  await mkdir(dirname(lockPath), { recursive: true });
  await writeFile(lockPath, `${process.pid}\n`, "utf8");
  const record = { proofId: "proof-lock", purpose: "approval", expiresAt: EXPIRES_AT };
  const stores = Array.from(
    { length: 4 },
    () =>
      new nonceModule.FileNonceStore({
        filePath,
        now: () => new Date(NOW),
        lockTimeoutMs: 50,
      }),
  );
  const results = await Promise.allSettled(stores.map((store) => store.consume(NONCE, record)));
  assert.equal(
    results.every((result) => result.status === "rejected"),
    true,
  );
  for (const result of results) {
    if (result.status === "rejected") {
      assertEvidenceFailure(result.reason, /lock|timeout/i);
    }
  }
  assert.equal(await stores[0].has(NONCE), false);
  assert.equal(await readFile(lockPath, "utf8"), `${process.pid}\n`);

  await writeFile(lockPath, "999999\n", "utf8");
  await assert.rejects(
    () => stores[0].consume(NONCE, record),
    (error: unknown) => assertEvidenceFailure(error, /lock|timeout/i),
  );
  assert.equal(await readFile(lockPath, "utf8"), "999999\n");

  const moduleUrl = new URL("../../src/adapters/nonce-store.ts", import.meta.url).href;
  const staleScript = `import { FileNonceStore } from ${JSON.stringify(moduleUrl)};
const store = new FileNonceStore({ filePath: ${JSON.stringify(filePath)}, lockTimeoutMs: 50 });
try {
  const result = await store.consume(${JSON.stringify(NONCE)}, ${JSON.stringify(record)});
  process.stdout.write("winner:" + String(result));
} catch (error) {
  process.stdout.write("error:" + String(error.code ?? ""));
}`;
  const runStale = () =>
    execFileAsync(process.execPath, ["--input-type=module", "-e", staleScript]);
  const [first, second] = await Promise.all([runStale(), runStale()]);
  assert.match(first.stdout, /^error:EVIDENCE_INVALID$/);
  assert.match(second.stdout, /^error:EVIDENCE_INVALID$/);
  assert.equal(await readFile(lockPath, "utf8"), "999999\n");

  await rm(lockPath, { force: true });
  assert.equal(await stores[0].consume(NONCE, record), true);
});

test("FileNonceStore fails closed for invalid nonces and corrupt store files", async (t) => {
  const nonceModule = await loadNonceModule();
  const dir = await makeTempDir(t);
  const filePath = nonceFile(dir);
  const store = new nonceModule.FileNonceStore({
    filePath,
    now: () => new Date(NOW),
  });
  const record = { proofId: "proof-1", purpose: "approval", expiresAt: EXPIRES_AT };
  for (const invalidNonce of ["", "short", "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"]) {
    await assert.rejects(
      () => store.consume(invalidNonce, record),
      (error: unknown) => assertEvidenceFailure(error, /nonce/i),
    );
  }
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, "not-json", "utf8");
  await assert.rejects(
    () => store.consume(NONCE, record),
    (error: unknown) => assertEvidenceFailure(error, /nonce|store|json/i),
  );
  await writeFile(filePath, JSON.stringify({ version: 2, nonces: {} }), "utf8");
  await assert.rejects(
    () => store.consume(NONCE, record),
    (error: unknown) => assertEvidenceFailure(error, /version/i),
  );
  await writeFile(filePath, JSON.stringify({ version: 1, nonces: { [NONCE]: "bad" } }), "utf8");
  await assert.rejects(
    () => store.has(NONCE),
    (error: unknown) => assertEvidenceFailure(error, /nonce|record/i),
  );
});

test("validateAndConsumeDeveloperProof rejects replayed and invalid proofs without consuming nonces", async (t) => {
  const modules: KeyModules = await loadKeyModules();
  const dir = await makeTempDir(t);
  const setup = await initializeTestProvider(modules, dir);
  const store: NonceStore = new modules.nonceStore.FileNonceStore({
    filePath: nonceFile(dir),
    now: () => new Date(NOW),
  });
  const built = await makeApprovalProof(modules.evidence, setup.provider);
  const context: ProofValidationContext = proofContextFor(modules.evidence, built.proof, {
    pluginFingerprint: setup.provider.pluginKeyFingerprint(),
    verifyPluginSignature: (domain, payload, signature, fingerprint) =>
      setup.provider.verifyPlugin(domain, payload, signature, fingerprint),
  });
  const validated = await modules.nonceStore.validateAndConsumeDeveloperProof(
    built.proof,
    context,
    store,
  );
  assert.equal(validated.proofDigest, built.proofDigest);
  assert.equal(await store.has(built.proof.nonce), true);
  await assert.rejects(
    () => modules.nonceStore.validateAndConsumeDeveloperProof(built.proof, context, store),
    (error: unknown) => assertEvidenceFailure(error, /replay|used|nonce/i),
  );

  const unusedNonce = "f".repeat(32);
  const invalid = await makeApprovalProof(modules.evidence, setup.provider, {
    nonce: unusedNonce,
    origin: "tool",
  });
  await assert.rejects(
    () =>
      modules.nonceStore.validateAndConsumeDeveloperProof(
        invalid.proof,
        proofContextFor(modules.evidence, invalid.proof, {
          pluginFingerprint: setup.provider.pluginKeyFingerprint(),
          verifyPluginSignature: (domain, payload, signature, fingerprint) =>
            setup.provider.verifyPlugin(domain, payload, signature, fingerprint),
        }),
        store,
      ),
    (error: unknown) => assertEvidenceFailure(error),
  );
  assert.equal(await store.has(unusedNonce), false);

  const badSignature = await makeApprovalProof(modules.evidence, setup.provider, {
    nonce: "e".repeat(32),
  });
  await assert.rejects(
    () =>
      modules.nonceStore.validateAndConsumeDeveloperProof(
        badSignature.proof,
        proofContextFor(modules.evidence, badSignature.proof, {
          pluginFingerprint: setup.provider.pluginKeyFingerprint(),
          verifyPluginSignature: () => false,
        }),
        store,
      ),
    (error: unknown) => assertEvidenceFailure(error, /signature|verif/i),
  );
  assert.equal(await store.has("e".repeat(32)), false);
});
