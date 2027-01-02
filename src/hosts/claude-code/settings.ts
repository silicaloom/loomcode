import type { FsEntryKind, FsPort } from "../../ports/fs.ts";

export const CLAUDE_DIR = ".claude";
export const CLAUDE_SETTINGS_PATH = ".claude/settings.json";

export const DEFAULT_CLAUDE_ASK_RULES: readonly string[] = [
  "Bash(node *src/cli.ts*approve*)",
  "Bash(node *src/cli.ts*release*)",
  "Bash(git push*)",
  "Bash(gh pr merge*)",
];

export type ClaudeSettingsStatus = "created" | "updated" | "preserved";

export type MergeClaudeSettingsResult =
  | { ok: true; content: string; changed: boolean; addedRules: string[] }
  | { ok: false; error: string };

export interface ClaudeSettingsSuccess {
  ok: true;
  status: ClaudeSettingsStatus;
  path: string;
  addedRules: string[];
}

export interface ClaudeSettingsFailure {
  ok: false;
  message: string;
}

export type ClaudeSettingsResult = ClaudeSettingsSuccess | ClaudeSettingsFailure;

export interface SettingsSkipInput {
  checksProvided: boolean;
  currentBranch: string | null;
  hasActiveStory: boolean;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function shouldSkipClaudeSettings(input: SettingsSkipInput): boolean {
  return (
    input.checksProvided &&
    input.hasActiveStory &&
    input.currentBranch !== null &&
    input.currentBranch.startsWith("task/")
  );
}

export function mergeClaudeSettings(existingText: string): MergeClaudeSettingsResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(existingText);
  } catch {
    return { ok: false, error: "invalid JSON" };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: "root must be a JSON object" };
  }

  const permissionsValue = parsed.permissions;
  let permissions: Record<string, unknown>;
  if (permissionsValue === undefined) {
    permissions = {};
  } else if (!isPlainObject(permissionsValue)) {
    return { ok: false, error: "permissions must be a JSON object" };
  } else {
    permissions = permissionsValue;
  }

  const askValue = permissions.ask;
  let ask: string[];
  if (askValue === undefined) {
    ask = [];
  } else if (!Array.isArray(askValue)) {
    return { ok: false, error: "permissions.ask must be an array" };
  } else if (!askValue.every((entry): entry is string => typeof entry === "string")) {
    return { ok: false, error: "permissions.ask entries must be strings" };
  } else {
    ask = askValue;
  }

  const addedRules = DEFAULT_CLAUDE_ASK_RULES.filter((rule) => !ask.includes(rule));
  if (addedRules.length === 0) {
    return { ok: true, content: existingText, changed: false, addedRules: [] };
  }

  const nextPermissions =
    askValue === undefined
      ? { ...permissions, ask: [...addedRules] }
      : { ...permissions, ask: [...ask, ...addedRules] };
  const nextRoot = { ...parsed, permissions: nextPermissions };
  return {
    ok: true,
    content: `${JSON.stringify(nextRoot, null, 2)}\n`,
    changed: true,
    addedRules,
  };
}

export async function ensureClaudeSettings(
  fs: FsPort,
  root: string,
): Promise<ClaudeSettingsResult> {
  const dirPath = `${root}/${CLAUDE_DIR}`;
  const filePath = `${root}/${CLAUDE_SETTINGS_PATH}`;

  let dirKind: FsEntryKind;
  try {
    dirKind = await fs.entryKind(dirPath);
  } catch (error) {
    return { ok: false, message: `Cannot inspect ${CLAUDE_DIR}: ${errorDetail(error)}` };
  }
  if (dirKind !== "missing" && dirKind !== "directory") {
    return {
      ok: false,
      message: `Invalid ${CLAUDE_DIR}: expected a directory but found ${dirKind}.`,
    };
  }

  let existingText: string | null = null;
  try {
    if (dirKind === "directory") {
      const fileKind = await fs.entryKind(filePath);
      if (fileKind !== "missing" && fileKind !== "file") {
        return {
          ok: false,
          message: `Invalid ${CLAUDE_SETTINGS_PATH}: expected a regular file but found ${fileKind}.`,
        };
      }
      if (fileKind === "file") {
        existingText = await fs.readFile(filePath);
      }
    }
  } catch (error) {
    return {
      ok: false,
      message: `Cannot inspect ${CLAUDE_SETTINGS_PATH}: ${errorDetail(error)}`,
    };
  }

  let content: string;
  let status: ClaudeSettingsStatus;
  let addedRules: string[];
  if (existingText === null) {
    const created = mergeClaudeSettings("{}");
    if (!created.ok) {
      return { ok: false, message: `Cannot create ${CLAUDE_SETTINGS_PATH}: ${created.error}.` };
    }
    content = created.content;
    status = "created";
    addedRules = created.addedRules;
  } else {
    const merged = mergeClaudeSettings(existingText);
    if (!merged.ok) {
      return {
        ok: false,
        message: `Existing ${CLAUDE_SETTINGS_PATH} is invalid: ${merged.error}.`,
      };
    }
    if (!merged.changed) {
      return { ok: true, status: "preserved", path: CLAUDE_SETTINGS_PATH, addedRules: [] };
    }
    content = merged.content;
    status = "updated";
    addedRules = merged.addedRules;
  }

  try {
    if (dirKind === "missing") {
      await fs.mkdir(dirPath);
    }
    await fs.writeFile(filePath, content);
  } catch (error) {
    return { ok: false, message: `Failed to write ${CLAUDE_SETTINGS_PATH}: ${errorDetail(error)}` };
  }

  return { ok: true, status, path: CLAUDE_SETTINGS_PATH, addedRules };
}
