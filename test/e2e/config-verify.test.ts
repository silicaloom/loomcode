import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { loadCoreModule, repoRoot } from "../helpers/fixtures.ts";

interface CheckConfig {
  name: string;
  argv: string[];
  requiredFor: string[];
  timeoutMs: number;
  redFailure?: { kind: string; pattern?: string };
}

interface ProjectConfig {
  repository: string;
  baseBranch: string;
  releaseBranchPattern: string;
  taskBranchPattern: string;
  developerLabel: string;
  coverage: { lines: number; branches: number };
  testPaths: { unit: string[]; e2e: string[]; shared: string[] };
  checks: CheckConfig[];
}

interface ConfigModule {
  parseProjectConfig(raw: unknown): ProjectConfig;
}

interface ChangelogModule {
  parseReleaseVersion(version: string): unknown;
}

const expectedMatrix: Record<string, string[]> = {
  format: ["approval", "planning", "analysis", "task", "release-prep", "release", "sync"],
  lint: ["task", "release-prep", "release", "sync"],
  typecheck: ["task", "release", "sync"],
  unit: ["task", "release", "sync"],
  e2e: ["task", "release", "sync"],
  coverage: ["task", "release", "sync"],
  smoke: ["task", "release", "sync"],
  changelog: ["release-prep", "release"],
};

const expectedArgv: Record<string, string[]> = {
  format: ["npx", "prettier", "--check", "."],
  lint: ["npx", "eslint", "."],
  typecheck: ["npx", "tsc", "--noEmit"],
  unit: ["node", "--test", "test/unit"],
  e2e: ["node", "--test", "test/e2e"],
  coverage: [
    "node",
    "--test",
    "--experimental-test-coverage",
    "--test-coverage-lines=90",
    "--test-coverage-branches=90",
    "--test-coverage-include=src/core/**",
    "--test-coverage-include=src/app/**",
    "test/unit",
    "test/e2e",
  ],
  smoke: ["node", "--test", "test/smoke/baseline.test.ts"],
  changelog: ["node", "scripts/changelog.mjs", "--check"],
};

async function loadConfigModule(): Promise<ConfigModule> {
  return loadCoreModule<ConfigModule>("src/core/config.ts");
}

