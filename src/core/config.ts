import { ConfigError } from "./errors.ts";

export const PR_TYPES = [
  "approval",
  "planning",
  "analysis",
  "task",
  "release-prep",
  "release",
  "sync",
] as const;

export type PrType = (typeof PR_TYPES)[number];

export type RedFailureParser = { kind: "tap" | "json" } | { kind: "pattern"; pattern: string };

export interface CheckConfig {
  name: string;
  argv: string[];
  requiredFor: PrType[];
  timeoutMs: number;
  redFailure?: RedFailureParser;
}

export interface ProjectConfig {
  repository: string;
  baseBranch: string;
  releaseBranchPattern: "release/vX.Y.Z";
  taskBranchPattern: "task/<id>-<slug>";
  developerLabel: string;
  coverage: { lines: number; branches: number };
  testPaths: {
    unit: string[];
    e2e: string[];
    shared: string[];
  };
  checks: CheckConfig[];
}

export const DEFAULT_BASE_BRANCH = "main";
export const RELEASE_BRANCH_PATTERN = "release/vX.Y.Z" as const;
export const TASK_BRANCH_PATTERN = "task/<id>-<slug>" as const;

const ALL_PR_TYPES: readonly PrType[] = PR_TYPES;
const TASK_RELEASE_SYNC: readonly PrType[] = ["task", "release", "sync"];

export const REQUIRED_CHECK_MATRIX: Record<string, readonly PrType[]> = {
  format: ALL_PR_TYPES,
  lint: ["task", "release-prep", "release", "sync"],
  typecheck: TASK_RELEASE_SYNC,
  unit: TASK_RELEASE_SYNC,
  e2e: TASK_RELEASE_SYNC,
  coverage: TASK_RELEASE_SYNC,
  smoke: TASK_RELEASE_SYNC,
  changelog: ["release-prep", "release"],
};

const REQUIRED_CHECK_NAMES = Object.keys(REQUIRED_CHECK_MATRIX);
const TOP_LEVEL_KEYS = new Set([
  "repository",
  "baseBranch",
  "releaseBranchPattern",
  "taskBranchPattern",
  "developerLabel",
  "coverage",
  "testPaths",
  "checks",
]);
const CHECK_KEYS = new Set(["name", "argv", "requiredFor", "timeoutMs", "redFailure"]);
const RED_FAILURE_KEYS = new Set(["kind", "pattern"]);
const TEST_PATH_KEYS = new Set(["unit", "e2e", "shared"]);
const COVERAGE_KEYS = new Set(["lines", "branches"]);
const CHECK_NAME_PATTERN = /^[a-z0-9-]+$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// Control characters are rejected in Git branch names.
// eslint-disable-next-line no-control-regex
const INVALID_BRANCH_PATTERN = /[\s~^:?*[\\\x00-\x1f\x7f]|^-|\/\/|^\/|\/$|\.\.|\.lock$|\.$/;

function fail(path: string, message: string): never {
  throw new ConfigError(`Invalid configuration at ${path}: ${message}`, path);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertKnownKeys(value: Record<string, unknown>, allowed: Set<string>, path: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(`${path}.${key}`, `unknown or forbidden field "${key}"`);
    }
  }
}

function readString(value: unknown, path: string, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(path, `${label} must be a non-empty string`);
  }
  return value;
}

function readBranch(value: unknown, path: string, fallback?: string): string {
  const branch = value === undefined && fallback !== undefined ? fallback : value;
  if (
    typeof branch !== "string" ||
    branch.length === 0 ||
    branch.length > 255 ||
    INVALID_BRANCH_PATTERN.test(branch)
  ) {
    fail(path, "must be a valid non-empty Git branch name");
  }
  return branch;
}

function readCoverage(raw: unknown): { lines: number; branches: number } {
  if (!isRecord(raw)) {
    fail("config.coverage", "coverage must be an object with lines and branches");
  }
  assertKnownKeys(raw, COVERAGE_KEYS, "config.coverage");
  const lines = readCoverageThreshold(raw.lines, "config.coverage.lines");
  const branches = readCoverageThreshold(raw.branches, "config.coverage.branches");
  return { lines, branches };
}

