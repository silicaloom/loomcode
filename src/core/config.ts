import { sha256NormalizedHex } from "./hash.ts";
import { isVersionTag } from "./version.ts";

export const CHECK_KINDS = ["test", "lint", "format", "typecheck", "coverage"] as const;

export type CheckKind = (typeof CHECK_KINDS)[number];

export interface Check {
  name: string;
  kind: CheckKind;
  command: string;
}

export interface CheckInput {
  name: string;
  kind: string;
  command: string;
}

export interface LoomCodeConfig {
  checks: Check[];
  coverageTarget: number;
  secretScan: boolean;
  versionFiles: string[];
  initialVersion: string;
}

export type ParseConfigResult = { ok: true; config: LoomCodeConfig } | { ok: false; error: string };

export type ValidateChecksResult = { ok: true; checks: Check[] } | { ok: false; error: string };

const DEFAULT_COVERAGE_TARGET = 90;
const DEFAULT_INITIAL_VERSION = "v0.1.0";
const KNOWN_FIELDS = new Set([
  "checks",
  "coverageTarget",
  "secretScan",
  "versionFiles",
  "initialVersion",
]);
const CHECK_FIELDS = new Set(["name", "kind", "command"]);
const CHECK_KIND_SET = new Set<string>(CHECK_KINDS);
const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029]/u;

export function validateChecks(entries: unknown): ValidateChecksResult {
  if (!Array.isArray(entries)) {
    return { ok: false, error: "checks must be an array" };
  }

  const errors: string[] = [];
  const checks: Check[] = [];
  const seenNames = new Set<string>();

  for (const [index, entry] of entries.entries()) {
    const prefix = `checks[${index}]`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }

    const record = entry as Record<string, unknown>;
    const unknownFields = Object.keys(record).filter((key) => !CHECK_FIELDS.has(key));
    if (unknownFields.length > 0) {
      errors.push(`${prefix} has unknown field(s): ${unknownFields.join(", ")}`);
      continue;
    }

    const name = record.name;
    const kind = record.kind;
    const command = record.command;
    let valid = true;

    if (typeof name !== "string" || name.trim().length === 0) {
      errors.push(`${prefix} name must be a non-empty string`);
      valid = false;
    } else if (CONTROL_CHARACTER.test(name)) {
      errors.push(`${prefix} name must not contain control characters`);
      valid = false;
    }
    if (typeof kind !== "string" || !CHECK_KIND_SET.has(kind)) {
      errors.push(`${prefix} kind must be one of ${CHECK_KINDS.join(", ")}`);
      valid = false;
    }
    if (typeof command !== "string" || command.trim().length === 0) {
      errors.push(`${prefix} command must be a non-empty string`);
      valid = false;
    }
    if (!valid) continue;

    const trimmedName = (name as string).trim();
    if (seenNames.has(trimmedName)) {
      errors.push(`${prefix} duplicate check name: ${trimmedName}`);
      continue;
    }
    seenNames.add(trimmedName);
    checks.push({
      name: trimmedName,
      kind: kind as CheckKind,
      command: (command as string).trim(),
    });
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  if (checks.length > 0 && !checks.some((check) => check.kind === "test")) {
    return { ok: false, error: "at least one test check is required when checks are recorded" };
  }
  return { ok: true, checks };
}

export type ValidateVersionFilesResult =
  { ok: true; versionFiles: string[] } | { ok: false; error: string };

function validateVersionFiles(entries: unknown): ValidateVersionFilesResult {
  if (!Array.isArray(entries)) {
    return { ok: false, error: "versionFiles must be an array of strings" };
  }

  const errors: string[] = [];
  const versionFiles: string[] = [];
  const seen = new Set<string>();

  for (const [index, entry] of entries.entries()) {
    const prefix = `versionFiles[${index}]`;
    if (typeof entry !== "string") {
      errors.push(`${prefix} must be a string`);
      continue;
    }
    if (entry.trim().length === 0 || entry !== entry.trim()) {
      errors.push(
        `${prefix} must be a non-empty repository-relative path without leading or trailing whitespace`,
      );
      continue;
    }
    if (CONTROL_CHARACTER.test(entry)) {
      errors.push(`${prefix} must not contain control characters`);
      continue;
    }
    if (entry.includes("\\") || entry.startsWith("/") || /^[A-Za-z]:/.test(entry)) {
      errors.push(`${prefix} must be a POSIX repository-relative path`);
      continue;
    }
    const segments = entry.split("/");
    if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
      errors.push(`${prefix} must not contain empty, '.', or '..' path segments`);
      continue;
    }
    if (seen.has(entry)) {
      errors.push(`${prefix} duplicate version file: ${entry}`);
      continue;
    }
    seen.add(entry);
    versionFiles.push(entry);
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return { ok: true, versionFiles };
}

export function createDefaultConfig(): LoomCodeConfig {
  return {
    checks: [],
    coverageTarget: DEFAULT_COVERAGE_TARGET,
    secretScan: true,
    versionFiles: [],
    initialVersion: DEFAULT_INITIAL_VERSION,
  };
}

export function serializeConfig(config: LoomCodeConfig): string {
  const canonical: LoomCodeConfig = {
    checks: config.checks.map((check) => ({
      name: check.name,
      kind: check.kind,
      command: check.command,
    })),
    coverageTarget: config.coverageTarget,
    secretScan: config.secretScan,
    versionFiles: config.versionFiles,
    initialVersion: config.initialVersion,
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}

export function hashConfig(text: string): string {
  return sha256NormalizedHex(text);
}

export function parseConfig(text: string): ParseConfigResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "Config must be a JSON object" };
  }

  const record = value as Record<string, unknown>;
  const unknownFields = Object.keys(record).filter((key) => !KNOWN_FIELDS.has(key));
  if (unknownFields.length > 0) {
    return { ok: false, error: `Unknown field(s): ${unknownFields.join(", ")}` };
  }

  const errors: string[] = [];
  let checks: Check[] = [];
  if (!("checks" in record)) {
    errors.push("missing field: checks");
  } else {
    const validated = validateChecks(record.checks);
    if (validated.ok) {
      checks = validated.checks;
    } else {
      errors.push(validated.error);
    }
  }

  if (!("coverageTarget" in record)) {
    errors.push("missing field: coverageTarget");
  } else {
    const target = record.coverageTarget;
    if (typeof target !== "number" || !Number.isFinite(target) || target < 0 || target > 100) {
      errors.push("coverageTarget must be a number between 0 and 100");
    }
  }

  if (!("secretScan" in record)) {
    errors.push("missing field: secretScan");
  } else if (typeof record.secretScan !== "boolean") {
    errors.push("secretScan must be a boolean");
  }

  let versionFiles: string[] = [];
  if (!("versionFiles" in record)) {
    errors.push("missing field: versionFiles");
  } else {
    const validated = validateVersionFiles(record.versionFiles);
    if (validated.ok) {
      versionFiles = validated.versionFiles;
    } else {
      errors.push(validated.error);
    }
  }

  if (!("initialVersion" in record)) {
    errors.push("missing field: initialVersion");
  } else if (typeof record.initialVersion !== "string" || !isVersionTag(record.initialVersion)) {
    errors.push("initialVersion must match vX.Y.Z");
  }

  if (errors.length > 0) {
    return { ok: false, error: `Invalid config: ${errors.join("; ")}` };
  }

  return {
    ok: true,
    config: {
      checks,
      coverageTarget: record.coverageTarget as number,
      secretScan: record.secretScan as boolean,
      versionFiles,
      initialVersion: record.initialVersion as string,
    },
  };
}
