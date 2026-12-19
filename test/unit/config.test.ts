import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cloneConfig,
  loadCoreModule,
  requiredChecks,
  validRawConfig,
} from "../helpers/fixtures.ts";

interface ConfigErrorLike extends Error {
  code: string;
  path?: string;
  nextAction: string;
}

interface ParsedConfig {
  repository: string;
  baseBranch: string;
  releaseBranchPattern: string;
  taskBranchPattern: string;
  developerLabel: string;
  coverage: { lines: number; branches: number };
  testPaths: { unit: string[]; e2e: string[]; shared: string[] };
  checks: Array<{
    name: string;
    argv: string[];
    requiredFor: string[];
    timeoutMs: number;
    redFailure?: { kind: string; pattern?: string };
  }>;
}

interface ConfigModule {
  parseProjectConfig(raw: unknown): ParsedConfig;
  REQUIRED_CHECK_MATRIX: Record<string, string[]>;
  RELEASE_BRANCH_PATTERN: string;
  TASK_BRANCH_PATTERN: string;
  DEFAULT_BASE_BRANCH: string;
}

async function loadConfigModule(): Promise<ConfigModule> {
  return loadCoreModule<ConfigModule>("src/core/config.ts");
}

function expectConfigError(fn: () => unknown, expectedPath: string, messagePart?: string): void {
  assert.throws(fn, (error: unknown) => {
    const configError = error as ConfigErrorLike;
    assert.equal(configError.code, "CONFIG_INVALID");
    assert.equal(configError.path, expectedPath);
    assert.ok(configError.nextAction.length > 0, "nextAction must be actionable");
    if (messagePart) {
      assert.match(configError.message, new RegExp(messagePart, "i"));
    }
    return true;
  });
}

function withCheck(
  name: string,
  mutate: (check: Record<string, unknown>) => void,
): Record<string, unknown> {
  const checks = requiredChecks();
  const check = checks.find((entry) => entry.name === name);
  assert.ok(check, `check ${name} exists in fixture`);
  mutate(check);
  return cloneConfig({ checks });
}

test("parses a complete valid config and preserves declared values", async () => {
  const mod = await loadConfigModule();
  const raw = validRawConfig();
  const parsed = mod.parseProjectConfig(raw);

  assert.equal(parsed.repository, "silicaloom/loomcode");
  assert.equal(parsed.baseBranch, "main");
  assert.equal(parsed.releaseBranchPattern, "release/vX.Y.Z");
  assert.equal(parsed.taskBranchPattern, "task/<id>-<slug>");
  assert.equal(parsed.developerLabel, "codingpotato");
  assert.deepEqual(parsed.coverage, { lines: 90, branches: 90 });
  assert.deepEqual(parsed.testPaths, {
    unit: ["test/unit/"],
    e2e: ["test/e2e/"],
    shared: ["test/helpers/"],
  });
  assert.equal(parsed.checks.length, 8);
  assert.equal(parsed.checks.find((check) => check.name === "unit")?.redFailure?.kind, "tap");
  assert.equal(parsed.checks.find((check) => check.name === "format")?.requiredFor.length, 7);
  assert.equal(mod.DEFAULT_BASE_BRANCH, "main");
  assert.equal(mod.RELEASE_BRANCH_PATTERN, "release/vX.Y.Z");
  assert.equal(mod.TASK_BRANCH_PATTERN, "task/<id>-<slug>");
  assert.deepEqual(mod.REQUIRED_CHECK_MATRIX.changelog, ["release-prep", "release"]);
});

test("applies documented defaults for omitted branch settings", async () => {
  const mod = await loadConfigModule();
  const raw = validRawConfig();
  delete raw.baseBranch;
  delete raw.releaseBranchPattern;
  delete raw.taskBranchPattern;
  const parsed = mod.parseProjectConfig(raw);
  assert.equal(parsed.baseBranch, "main");
  assert.equal(parsed.releaseBranchPattern, "release/vX.Y.Z");
  assert.equal(parsed.taskBranchPattern, "task/<id>-<slug>");
});

