import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export async function loadCoreModule<T>(relativePath: string): Promise<T> {
  const fullPath = resolve(repoRoot, relativePath);
  assert.ok(existsSync(fullPath), `${relativePath} must exist`);
  return (await import(pathToFileURL(fullPath).href)) as T;
}

export function requiredChecks(): Array<Record<string, unknown>> {
  return [
    {
      name: "format",
      argv: ["npx", "prettier", "--check", "."],
      requiredFor: ["approval", "planning", "analysis", "task", "release-prep", "release", "sync"],
      timeoutMs: 120_000,
    },
    {
      name: "lint",
      argv: ["npx", "eslint", "."],
      requiredFor: ["task", "release-prep", "release", "sync"],
      timeoutMs: 120_000,
    },
    {
      name: "typecheck",
      argv: ["npx", "tsc", "--noEmit"],
      requiredFor: ["task", "release", "sync"],
      timeoutMs: 120_000,
    },
    {
      name: "unit",
      argv: ["node", "--test", "test/unit"],
      requiredFor: ["task", "release", "sync"],
      timeoutMs: 300_000,
      redFailure: { kind: "tap" },
    },
    {
      name: "e2e",
      argv: ["node", "--test", "test/e2e"],
      requiredFor: ["task", "release", "sync"],
      timeoutMs: 300_000,
      redFailure: { kind: "tap" },
    },
    {
      name: "coverage",
      argv: [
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
      requiredFor: ["task", "release", "sync"],
      timeoutMs: 300_000,
    },
    {
      name: "smoke",
      argv: ["node", "--test", "test/smoke/baseline.test.ts"],
      requiredFor: ["task", "release", "sync"],
      timeoutMs: 120_000,
    },
    {
      name: "changelog",
      argv: ["node", "scripts/changelog.mjs", "--check"],
      requiredFor: ["release-prep", "release"],
      timeoutMs: 60_000,
    },
  ];
}

export function validRawConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    repository: "silicaloom/loomcode",
    baseBranch: "main",
    releaseBranchPattern: "release/vX.Y.Z",
    taskBranchPattern: "task/<id>-<slug>",
    developerLabel: "codingpotato",
    coverage: { lines: 90, branches: 90 },
    testPaths: {
      unit: ["test/unit/"],
      e2e: ["test/e2e/"],
      shared: ["test/helpers/"],
    },
    checks: requiredChecks(),
    ...overrides,
  };
}

export function cloneConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return structuredClone(validRawConfig(overrides));
}
