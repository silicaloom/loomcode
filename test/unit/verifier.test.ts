import assert from "node:assert/strict";
import { test } from "node:test";

import { assertTask006Error, loadTask006Modules, type VerifierLike } from "../helpers/task006.ts";

const COMMIT = "1".repeat(40);
const BASE = "2".repeat(40);
const SUBJECT_TREE = "3".repeat(40);
const CANDIDATE_TREE = "4".repeat(40);

function testConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    checks: [
      {
        name: "format",
        argv: ["echo", "format"],
        requiredFor: [
          "approval",
          "planning",
          "analysis",
          "task",
          "release-prep",
          "release",
          "sync",
        ],
        timeoutMs: 1000,
      },
      {
        name: "lint",
        argv: ["echo", "lint"],
        requiredFor: ["task", "release-prep", "release", "sync"],
        timeoutMs: 2000,
      },
      {
        name: "unit",
        argv: ["echo", "unit"],
        requiredFor: ["task", "release", "sync"],
        timeoutMs: 3000,
      },
      {
        name: "e2e",
        argv: ["echo", "e2e"],
        requiredFor: ["task", "release", "sync"],
        timeoutMs: 4000,
      },
      {
        name: "changelog",
        argv: ["echo", "changelog"],
        requiredFor: ["release-prep", "release"],
        timeoutMs: 5000,
      },
    ],
    ...overrides,
  };
}

function makeHarness(
  Verifier: new (options: Record<string, unknown>) => VerifierLike,
  options: {
    config?: Record<string, unknown>;
    subjectTree?: string;
    candidateTree?: string;
    failingChecks?: string[];
    throwOn?: string;
  } = {},
) {
  const calls: Array<Record<string, unknown>> = [];
  const git = {
    subjectTreeSha: async () => options.subjectTree ?? SUBJECT_TREE,
    candidateTreeSha: async () => options.candidateTree ?? CANDIDATE_TREE,
  };
  const producer = {
    runCheck: async (input: Record<string, unknown>) => {
      calls.push(input);
      if (options.throwOn === input.checkName) {
        throw new Error(`producer failed for ${String(input.checkName)}`);
      }
      const failed = (options.failingChecks ?? []).includes(String(input.checkName));
      return {
        envelope: {
          domain: "loomcode/plugin-verification/v1",
          payload: { checkName: input.checkName },
        },
        payload: {
          checkName: input.checkName,
          passed: !failed,
          exitCode: failed ? 3 : 0,
          boundTreeSha:
            input.treeKind === "candidate" ? input.candidateTreeSha : input.subjectTreeSha,
          runId: input.runId,
        },
        evidencePath: `.loom/evidence/verification/${String(input.treeKind === "candidate" ? input.candidateTreeSha : input.subjectTreeSha)}-${String(input.runId)}.json`,
        run: { exitCode: failed ? 3 : 0 },
      };
    },
  };
  const verifier = new Verifier({
    config: options.config ?? testConfig(),
    git,
    producer,
  });
  return { verifier, calls };
}