test("rejects non-object config roots", async () => {
  const mod = await loadConfigModule();
  for (const raw of [null, [], "config", 42, undefined]) {
    expectConfigError(() => mod.parseProjectConfig(raw), "config");
  }
});

test("rejects unknown and forbidden top-level fields", async () => {
  const mod = await loadConfigModule();
  for (const field of [
    "trust",
    "keys",
    "publicKeys",
    "fingerprints",
    "keyPaths",
    "worktreeRoot",
    "signaturePolicy",
    "env",
    "sandbox",
    "unexpected",
  ]) {
    expectConfigError(
      () => mod.parseProjectConfig(cloneConfig({ [field]: { value: true } })),
      `config.${field}`,
      "unknown|forbidden|not allowed",
    );
  }
});

test("validates repository owner/name format", async () => {
  const mod = await loadConfigModule();
  for (const repository of [undefined, "", "no-slash", "a/b/c", "owner/", "/name", "owner/na me"]) {
    expectConfigError(
      () => mod.parseProjectConfig(cloneConfig({ repository })),
      "config.repository",
    );
  }
  const parsed = mod.parseProjectConfig(cloneConfig({ repository: "owner-1/repo.name_2" }));
  assert.equal(parsed.repository, "owner-1/repo.name_2");
});

test("validates base branch refs", async () => {
  const mod = await loadConfigModule();
  const invalid = [
    "",
    "bad branch",
    "feature..x",
    "a//b",
    "/leading",
    "trailing/",
    "-dash",
    "x.lock",
    "x.",
    "bad~",
    "bad^",
    "bad:?",
    "bad*",
    "[bad",
    "bad\\",
    "x".repeat(256),
  ];
  for (const baseBranch of invalid) {
    expectConfigError(
      () => mod.parseProjectConfig(cloneConfig({ baseBranch })),
      "config.baseBranch",
    );
  }
  assert.equal(
    mod.parseProjectConfig(cloneConfig({ baseBranch: "release/v0.1.0" })).baseBranch,
    "release/v0.1.0",
  );
});

test("validates fixed branch patterns literally", async () => {
  const mod = await loadConfigModule();
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ releaseBranchPattern: "release/*" })),
    "config.releaseBranchPattern",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ releaseBranchPattern: 42 })),
    "config.releaseBranchPattern",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ taskBranchPattern: "task/*" })),
    "config.taskBranchPattern",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ taskBranchPattern: null })),
    "config.taskBranchPattern",
  );
});

test("validates developer display label", async () => {
  const mod = await loadConfigModule();
  for (const developerLabel of [undefined, "", "   ", 7]) {
    expectConfigError(
      () => mod.parseProjectConfig(cloneConfig({ developerLabel })),
      "config.developerLabel",
    );
  }
});

test("validates coverage thresholds and object shape", async () => {
  const mod = await loadConfigModule();
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: undefined })),
    "config.coverage",
  );
  expectConfigError(() => mod.parseProjectConfig(cloneConfig({ coverage: [] })), "config.coverage");
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: { lines: 90, branches: 90, env: {} } })),
    "config.coverage.env",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: { branches: 90 } })),
    "config.coverage.lines",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: { lines: 89, branches: 90 } })),
    "config.coverage.lines",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: { lines: 101, branches: 90 } })),
    "config.coverage.lines",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: { lines: 90, branches: 89 } })),
    "config.coverage.branches",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: { lines: 90, branches: "90" } })),
    "config.coverage.branches",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ coverage: { lines: Number.NaN, branches: 90 } })),
    "config.coverage.lines",
  );
  const parsed = mod.parseProjectConfig(cloneConfig({ coverage: { lines: 95.5, branches: 90 } }));
  assert.deepEqual(parsed.coverage, { lines: 95.5, branches: 90 });
});

