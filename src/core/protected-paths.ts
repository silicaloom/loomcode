import { parseConfig, type LoomCodeConfig } from "./config.ts";

const CONFIG_PATH = "loomcode.config.json";
const LOOMCODE_DIRECTORY = ".loomcode";
const PROTECTED_FILES = new Set([
  "docs/backlog.md",
  "docs/requirements.md",
  "docs/architecture.md",
  "loomcode.approvals.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
]);

export interface TaskProtectedDiffInput {
  changedPaths: readonly string[];
  baseConfigText: string | null;
  headConfigText: string | null;
}

export type TaskProtectedDiffResult = { ok: true } | { ok: false; error: string };

function canonicalRepoPath(path: string): string | null {
  const segments = path
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  if (segments.length === 0 || segments.includes("..")) {
    return null;
  }
  return segments.join("/");
}

export function normalizeRepoPath(path: string): string | null {
  const canonical = canonicalRepoPath(path);
  return canonical === null ? null : canonical.toLowerCase();
}

function isProtectedNormalized(normalized: string): boolean {
  return (
    PROTECTED_FILES.has(normalized) ||
    normalized === CONFIG_PATH ||
    normalized === LOOMCODE_DIRECTORY ||
    normalized.startsWith(`${LOOMCODE_DIRECTORY}/`)
  );
}

export function isProtectedTaskPath(path: string): boolean {
  const normalized = normalizeRepoPath(path);
  return normalized !== null && isProtectedNormalized(normalized);
}

export function isLoomCodeConfigPath(path: string): boolean {
  return normalizeRepoPath(path) === CONFIG_PATH;
}

function changedConfigFields(base: LoomCodeConfig, head: LoomCodeConfig): string[] {
  const changed: string[] = [];
  if (base.coverageTarget !== head.coverageTarget) changed.push("coverageTarget");
  if (base.secretScan !== head.secretScan) changed.push("secretScan");
  if (
    base.versionFiles.length !== head.versionFiles.length ||
    base.versionFiles.some((value, index) => value !== head.versionFiles[index])
  ) {
    changed.push("versionFiles");
  }
  if (base.initialVersion !== head.initialVersion) changed.push("initialVersion");
  return changed;
}

function configTransitionError(path: string, detail: string): TaskProtectedDiffResult {
  return { ok: false, error: `Task branch diff modifies protected path ${path}: ${detail}` };
}

function evaluateConfigTransition(
  path: string,
  baseConfigText: string | null,
  headConfigText: string | null,
): TaskProtectedDiffResult {
  if (baseConfigText === null) {
    return configTransitionError(
      path,
      `${CONFIG_PATH} is missing at the release base; the greenfield transition requires it.`,
    );
  }
  if (headConfigText === null) {
    return configTransitionError(
      path,
      `${CONFIG_PATH} is missing at the story branch head; the greenfield transition requires it.`,
    );
  }
  const base = parseConfig(baseConfigText);
  if (!base.ok) {
    return configTransitionError(
      path,
      `${CONFIG_PATH} is invalid at the release base: ${base.error}.`,
    );
  }
  if (base.config.checks.length > 0) {
    return configTransitionError(
      path,
      `${CONFIG_PATH} already records checks at the release base; only the greenfield transition from empty checks to a valid non-empty list may change it.`,
    );
  }
  const head = parseConfig(headConfigText);
  if (!head.ok) {
    return configTransitionError(
      path,
      `${CONFIG_PATH} is invalid at the story branch head: ${head.error}.`,
    );
  }
  if (head.config.checks.length === 0) {
    return configTransitionError(
      path,
      `${CONFIG_PATH} checks must become a valid non-empty list for the greenfield transition.`,
    );
  }
  const changedFields = changedConfigFields(base.config, head.config);
  if (changedFields.length > 0) {
    return configTransitionError(
      path,
      `the greenfield transition may change only checks; changed field(s): ${changedFields.join(", ")}.`,
    );
  }
  return { ok: true };
}

export function evaluateTaskProtectedDiff(input: TaskProtectedDiffInput): TaskProtectedDiffResult {
  const violations: string[] = [];
  let configPath: string | null = null;

  for (const path of input.changedPaths) {
    const canonical = canonicalRepoPath(path);
    if (canonical === null) {
      return { ok: false, error: `Invalid changed path in the task branch diff: ${path}.` };
    }
    const normalized = canonical.toLowerCase();
    if (!isProtectedNormalized(normalized)) {
      continue;
    }
    if (canonical === CONFIG_PATH) {
      configPath = path;
      continue;
    }
    violations.push(path);
  }

  if (violations.length > 0) {
    return {
      ok: false,
      error: `Task branch diff modifies protected path(s): ${violations.join(", ")}.`,
    };
  }
  if (configPath === null) {
    return { ok: true };
  }
  return evaluateConfigTransition(configPath, input.baseConfigText, input.headConfigText);
}