function readCoverageThreshold(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 90 || value > 100) {
    fail(path, "coverage threshold must be a number between 90 and 100");
  }
  return value;
}

function readTestPaths(raw: unknown): { unit: string[]; e2e: string[]; shared: string[] } {
  if (!isRecord(raw)) {
    fail("config.testPaths", "testPaths must be an object with unit, e2e, and shared arrays");
  }
  assertKnownKeys(raw, TEST_PATH_KEYS, "config.testPaths");
  return {
    unit: readPathList(raw.unit, "config.testPaths.unit", true),
    e2e: readPathList(raw.e2e, "config.testPaths.e2e", true),
    shared: readPathList(raw.shared, "config.testPaths.shared", false),
  };
}

function readPathList(value: unknown, path: string, requireNonEmpty: boolean): string[] {
  if (!Array.isArray(value)) {
    fail(path, "must be an array of test path prefixes");
  }
  if (requireNonEmpty && value.length === 0) {
    fail(path, "must be a non-empty array of test path prefixes");
  }
  return value.map((entry, index) => readTestPath(entry, `${path}[${index}]`));
}

function readTestPath(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(path, "test path must be a non-empty string");
  }
  const segments = value.split("/");
  if (
    value.startsWith("/") ||
    /^[A-Za-z]:/.test(value) ||
    value.includes("\\") ||
    segments.includes("..")
  ) {
    fail(path, "test path must be a safe relative path without traversal");
  }
  return value;
}

function readChecks(raw: unknown): CheckConfig[] {
  if (!Array.isArray(raw)) {
    fail("config.checks", "checks must be an array");
  }
  if (raw.length === 0) {
    fail("config.checks", `checks must declare the ${REQUIRED_CHECK_NAMES.length} required checks`);
  }
  const seenNames = new Set<string>();
  const checks = raw.map((entry, index) => readCheck(entry, index, seenNames));
  const presentNames = new Set(checks.map((check) => check.name));
  const missing = REQUIRED_CHECK_NAMES.filter((name) => !presentNames.has(name));
  if (missing.length > 0) {
    fail("config.checks", `missing required checks: ${missing.join(", ")}`);
  }
  return checks;
}

function readCheck(raw: unknown, index: number, seenNames: Set<string>): CheckConfig {
  const prefix = `config.checks[${index}]`;
  if (!isRecord(raw)) {
    fail(prefix, "each check must be an object");
  }
  assertKnownKeys(raw, CHECK_KEYS, prefix);

  const name = readCheckName(raw.name, `${prefix}.name`);
  if (seenNames.has(name)) {
    fail(`${prefix}.name`, `duplicate check name "${name}"`);
  }
  seenNames.add(name);

  const argv = readArgv(raw.argv, `${prefix}.argv`);
  const requiredFor = readRequiredFor(raw.requiredFor, `${prefix}.requiredFor`, name, prefix);
  const timeoutMs = readTimeout(raw.timeoutMs, `${prefix}.timeoutMs`);
  const redFailure = readRedFailure(raw.redFailure, `${prefix}.redFailure`, name, prefix);

  if (redFailure === undefined) {
    return { name, argv, requiredFor, timeoutMs };
  }
  return { name, argv, requiredFor, timeoutMs, redFailure };
}

function readCheckName(value: unknown, path: string): string {
  if (typeof value !== "string" || !CHECK_NAME_PATTERN.test(value)) {
    fail(path, "check name must match [a-z0-9-]+");
  }
  return value;
}

function readArgv(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail(path, "argv must be a non-empty array of strings");
  }
  return value.map((entry, index) => readString(entry, `${path}[${index}]`, "argv entry"));
}