function readConfigRaw(): Record<string, unknown> {
  return JSON.parse(readFileSync(resolve(repoRoot, ".loom/config.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

test("package baseline metadata and scripts are present", () => {
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
    name?: string;
    version?: string;
    type?: string;
    license?: string;
    scripts?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  assert.equal(pkg.name, "loomcode");
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.license, "MIT");
  assert.ok(pkg.scripts, "package.json scripts exist");
  const requiredScripts = [
    "format",
    "lint",
    "typecheck",
    "unit",
    "e2e",
    "coverage",
    "smoke",
    "changelog",
    "verify",
  ];
  for (const script of requiredScripts) {
    assert.ok(pkg.scripts[script], `missing npm script ${script}`);
  }
  for (const check of requiredScripts.filter((name) => name !== "verify")) {
    assert.ok(
      pkg.scripts.verify.includes(`npm run ${check}`),
      `verify script must run ${check}`,
    );
  }
  assert.ok(pkg.peerDependencies?.["@opencode/plugin"], "peer @opencode/plugin declared");
  assert.ok(pkg.peerDependencies?.effect, "peer effect declared");
  assert.ok(pkg.devDependencies?.["@opencode/plugin"], "dev @opencode/plugin declared");
  assert.ok(pkg.devDependencies?.effect, "dev effect declared");
});

test(".loom/config.json parses and declares the required checks and matrix", async () => {
  const mod = await loadConfigModule();
  const config = mod.parseProjectConfig(readConfigRaw());
  assert.equal(config.repository, "silicaloom/loomcode");
  assert.equal(config.baseBranch, "main");
  assert.equal(config.releaseBranchPattern, "release/vX.Y.Z");
  assert.equal(config.taskBranchPattern, "task/<id>-<slug>");
  assert.equal(config.developerLabel, "codingpotato");
  assert.ok(config.coverage.lines >= 90);
  assert.ok(config.coverage.branches >= 90);
  assert.deepEqual(config.testPaths.unit, ["test/unit/"]);
  assert.deepEqual(config.testPaths.e2e, ["test/e2e/"]);
  assert.deepEqual(config.testPaths.shared, ["test/helpers/"]);
  for (const path of [...config.testPaths.unit, ...config.testPaths.e2e, ...config.testPaths.shared]) {
    assert.ok(existsSync(resolve(repoRoot, path)), `configured test path exists: ${path}`);
  }

  const names = config.checks.map((check) => check.name).sort();
  assert.deepEqual(names, Object.keys(expectedMatrix).sort());
  for (const check of config.checks) {
    assert.ok(Array.isArray(check.argv), `${check.name} uses argv array`);
    assert.deepEqual(check.argv, expectedArgv[check.name], `${check.name} argv matches design`);
    assert.deepEqual(
      [...check.requiredFor].sort(),
      [...expectedMatrix[check.name]].sort(),
      `${check.name} matrix matches design`,
    );
    assert.ok(check.timeoutMs >= 1_000 && check.timeoutMs <= 1_800_000);
    if (check.name === "unit" || check.name === "e2e") {
      assert.equal(check.redFailure?.kind, "tap");
    } else {
      assert.equal(check.redFailure, undefined);
    }
  }
});

test("config validation rejects trust, sandbox, env, worktree, and invalid branch pattern overrides", async () => {
  const mod = await loadConfigModule();
  const base = readConfigRaw();
  for (const field of ["trust", "keys", "worktreeRoot", "env", "sandbox"]) {
    assert.throws(
      () => mod.parseProjectConfig({ ...base, [field]: {} }),
      (error: unknown) => (error as { code?: string }).code === "CONFIG_INVALID",
    );
  }
  assert.throws(
    () => mod.parseProjectConfig({ ...base, releaseBranchPattern: "release/v*" }),
    (error: unknown) => (error as { code?: string }).code === "CONFIG_INVALID",
  );
  assert.throws(
    () => mod.parseProjectConfig({ ...base, taskBranchPattern: "task/*" }),
    (error: unknown) => (error as { code?: string }).code === "CONFIG_INVALID",
  );
});

test("branch and version naming conventions are enforced", async () => {
  const config = await loadConfigModule();
  const changelog = await loadCoreModule<ChangelogModule>("src/core/changelog.ts");
  const parsed = config.parseProjectConfig(readConfigRaw());
  assert.equal(parsed.releaseBranchPattern, "release/vX.Y.Z");
  assert.equal(parsed.taskBranchPattern, "task/<id>-<slug>");
  const releaseBranch = parsed.releaseBranchPattern.replace("vX.Y.Z", "v0.1.0");
  assert.equal(releaseBranch, "release/v0.1.0");
  const taskBranch = parsed.taskBranchPattern
    .replace("<id>", "task-001")
    .replace("<slug>", "project-baseline");
  assert.equal(taskBranch, "task/task-001-project-baseline");

  assert.ok(changelog.parseReleaseVersion("v0.1.0"));
  assert.ok(changelog.parseReleaseVersion("v12.34.56"));
  assert.equal(changelog.parseReleaseVersion("1.0.0"), null);
  assert.equal(changelog.parseReleaseVersion("v1.0"), null);
  assert.equal(changelog.parseReleaseVersion("release/v1.0.0"), null);
});

test("changelog check and baseline smoke run successfully from the repository", () => {
  const changelog = spawnSync("node", ["scripts/changelog.mjs", "--check"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(changelog.status, 0, changelog.stderr);
  assert.match(changelog.stdout, /up to date/i);

  const smoke = spawnSync("node", ["--test", "test/smoke/baseline.test.ts"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert.equal(smoke.status, 0, `${smoke.stdout}\n${smoke.stderr}`);
});
