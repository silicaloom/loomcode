import { hashConfig } from "./config.ts";
import { sha256NormalizedHex } from "./hash.ts";

export const APPROVAL_FILE = "loomcode.approvals.json";
export const APPROVAL_TARGETS = [
  "docs/requirements.md",
  "docs/architecture.md",
  "loomcode.config.json",
] as const;
export const APPROVAL_BUNDLE_PATHS = [
  "docs/requirements.md",
  "docs/architecture.md",
  "docs/backlog.md",
  "loomcode.config.json",
  ".gitignore",
  ".claude/settings.json",
] as const;

export type ApprovalTarget = (typeof APPROVAL_TARGETS)[number];
export type ApprovalBundlePath = (typeof APPROVAL_BUNDLE_PATHS)[number];
export type ApprovalStatus = "draft" | "approved" | "stale";
export type ApprovalContents = Record<ApprovalTarget, string | null>;
export type PendingApprovalPathsValidation =
  { ok: true } | { ok: false; reason: "empty" } | { ok: false; reason: "outside"; paths: string[] };

export interface ApprovalRecord {
  schemaVersion: 1;
  files: Record<ApprovalTarget, string>;
}

export interface ApprovalFileState {
  path: ApprovalTarget;
  recordedHash: string | null;
  currentHash: string | null;
  matches: boolean;
}

export interface ApprovalState {
  status: ApprovalStatus;
  drifted: ApprovalTarget[];
  files: ApprovalFileState[];
}

export type ParseApprovalResult =
  { ok: true; record: ApprovalRecord } | { ok: false; error: string };

const SHA256_HEX = /^[0-9a-f]{64}$/;
const RECORD_FIELDS = new Set(["schemaVersion", "files"]);
const APPROVAL_BUNDLE_PATH_SET = new Set<string>(APPROVAL_BUNDLE_PATHS);

export function isApprovalBundlePath(path: string): boolean {
  return APPROVAL_BUNDLE_PATH_SET.has(path);
}

export function validatePendingApprovalPaths(
  paths: readonly string[],
): PendingApprovalPathsValidation {
  if (paths.length === 0) {
    return { ok: false, reason: "empty" };
  }
  const outside = new Set<string>();
  for (const path of paths) {
    if (path !== APPROVAL_FILE && !isApprovalBundlePath(path)) {
      outside.add(path);
    }
  }
  if (outside.size > 0) {
    return { ok: false, reason: "outside", paths: [...outside].sort() };
  }
  return { ok: true };
}

export function hashApprovalTarget(target: ApprovalTarget, content: string): string {
  return target === "loomcode.config.json" ? hashConfig(content) : sha256NormalizedHex(content);
}

export function createApprovalRecord(contents: Record<ApprovalTarget, string>): ApprovalRecord {
  const files = {} as Record<ApprovalTarget, string>;
  for (const target of APPROVAL_TARGETS) {
    files[target] = hashApprovalTarget(target, contents[target]);
  }
  return { schemaVersion: 1, files };
}

export function serializeApprovalRecord(record: ApprovalRecord): string {
  const files = {} as Record<ApprovalTarget, string>;
  for (const target of APPROVAL_TARGETS) {
    files[target] = record.files[target];
  }
  return `${JSON.stringify({ schemaVersion: 1, files }, null, 2)}\n`;
}

export function parseApprovalRecord(text: string): ParseApprovalResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }

  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "Approval record must be a JSON object" };
  }

  const record = value as Record<string, unknown>;
  const errors: string[] = [];
  const unknownFields = Object.keys(record).filter((key) => !RECORD_FIELDS.has(key));
  if (unknownFields.length > 0) {
    errors.push(`Unknown field(s): ${unknownFields.join(", ")}`);
  }

  if (!("schemaVersion" in record)) {
    errors.push("missing field: schemaVersion");
  } else if (record.schemaVersion !== 1) {
    errors.push("schemaVersion must be 1");
  }

  const files = {} as Record<ApprovalTarget, string>;
  if (!("files" in record)) {
    errors.push("missing field: files");
  } else if (
    typeof record.files !== "object" ||
    record.files === null ||
    Array.isArray(record.files)
  ) {
    errors.push("files must be an object");
  } else {
    const rawFiles = record.files as Record<string, unknown>;
    const knownTargets = new Set<string>(APPROVAL_TARGETS);
    const unknownPaths = Object.keys(rawFiles).filter((key) => !knownTargets.has(key));
    if (unknownPaths.length > 0) {
      errors.push(`files has unknown path(s): ${unknownPaths.join(", ")}`);
    }
    const missingPaths = APPROVAL_TARGETS.filter((target) => !(target in rawFiles));
    if (missingPaths.length > 0) {
      errors.push(`files is missing path(s): ${missingPaths.join(", ")}`);
    }
    for (const target of APPROVAL_TARGETS) {
      const hash = rawFiles[target];
      if (!(target in rawFiles)) continue;
      if (typeof hash !== "string" || !SHA256_HEX.test(hash)) {
        errors.push(`files.${target} must be a lowercase SHA-256 hash`);
      } else {
        files[target] = hash;
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return { ok: true, record: { schemaVersion: 1, files } };
}

export function deriveApprovalState(
  record: ApprovalRecord | null,
  contents: ApprovalContents,
): ApprovalState {
  const files: ApprovalFileState[] = [];
  for (const target of APPROVAL_TARGETS) {
    const currentContent = contents[target];
    const currentHash = currentContent === null ? null : hashApprovalTarget(target, currentContent);
    const recordedHash = record === null ? null : record.files[target];
    const matches = recordedHash !== null && currentHash !== null && recordedHash === currentHash;
    files.push({ path: target, recordedHash, currentHash, matches });
  }

  if (record === null) {
    return { status: "draft", drifted: [], files };
  }
  const drifted = files.filter((file) => !file.matches).map((file) => file.path);
  return {
    status: drifted.length === 0 ? "approved" : "stale",
    drifted,
    files,
  };
}