test("validates test path policy shape and safe relative entries", async () => {
  const mod = await loadConfigModule();
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ testPaths: undefined })),
    "config.testPaths",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ testPaths: "test" })),
    "config.testPaths",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(
        cloneConfig({
          testPaths: { unit: ["test/unit/"], e2e: ["test/e2e/"], shared: [], extra: [] },
        }),
      ),
    "config.testPaths.extra",
  );
  for (const missing of ["unit", "e2e", "shared"]) {
    const testPaths: Record<string, unknown> = {
      unit: ["test/unit/"],
      e2e: ["test/e2e/"],
      shared: ["test/helpers/"],
    };
    delete testPaths[missing];
    expectConfigError(
      () => mod.parseProjectConfig(cloneConfig({ testPaths })),
      `config.testPaths.${missing}`,
    );
  }
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ testPaths: { unit: [], e2e: ["e"], shared: [] } })),
    "config.testPaths.unit",
    "non-empty",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ testPaths: { unit: ["u"], e2e: [], shared: [] } })),
    "config.testPaths.e2e",
    "non-empty",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ testPaths: { unit: "u", e2e: ["e"], shared: [] } })),
    "config.testPaths.unit",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ testPaths: { unit: ["u"], e2e: "e", shared: [] } })),
    "config.testPaths.e2e",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(cloneConfig({ testPaths: { unit: ["u"], e2e: ["e"], shared: "s" } })),
    "config.testPaths.shared",
  );
  for (const badEntry of ["", 42, "/abs/", "../outside/", "test/../src/", "test\\unit"]) {
    expectConfigError(
      () =>
        mod.parseProjectConfig(
          cloneConfig({
            testPaths: { unit: [badEntry], e2e: ["test/e2e/"], shared: [] },
          }),
        ),
      "config.testPaths.unit[0]",
    );
  }
  const parsed = mod.parseProjectConfig(
    cloneConfig({ testPaths: { unit: ["test/unit/"], e2e: ["test/e2e/"], shared: [] } }),
  );
  assert.deepEqual(parsed.testPaths.shared, []);
});

test("validates checks collection and unknown check fields", async () => {
  const mod = await loadConfigModule();
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ checks: undefined })),
    "config.checks",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ checks: [] })),
    "config.checks",
    "8",
  );
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ checks: ["format"] })),
    "config.checks[0]",
  );
  expectConfigError(
    () => mod.parseProjectConfig(withCheck("format", (check) => (check.env = ["A=1"]))),
    "config.checks[0].env",
  );
});

test("validates check names, argv, requiredFor, and timeout", async () => {
  const mod = await loadConfigModule();
  expectConfigError(
    () => mod.parseProjectConfig(withCheck("format", (check) => delete check.name)),
    "config.checks[0].name",
  );
  for (const name of ["", "Format", "bad_name", "bad!", "bad space"]) {
    expectConfigError(
      () => mod.parseProjectConfig(withCheck("format", (check) => (check.name = name))),
      "config.checks[0].name",
    );
  }
  expectConfigError(
    () => mod.parseProjectConfig(withCheck("lint", (check) => (check.name = "format"))),
    "config.checks[1].name",
    "duplicate",
  );
  for (const argv of [undefined, "npx prettier --check .", []]) {
    expectConfigError(
      () => mod.parseProjectConfig(withCheck("format", (check) => (check.argv = argv))),
      "config.checks[0].argv",
    );
  }
  for (const argv of [
    ["npx", ""],
    ["npx", 42],
  ]) {
    expectConfigError(
      () => mod.parseProjectConfig(withCheck("format", (check) => (check.argv = argv))),
      "config.checks[0].argv[1]",
    );
  }
  for (const requiredFor of [undefined, "task", []]) {
    expectConfigError(
      () =>
        mod.parseProjectConfig(withCheck("format", (check) => (check.requiredFor = requiredFor))),
      "config.checks[0].requiredFor",
    );
  }
  const badRequiredFor: Array<[unknown, string]> = [
    [["task", "task"], "config.checks[0].requiredFor[1]"],
    [["task", "bogus"], "config.checks[0].requiredFor[1]"],
    [[42], "config.checks[0].requiredFor[0]"],
  ];
  for (const [requiredFor, path] of badRequiredFor) {
    expectConfigError(
      () =>
        mod.parseProjectConfig(withCheck("format", (check) => (check.requiredFor = requiredFor))),
      path,
    );
  }
  expectConfigError(
    () => mod.parseProjectConfig(withCheck("format", (check) => (check.requiredFor = ["task"]))),
    "config.checks[0]",
    "matrix",
  );
  for (const timeoutMs of [undefined, "1000", 999, 1_800_001, 1000.5]) {
    expectConfigError(
      () => mod.parseProjectConfig(withCheck("format", (check) => (check.timeoutMs = timeoutMs))),
      "config.checks[0].timeoutMs",
    );
  }
});

