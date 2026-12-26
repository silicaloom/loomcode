import { isReleaseVersion } from "../version/index.ts";

export const CONFIG_SCHEMA_VERSION = 1;
export const DEFAULT_COVERAGE_TARGET = 90;
export const DEFAULT_SECRET_SCAN = true;
export const DEFAULT_INITIAL_VERSION = "v0.1.0";

export type CheckKind = "test" | "lint" | "format" | "typecheck" | "coverage";

export interface CheckDefinition {
  readonly name: string;
  readonly kind: CheckKind;
  readonly command: string;
}

export interface LoomCodeConfig {
  readonly schemaVersion: number;
  readonly coverageTarget: number;
  readonly secretScan: boolean;
  readonly checks: readonly CheckDefinition[];
  readonly versionFiles: readonly string[];
  readonly initialVersion: string;
}

export type ParseConfigResult =
  | { readonly ok: true; readonly config: LoomCodeConfig }
  | { readonly ok: false; readonly error: string };

const CHECK_KINDS: ReadonlySet<string> = new Set([
  "test",
  "lint",
  "format",
  "typecheck",
  "coverage",
]);

const CHECK_KEYS: ReadonlySet<string> = new Set(["name", "kind", "command"]);

const CONFIG_KEYS: ReadonlySet<string> = new Set([
  "schemaVersion",
  "coverageTarget",
  "secretScan",
  "checks",
  "versionFiles",
  "initialVersion",
]);

export function defaultConfig(): LoomCodeConfig {
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    coverageTarget: DEFAULT_COVERAGE_TARGET,
    secretScan: DEFAULT_SECRET_SCAN,
    checks: [],
    versionFiles: [],
    initialVersion: DEFAULT_INITIAL_VERSION,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseCheckEntry(
  value: unknown,
  index: number,
): { ok: true; check: CheckDefinition } | { ok: false; error: string } {
  if (!isRecord(value)) {
    return { ok: false, error: `checks[${index}] must be an object.` };
  }
  for (const key of Object.keys(value)) {
    if (!CHECK_KEYS.has(key)) {
      return {
        ok: false,
        error: `Unknown field "${key}" in checks[${index}].`,
      };
    }
  }
  const { name, kind, command } = value;
  if (!isNonEmptyString(name)) {
    return {
      ok: false,
      error: `checks[${index}].name must be a non-empty string.`,
    };
  }
  if (typeof kind !== "string" || !CHECK_KINDS.has(kind)) {
    return {
      ok: false,
      error: `checks[${index}].kind must be one of test, lint, format, typecheck, coverage.`,
    };
  }
  if (!isNonEmptyString(command)) {
    return {
      ok: false,
      error: `checks[${index}].command must be a non-empty string.`,
    };
  }
  return {
    ok: true,
    check: { name, kind: kind as CheckKind, command },
  };
}

export function parseConfig(raw: string): ParseConfigResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: `Invalid JSON in loomcode.config.json: ${detail}`,
    };
  }

  if (!isRecord(parsed)) {
    return {
      ok: false,
      error: "loomcode.config.json must contain a JSON object.",
    };
  }

  for (const key of Object.keys(parsed)) {
    if (!CONFIG_KEYS.has(key)) {
      return {
        ok: false,
        error: `Unknown field "${key}" in loomcode.config.json.`,
      };
    }
  }

  if (parsed.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `loomcode.config.json schemaVersion must be ${CONFIG_SCHEMA_VERSION}.`,
    };
  }

  const coverageTarget = parsed.coverageTarget;
  if (
    typeof coverageTarget !== "number" ||
    !Number.isFinite(coverageTarget) ||
    coverageTarget < 0 ||
    coverageTarget > 100
  ) {
    return {
      ok: false,
      error:
        "loomcode.config.json coverageTarget must be a number from 0 to 100.",
    };
  }

  if (typeof parsed.secretScan !== "boolean") {
    return {
      ok: false,
      error: "loomcode.config.json secretScan must be a boolean.",
    };
  }

  if (!Array.isArray(parsed.checks)) {
    return {
      ok: false,
      error: "loomcode.config.json checks must be an array.",
    };
  }
  const checks: CheckDefinition[] = [];
  for (const [index, entry] of parsed.checks.entries()) {
    const result = parseCheckEntry(entry, index);
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    checks.push(result.check);
  }

  let versionFiles: string[] = [];
  if (parsed.versionFiles !== undefined) {
    if (!Array.isArray(parsed.versionFiles)) {
      return {
        ok: false,
        error: "loomcode.config.json versionFiles must be an array of strings.",
      };
    }
    for (const [index, entry] of parsed.versionFiles.entries()) {
      if (!isNonEmptyString(entry)) {
        return {
          ok: false,
          error: `loomcode.config.json versionFiles[${index}] must be a non-empty string.`,
        };
      }
    }
    versionFiles = [...parsed.versionFiles];
  }

  const initialVersion = parsed.initialVersion;
  if (typeof initialVersion !== "string" || !isReleaseVersion(initialVersion)) {
    return {
      ok: false,
      error:
        "loomcode.config.json initialVersion must be a release version like v0.1.0.",
    };
  }

  return {
    ok: true,
    config: {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      coverageTarget,
      secretScan: parsed.secretScan,
      checks,
      versionFiles,
      initialVersion,
    },
  };
}

export function serializeConfig(config: LoomCodeConfig): string {
  const ordered: Record<string, unknown> = {
    schemaVersion: config.schemaVersion,
    coverageTarget: config.coverageTarget,
    secretScan: config.secretScan,
    checks: config.checks,
    versionFiles: config.versionFiles,
    initialVersion: config.initialVersion,
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
