export interface LoomCodeConfig {
  checks: unknown[];
  coverageTarget: number;
  secretScan: boolean;
  versionFiles: string[];
  initialVersion: string;
}

export type ParseConfigResult = { ok: true; config: LoomCodeConfig } | { ok: false; error: string };

const DEFAULT_COVERAGE_TARGET = 90;
const DEFAULT_INITIAL_VERSION = "v0.1.0";
const SEMVER_TAG = /^v\d+\.\d+\.\d+$/;
const KNOWN_FIELDS = new Set([
  "checks",
  "coverageTarget",
  "secretScan",
  "versionFiles",
  "initialVersion",
]);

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
    checks: config.checks,
    coverageTarget: config.coverageTarget,
    secretScan: config.secretScan,
    versionFiles: config.versionFiles,
    initialVersion: config.initialVersion,
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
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
  if (!("checks" in record)) {
    errors.push("missing field: checks");
  } else if (!Array.isArray(record.checks)) {
    errors.push("checks must be an array");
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

  if (!("versionFiles" in record)) {
    errors.push("missing field: versionFiles");
  } else if (
    !Array.isArray(record.versionFiles) ||
    !record.versionFiles.every((entry) => typeof entry === "string")
  ) {
    errors.push("versionFiles must be an array of strings");
  }

  if (!("initialVersion" in record)) {
    errors.push("missing field: initialVersion");
  } else if (typeof record.initialVersion !== "string" || !SEMVER_TAG.test(record.initialVersion)) {
    errors.push("initialVersion must match vX.Y.Z");
  }

  if (errors.length > 0) {
    return { ok: false, error: `Invalid config: ${errors.join("; ")}` };
  }

  return {
    ok: true,
    config: {
      checks: record.checks as unknown[],
      coverageTarget: record.coverageTarget as number,
      secretScan: record.secretScan as boolean,
      versionFiles: record.versionFiles as string[],
      initialVersion: record.initialVersion as string,
    },
  };
}