test("validates TDD redFailure parsers and rejects them on non-TDD checks", async () => {
  const mod = await loadConfigModule();
  expectConfigError(
    () => mod.parseProjectConfig(withCheck("unit", (check) => delete check.redFailure)),
    "config.checks[3].redFailure",
    "required",
  );
  expectConfigError(
    () => mod.parseProjectConfig(withCheck("e2e", (check) => delete check.redFailure)),
    "config.checks[4].redFailure",
    "required",
  );
  expectConfigError(
    () => mod.parseProjectConfig(withCheck("unit", (check) => (check.redFailure = null))),
    "config.checks[3].redFailure",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(
        withCheck("unit", (check) => (check.redFailure = { kind: "tap", extra: true })),
      ),
    "config.checks[3].redFailure.extra",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(withCheck("unit", (check) => (check.redFailure = { kind: "xml" }))),
    "config.checks[3].redFailure.kind",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(
        withCheck("unit", (check) => (check.redFailure = { kind: "pattern" })),
      ),
    "config.checks[3].redFailure.pattern",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(
        withCheck("unit", (check) => (check.redFailure = { kind: "pattern", pattern: "" })),
      ),
    "config.checks[3].redFailure.pattern",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(
        withCheck(
          "unit",
          (check) => (check.redFailure = { kind: "pattern", pattern: "x".repeat(501) }),
        ),
      ),
    "config.checks[3].redFailure.pattern",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(
        withCheck("unit", (check) => (check.redFailure = { kind: "tap", pattern: "x" })),
      ),
    "config.checks[3].redFailure.pattern",
  );
  expectConfigError(
    () =>
      mod.parseProjectConfig(withCheck("format", (check) => (check.redFailure = { kind: "tap" }))),
    "config.checks[0].redFailure",
    "only",
  );
  const parsed = mod.parseProjectConfig(
    withCheck("unit", (check) => (check.redFailure = { kind: "pattern", pattern: "^not ok" })),
  );
  assert.deepEqual(parsed.checks[3].redFailure, { kind: "pattern", pattern: "^not ok" });
  const jsonParsed = mod.parseProjectConfig(
    withCheck("e2e", (check) => (check.redFailure = { kind: "json" })),
  );
  assert.deepEqual(jsonParsed.checks[4].redFailure, { kind: "json" });
});

test("requires all eight checks and enforces the required matrix while allowing custom checks", async () => {
  const mod = await loadConfigModule();
  const missing = requiredChecks().filter((check) => check.name !== "coverage");
  expectConfigError(
    () => mod.parseProjectConfig(cloneConfig({ checks: missing })),
    "config.checks",
    "coverage",
  );
  const extra = requiredChecks();
  extra.push({
    name: "custom-docs",
    argv: ["node", "scripts/docs.mjs"],
    requiredFor: ["planning"],
    timeoutMs: 30_000,
  });
  const parsed = mod.parseProjectConfig(cloneConfig({ checks: extra }));
  assert.equal(parsed.checks.length, 9);
  assert.equal(parsed.checks[8].name, "custom-docs");
});

test("ConfigError exposes code, path, context, and actionable next action", async () => {
  const mod = await loadConfigModule();
  try {
    mod.parseProjectConfig(cloneConfig({ coverage: { lines: 10, branches: 10 } }));
    assert.fail("expected config validation failure");
  } catch (error) {
    const configError = error as ConfigErrorLike;
    assert.equal(configError.name, "ConfigError");
    assert.equal(configError.code, "CONFIG_INVALID");
    assert.equal(configError.path, "config.coverage.lines");
    assert.match(configError.message, /config\.coverage\.lines/);
    assert.match(configError.nextAction, /config/i);
  }
});