function readRequiredFor(
  value: unknown,
  path: string,
  name: string,
  checkPrefix: string,
): PrType[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail(path, "requiredFor must be a non-empty array of PR types");
  }
  const seen = new Set<string>();
  const result: PrType[] = [];
  value.forEach((entry, index) => {
    if (typeof entry !== "string" || !ALL_PR_TYPES.includes(entry as PrType)) {
      fail(`${path}[${index}]`, `unknown PR type "${String(entry)}"`);
    }
    if (seen.has(entry)) {
      fail(`${path}[${index}]`, `duplicate PR type "${entry}"`);
    }
    seen.add(entry);
    result.push(entry as PrType);
  });
  const expectedMatrix = REQUIRED_CHECK_MATRIX[name];
  if (expectedMatrix !== undefined) {
    const expected = new Set<string>(expectedMatrix);
    const matches = seen.size === expected.size && result.every((entry) => expected.has(entry));
    if (!matches) {
      fail(checkPrefix, `requiredFor for "${name}" must match the required matrix`);
    }
  }
  return result;
}

function readTimeout(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1_000 || value > 1_800_000) {
    fail(path, "timeoutMs must be an integer between 1000 and 1800000");
  }
  return value;
}

function readRedFailure(
  value: unknown,
  path: string,
  checkName: string,
  checkPrefix: string,
): RedFailureParser | undefined {
  const isTestCheck = checkName === "unit" || checkName === "e2e";
  if (value === undefined) {
    if (isTestCheck) {
      fail(path, "redFailure parser is required for TDD test checks unit and e2e");
    }
    return undefined;
  }
  if (!isTestCheck) {
    fail(`${checkPrefix}.redFailure`, "redFailure is only allowed on unit and e2e checks");
  }
  if (!isRecord(value)) {
    fail(path, "redFailure must be an object");
  }
  assertKnownKeys(value, RED_FAILURE_KEYS, path);
  const kind = value.kind;
  if (kind !== "tap" && kind !== "json" && kind !== "pattern") {
    fail(`${path}.kind`, 'redFailure kind must be "tap", "json", or "pattern"');
  }
  if (kind === "pattern") {
    if (
      typeof value.pattern !== "string" ||
      value.pattern.length === 0 ||
      value.pattern.length > 500
    ) {
      fail(`${path}.pattern`, "pattern must be a non-empty string of at most 500 characters");
    }
    return { kind: "pattern", pattern: value.pattern };
  }
  if (value.pattern !== undefined) {
    fail(`${path}.pattern`, `pattern is not allowed for redFailure kind "${kind}"`);
  }
  return { kind };
}

export function parseProjectConfig(raw: unknown): ProjectConfig {
  if (!isRecord(raw)) {
    fail("config", "configuration must be a JSON object");
  }
  assertKnownKeys(raw, TOP_LEVEL_KEYS, "config");

  const repository = readString(raw.repository, "config.repository", "repository");
  if (!REPOSITORY_PATTERN.test(repository)) {
    fail("config.repository", 'repository must use "owner/name" format');
  }
  const baseBranch = readBranch(raw.baseBranch, "config.baseBranch", DEFAULT_BASE_BRANCH);
  if (
    raw.releaseBranchPattern !== undefined &&
    raw.releaseBranchPattern !== RELEASE_BRANCH_PATTERN
  ) {
    fail(
      "config.releaseBranchPattern",
      `releaseBranchPattern must be exactly "${RELEASE_BRANCH_PATTERN}"`,
    );
  }
  if (raw.taskBranchPattern !== undefined && raw.taskBranchPattern !== TASK_BRANCH_PATTERN) {
    fail("config.taskBranchPattern", `taskBranchPattern must be exactly "${TASK_BRANCH_PATTERN}"`);
  }
  const developerLabel = readString(raw.developerLabel, "config.developerLabel", "developerLabel");

  return {
    repository,
    baseBranch,
    releaseBranchPattern: RELEASE_BRANCH_PATTERN,
    taskBranchPattern: TASK_BRANCH_PATTERN,
    developerLabel,
    coverage: readCoverage(raw.coverage),
    testPaths: readTestPaths(raw.testPaths),
    checks: readChecks(raw.checks),
  };
}
