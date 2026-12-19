import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { assertSandboxError, hasRealSandbox, loadSandboxModules } from "../helpers/sandbox.ts";
import { loadKeyModules, initializeTestProvider, loadEvidenceModule } from "../helpers/keys.ts";
import {
  createInitialCommit,
  loadWorkspaceModules,
  setUpRepo,
  writeRepoFile,
} from "../helpers/workspace.ts";

test("VerificationEvidenceProducer runs sandboxed checks and persists signed subject/candidate evidence", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const [sandboxModules, workspaceModules, keyModules, evidence] = await Promise.all([
    loadSandboxModules(),
    loadWorkspaceModules(),
    loadKeyModules(),
    loadEvidenceModule(),
  ]);
  const { baseDir, repoDir, adapter } = await setUpRepo(t, workspaceModules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  const releaseSha = await createInitialCommit(adapter, repoDir, {
    "README.md": "baseline\n",
    ".loom/config.json": "{}\n",
  });
  await adapter.branch(repoDir, "release/v0.1.0", { startPoint: "main" });
  const worktrees = new workspaceModules.fsWorkspace.WorkspaceWorktrees(adapter);
  const prepared = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot: join(baseDir, "worktrees"),
    taskId: "task-004",
    slug: "sandbox-verify",
    role: "author",
    releaseBranch: "release/v0.1.0",
  });
  await writeRepoFile(prepared.path, "src/feature.txt", "feature\n");
  await writeRepoFile(prepared.path, ".loom/releases/v0.1.0/release-notes.md", "# v0.1.0\n");
  await adapter.add(prepared.path, ["src/feature.txt", ".loom/releases/v0.1.0/release-notes.md"]);
  const commitSha = await adapter.commit(prepared.path, "feat: add feature");
  const subjectTreeSha = await adapter.subjectTreeSha(prepared.path, commitSha);
  const candidateTreeSha = await adapter.candidateTreeSha(prepared.path, commitSha, "v0.1.0");
  assert.notEqual(subjectTreeSha, candidateTreeSha);

  const keySetup = await initializeTestProvider(keyModules, baseDir);
  const protectedPaths = [
    keySetup.trustConfigPath,
    join(baseDir, "home/.config/opencode/loomcode"),
  ];
  const runner = new sandboxModules.sandboxProcess.SandboxedProcessRunner({
    protectedPaths,
  });
  const workspace = new workspaceModules.fsWorkspace.FsWorkspaceStore({
    root: prepared.path,
  });
  const producer = new sandboxModules.verificationProducer.VerificationEvidenceProducer({
    runner,
    keys: keySetup.provider,
    workspace,
  });

  const subjectResult = await producer.runCheck({
    checkName: "unit",
    argv: [process.execPath, "-e", "console.log('verify-ok')"],
    cwd: prepared.path,
    timeoutMs: 5000,
    commitSha,
    baseCommitSha: releaseSha,
    treeKind: "subject",
    subjectTreeSha,
    runId: "run-subject-1",
  });
  const expectedSubjectPath = `.loom/evidence/verification/${subjectTreeSha}-run-subject-1.json`;
  assert.equal(subjectResult.evidencePath, expectedSubjectPath);
  assert.equal(subjectResult.envelope.domain, evidence.DOMAINS.pluginVerification);
  assert.equal(subjectResult.envelope.signer instanceof Object, true);
  assert.deepEqual(subjectResult.envelope.signer, {
    kind: "plugin",
    fingerprint: keySetup.provider.pluginKeyFingerprint(),
  });
  const subjectPayload = subjectResult.payload;
  assert.equal(subjectPayload.checkName, "unit");
  assert.deepEqual(subjectPayload.command, [process.execPath, "-e", "console.log('verify-ok')"]);
  assert.equal(subjectPayload.exitCode, 0);
  assert.equal(subjectPayload.passed, true);
  assert.equal(subjectPayload.commitSha, commitSha);
  assert.equal(subjectPayload.baseCommitSha, releaseSha);
  assert.equal(subjectPayload.treeKind, "subject");
  assert.equal(subjectPayload.boundTreeSha, subjectTreeSha);
  assert.equal(subjectPayload.subjectTreeSha, subjectTreeSha);
  assert.equal("candidateTreeSha" in subjectPayload, false);
  assert.equal(subjectPayload.runId, "run-subject-1");
  assert.match(String(subjectPayload.startedAt), /^\d{4}-\d{2}-\d{2}T/);
  assert.match(String(subjectPayload.finishedAt), /^\d{4}-\d{2}-\d{2}T/);
  assert.match(String(subjectPayload.outputSummary), /verify-ok/);
  evidence.validateVerificationPayload(subjectPayload);
  evidence.verifySignedEnvelope(
    subjectResult.envelope,
    (domain, payload, signature, fingerprint) =>
      keySetup.provider.verifyPlugin(domain, payload, signature, fingerprint),
    {
      domain: evidence.DOMAINS.pluginVerification,
      signerKind: "plugin",
      fingerprint: keySetup.provider.pluginKeyFingerprint(),
      validatePayload: evidence.validateVerificationPayload,
    },
  );
  const storedSubject = JSON.parse(await workspace.readFile(expectedSubjectPath)) as Record<
    string,
    unknown
  >;
  assert.deepEqual(storedSubject, subjectResult.envelope);
  assert.equal(await workspace.exists(expectedSubjectPath), true);
  assert.equal(await adapter.subjectTreeSha(prepared.path, commitSha), subjectTreeSha);

  const secretToken = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const candidateResult = await producer.runCheck({
    checkName: "e2e",
    argv: [
      process.execPath,
      "-e",
      `console.error("GITHUB_TOKEN=${secretToken}"); process.exit(3);`,
    ],
    cwd: prepared.path,
    timeoutMs: 5000,
    commitSha,
    baseCommitSha: releaseSha,
    treeKind: "candidate",
    subjectTreeSha,
    candidateTreeSha,
    runId: "run-candidate-1",
  });
  const expectedCandidatePath = `.loom/evidence/verification/${candidateTreeSha}-run-candidate-1.json`;
  assert.equal(candidateResult.evidencePath, expectedCandidatePath);
  const candidatePayload = candidateResult.payload;
  assert.equal(candidatePayload.treeKind, "candidate");
  assert.equal(candidatePayload.boundTreeSha, candidateTreeSha);
  assert.equal(candidatePayload.subjectTreeSha, subjectTreeSha);
  assert.equal(candidatePayload.candidateTreeSha, candidateTreeSha);
  assert.equal(candidatePayload.exitCode, 3);
  assert.equal(candidatePayload.passed, false);
  assert.equal(String(candidatePayload.outputSummary).includes(secretToken), false);
  evidence.validateVerificationPayload(candidatePayload);
  evidence.verifySignedEnvelope(
    candidateResult.envelope,
    (domain, payload, signature, fingerprint) =>
      keySetup.provider.verifyPlugin(domain, payload, signature, fingerprint),
    {
      domain: evidence.DOMAINS.pluginVerification,
      signerKind: "plugin",
      fingerprint: keySetup.provider.pluginKeyFingerprint(),
      validatePayload: evidence.validateVerificationPayload,
    },
  );
  const storedCandidate = JSON.parse(await workspace.readFile(expectedCandidatePath)) as Record<
    string,
    unknown
  >;
  assert.deepEqual(storedCandidate, candidateResult.envelope);
  assert.equal(await adapter.subjectTreeSha(prepared.path, commitSha), subjectTreeSha);

  const abortedController = new AbortController();
  abortedController.abort();
  const abortedResult = await producer.runCheck({
    checkName: "lint",
    argv: [process.execPath, "-e", "console.log('must-not-run')"],
    cwd: prepared.path,
    timeoutMs: 5000,
    commitSha,
    baseCommitSha: releaseSha,
    treeKind: "subject",
    subjectTreeSha,
    runId: "run-aborted-1",
    signal: abortedController.signal,
  });
  const expectedAbortedPath = `.loom/evidence/verification/${subjectTreeSha}-run-aborted-1.json`;
  assert.equal(abortedResult.evidencePath, expectedAbortedPath);
  assert.equal(abortedResult.run.aborted, true);
  assert.equal(abortedResult.run.timedOut, false);
  assert.equal(abortedResult.run.exitCode, null);
  assert.equal(abortedResult.payload.passed, false);
  assert.equal(abortedResult.payload.exitCode, 1);
  assert.equal(abortedResult.payload.outputSummary, "[aborted]");
  evidence.validateVerificationPayload(abortedResult.payload);
  evidence.verifySignedEnvelope(
    abortedResult.envelope,
    (domain, payload, signature, fingerprint) =>
      keySetup.provider.verifyPlugin(domain, payload, signature, fingerprint),
    {
      domain: evidence.DOMAINS.pluginVerification,
      signerKind: "plugin",
      fingerprint: keySetup.provider.pluginKeyFingerprint(),
      validatePayload: evidence.validateVerificationPayload,
    },
  );
  const storedAborted = JSON.parse(await workspace.readFile(expectedAbortedPath)) as Record<
    string,
    unknown
  >;
  assert.deepEqual(storedAborted, abortedResult.envelope);
  assert.equal(await adapter.subjectTreeSha(prepared.path, commitSha), subjectTreeSha);

  const evidenceFiles = await workspace.listEvidence();
  assert.ok(evidenceFiles.includes(expectedSubjectPath));
  assert.ok(evidenceFiles.includes(expectedCandidatePath));
  assert.ok(evidenceFiles.includes(expectedAbortedPath));

  await assert.rejects(
    () =>
      producer.runCheck({
        checkName: "unit",
        argv: [process.execPath, "-e", "console.log('must-not-run')"],
        cwd: prepared.path,
        timeoutMs: 5000,
        commitSha,
        baseCommitSha: releaseSha,
        treeKind: "candidate",
        subjectTreeSha,
        runId: "run-invalid-1",
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  assert.equal(
    (await workspace.listEvidence()).some((path) => path.includes("run-invalid-1")),
    false,
  );
});