test("Verifier validates options and request inputs before running checks", async () => {
  const { verifier } = await loadTask006Modules();
  const { Verifier } = verifier;
  for (const options of [
    null,
    {},
    { config: {}, git: {}, producer: {} },
    { config: testConfig({ checks: [] }), git: {}, producer: {} },
    { config: testConfig({ checks: "nope" }), git: {}, producer: {} },
    {
      config: testConfig(),
      git: { subjectTreeSha: async () => SUBJECT_TREE },
      producer: {},
    },
    {
      config: testConfig(),
      git: {
        subjectTreeSha: async () => SUBJECT_TREE,
        candidateTreeSha: async () => CANDIDATE_TREE,
      },
      producer: {},
    },
  ]) {
    assert.throws(
      () => new Verifier(options as Record<string, unknown>),
      (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID"),
    );
  }

  const { verifier: validVerifier } = makeHarness(Verifier);
  for (const request of [
    null,
    {},
    { worktreeDir: "", commitSha: COMMIT, baseCommitSha: BASE },
    { worktreeDir: "/tmp/wt", commitSha: "short", baseCommitSha: BASE },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: "short" },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, treeKind: "other" },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, treeKind: "candidate" },
    {
      worktreeDir: "/tmp/wt",
      commitSha: COMMIT,
      baseCommitSha: BASE,
      treeKind: "candidate",
      version: "bad",
    },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, checks: "unit" },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, checks: [] },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, checks: ["unit", "unit"] },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, checks: ["unknown"] },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, prTypes: "task" },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, prTypes: [] },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, prTypes: ["unknown"] },
    {
      worktreeDir: "/tmp/wt",
      commitSha: COMMIT,
      baseCommitSha: BASE,
      checks: ["unit"],
      prTypes: ["task"],
    },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, runId: "bad run" },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, runId: "a".repeat(81) },
  ]) {
    await assert.rejects(
      () => validVerifier.verify(request as Record<string, unknown>),
      (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID"),
    );
  }

  const { verifier: emptySelection } = makeHarness(Verifier, {
    config: testConfig({
      checks: [
        {
          name: "format",
          argv: ["echo", "format"],
          requiredFor: ["release"],
          timeoutMs: 1000,
        },
      ],
    }),
  });
  await assert.rejects(
    () =>
      emptySelection.verify({
        worktreeDir: "/tmp/wt",
        commitSha: COMMIT,
        baseCommitSha: BASE,
        prTypes: ["approval"],
      }),
    (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID", /no configured checks/i),
  );

  const { verifier: invalidTree } = makeHarness(Verifier, { subjectTree: "short" });
  await assert.rejects(
    () =>
      invalidTree.verify({
        worktreeDir: "/tmp/wt",
        commitSha: COMMIT,
        baseCommitSha: BASE,
        checks: ["format"],
        runId: "run",
      }),
    (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID", /tree/i),
  );
});

test("Verifier runs explicit checks in order with unique run IDs and forwards request bindings", async () => {
  const { verifier } = await loadTask006Modules();
  const { verifier: instance, calls } = makeHarness(verifier.Verifier);
  const controller = new AbortController();
  const result = await instance.verify({
    worktreeDir: "/tmp/worktree",
    commitSha: COMMIT,
    baseCommitSha: BASE,
    checks: ["unit", "format"],
    runId: "run-1",
    signal: controller.signal,
  });
  assert.deepEqual(
    calls.map((call) => call.checkName),
    ["unit", "format"],
  );
  for (const call of calls) {
    assert.equal(call.cwd, "/tmp/worktree");
    assert.equal(call.commitSha, COMMIT);
    assert.equal(call.baseCommitSha, BASE);
    assert.equal(call.treeKind, "subject");
    assert.equal(call.subjectTreeSha, SUBJECT_TREE);
    assert.equal("candidateTreeSha" in call, false);
    assert.equal(call.signal, controller.signal);
  }
  assert.equal(calls[0].runId, "run-1-unit");
  assert.equal(calls[1].runId, "run-1-format");
  assert.deepEqual(calls[0].argv, ["echo", "unit"]);
  assert.equal(calls[0].timeoutMs, 3000);
  assert.equal(result.passed, true);
  assert.deepEqual(result.failedChecks, []);
  assert.equal(result.commitSha, COMMIT);
  assert.equal(result.baseCommitSha, BASE);
  assert.equal(result.treeKind, "subject");
  assert.equal(result.subjectTreeSha, SUBJECT_TREE);
  assert.equal("candidateTreeSha" in result, false);
  assert.equal((result.results as unknown[]).length, 2);
  assert.deepEqual(result.evidencePaths, [
    `.loom/evidence/verification/${SUBJECT_TREE}-run-1-unit.json`,
    `.loom/evidence/verification/${SUBJECT_TREE}-run-1-format.json`,
  ]);
});

test("Verifier selects required checks by PR type union, defaults to all checks, and supports candidate trees", async () => {
  const { verifier } = await loadTask006Modules();
  const { verifier: byTypes, calls: typeCalls } = makeHarness(verifier.Verifier);
  const releasePrep = await byTypes.verify({
    worktreeDir: "/tmp/worktree",
    commitSha: COMMIT,
    baseCommitSha: BASE,
    prTypes: ["release-prep", "analysis"],
    runId: "run-types",
  });
  assert.deepEqual(
    typeCalls.map((call) => call.checkName),
    ["format", "lint", "changelog"],
  );
  assert.equal(releasePrep.passed, true);

  const { verifier: all, calls: allCalls } = makeHarness(verifier.Verifier);
  await all.verify({
    worktreeDir: "/tmp/worktree",
    commitSha: COMMIT,
    baseCommitSha: BASE,
    runId: "run-all",
  });
  assert.deepEqual(
    allCalls.map((call) => call.checkName),
    ["format", "lint", "unit", "e2e", "changelog"],
  );

  const { verifier: candidate, calls: candidateCalls } = makeHarness(verifier.Verifier);
  const candidateResult = await candidate.verify({
    worktreeDir: "/tmp/worktree",
    commitSha: COMMIT,
    baseCommitSha: BASE,
    treeKind: "candidate",
    version: "v0.1.0",
    checks: ["format"],
    runId: "run-candidate",
  });
  assert.equal(candidateCalls.length, 1);
  assert.equal(candidateCalls[0].treeKind, "candidate");
  assert.equal(candidateCalls[0].subjectTreeSha, SUBJECT_TREE);
  assert.equal(candidateCalls[0].candidateTreeSha, CANDIDATE_TREE);
  assert.equal(candidateResult.treeKind, "candidate");
  assert.equal(candidateResult.subjectTreeSha, SUBJECT_TREE);
  assert.equal(candidateResult.candidateTreeSha, CANDIDATE_TREE);
  assert.equal(
    candidateResult.evidencePaths[0],
    `.loom/evidence/verification/${CANDIDATE_TREE}-run-candidate-format.json`,
  );
});

test("Verifier aggregates failures, generates run IDs, and propagates producer errors", async () => {
  const { verifier } = await loadTask006Modules();
  const { verifier: failing, calls } = makeHarness(verifier.Verifier, {
    failingChecks: ["unit", "e2e"],
  });
  const result = await failing.verify({
    worktreeDir: "/tmp/worktree",
    commitSha: COMMIT,
    baseCommitSha: BASE,
    checks: ["unit", "format", "e2e"],
    runId: "run-fail",
  });
  assert.equal(calls.length, 3);
  assert.equal(result.passed, false);
  assert.deepEqual(result.failedChecks, ["unit", "e2e"]);
  const results = result.results;
  assert.equal(results[0].passed, false);
  assert.equal(results[0].exitCode, 3);
  assert.equal(results[1].passed, true);
  assert.equal(results[1].exitCode, 0);

  const { verifier: generated } = makeHarness(verifier.Verifier);
  const generatedResult = await generated.verify({
    worktreeDir: "/tmp/worktree",
    commitSha: COMMIT,
    baseCommitSha: BASE,
    checks: ["format"],
  });
  assert.match(String(generatedResult.results[0].payload.runId), /^run-/);
  assert.equal(generatedResult.evidencePaths.length, 1);

  const { verifier: throwing } = makeHarness(verifier.Verifier, { throwOn: "unit" });
  await assert.rejects(
    () =>
      throwing.verify({
        worktreeDir: "/tmp/worktree",
        commitSha: COMMIT,
        baseCommitSha: BASE,
        checks: ["unit"],
        runId: "run-throw",
      }),
    /producer failed for unit/,
  );
});

test("Verifier validates config fields, clock, request option types, tree failures, and producer results", async () => {
  const { verifier } = await loadTask006Modules();
  const { Verifier } = verifier;
  const baseCheck = {
    name: "format",
    argv: ["echo", "format"],
    requiredFor: ["task"],
    timeoutMs: 1000,
  };
  const validGit = {
    subjectTreeSha: async () => SUBJECT_TREE,
    candidateTreeSha: async () => CANDIDATE_TREE,
  };
  const validProducer = {
    runCheck: async (input: Record<string, unknown>) => ({
      envelope: {},
      payload: { passed: true, exitCode: 0, runId: input.runId },
      evidencePath: ".loom/evidence/verification/run.json",
      run: {},
    }),
  };
  const invalidConfigs: unknown[] = [
    testConfig({ checks: [null] }),
    testConfig({ checks: [{ ...baseCheck, name: "Bad Name" }] }),
    testConfig({ checks: [{ ...baseCheck, argv: [] }] }),
    testConfig({ checks: [{ ...baseCheck, argv: [""] }] }),
    testConfig({ checks: [{ ...baseCheck, requiredFor: ["unknown"] }] }),
    testConfig({ checks: [{ ...baseCheck, requiredFor: "task" }] }),
    testConfig({ checks: [{ ...baseCheck, timeoutMs: 0 }] }),
    testConfig({ checks: [{ ...baseCheck, maxOutputBytes: 0 }] }),
    testConfig({ checks: [{ ...baseCheck, maxOutputBytes: "10" }] }),
    testConfig({ checks: [{ ...baseCheck, redFailure: "tap" }] }),
    testConfig({ checks: [baseCheck, { ...baseCheck }] }),
  ];
  for (const config of invalidConfigs) {
    assert.throws(
      () => new Verifier({ config, git: validGit, producer: validProducer }),
      (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID"),
    );
  }
  assert.throws(
    () =>
      new Verifier({
        config: testConfig(),
        git: validGit,
        producer: validProducer,
        clock: {},
      }),
    (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID"),
  );
  const configWithOptionalFields = testConfig({
    checks: [
      {
        ...baseCheck,
        maxOutputBytes: 4096,
        redFailure: { kind: "tap" },
      },
    ],
  });
  const optional = new Verifier({
    config: configWithOptionalFields,
    git: validGit,
    producer: validProducer,
    clock: { now: () => new Date("2026-12-19T10:00:00.000Z") },
  });
  const optionalResult = await optional.verify({
    worktreeDir: "/tmp/worktree",
    commitSha: COMMIT,
    baseCommitSha: BASE,
    version: "v0.1.0",
    checks: ["format"],
  });
  assert.equal(optionalResult.results[0].exitCode, 0);
  assert.match(String(optionalResult.results[0].payload.runId), /^run-/);

  for (const request of [
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, version: 42 },
    { worktreeDir: "/tmp/wt", commitSha: COMMIT, baseCommitSha: BASE, signal: "nope" },
  ]) {
    await assert.rejects(
      () => optional.verify(request as Record<string, unknown>),
      (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID"),
    );
  }

  const failingGit = new Verifier({
    config: testConfig(),
    git: {
      subjectTreeSha: async () => {
        throw "tree failure";
      },
      candidateTreeSha: async () => CANDIDATE_TREE,
    },
    producer: validProducer,
  });
  await assert.rejects(
    () =>
      failingGit.verify({
        worktreeDir: "/tmp/wt",
        commitSha: COMMIT,
        baseCommitSha: BASE,
        checks: ["format"],
      }),
    (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID", /tree failure/),
  );

  const failingCandidateGit = new Verifier({
    config: testConfig(),
    git: {
      subjectTreeSha: async () => SUBJECT_TREE,
      candidateTreeSha: async () => {
        throw new Error("candidate failure");
      },
    },
    producer: validProducer,
  });
  await assert.rejects(
    () =>
      failingCandidateGit.verify({
        worktreeDir: "/tmp/wt",
        commitSha: COMMIT,
        baseCommitSha: BASE,
        treeKind: "candidate",
        version: "v0.1.0",
        checks: ["format"],
      }),
    (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID", /candidate failure/),
  );

  const invalidCandidateGit = new Verifier({
    config: testConfig(),
    git: {
      subjectTreeSha: async () => SUBJECT_TREE,
      candidateTreeSha: async () => "short",
    },
    producer: validProducer,
  });
  await assert.rejects(
    () =>
      invalidCandidateGit.verify({
        worktreeDir: "/tmp/wt",
        commitSha: COMMIT,
        baseCommitSha: BASE,
        treeKind: "candidate",
        version: "v0.1.0",
        checks: ["format"],
      }),
    (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID", /candidate tree/i),
  );

  const invalidProducer = new Verifier({
    config: testConfig(),
    git: validGit,
    producer: {
      runCheck: async () => ({ payload: null, evidencePath: 42 }),
    },
  });
  await assert.rejects(
    () =>
      invalidProducer.verify({
        worktreeDir: "/tmp/wt",
        commitSha: COMMIT,
        baseCommitSha: BASE,
        checks: ["format"],
      }),
    (error: unknown) => assertTask006Error(error, "VERIFICATION_INVALID", /producer/i),
  );
});
