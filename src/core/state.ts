import { highestVersionTag, isVersionTag, parseReleaseBranch } from "./version.ts";

export const STORY_TYPES = ["behavior", "refactor", "docs"] as const;

export type StoryType = (typeof STORY_TYPES)[number];

export interface BacklogStory {
  id: number;
  title: string;
  type: StoryType;
}

export type ParseBacklogResult =
  { ok: true; stories: BacklogStory[] } | { ok: false; error: string };

export interface MergedPullRequestRecord {
  number: number;
  url: string;
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  mergeCommitOid: string | null;
}

export interface MergedCompletionCandidate {
  storyId: number;
  mergeCommitOid: string;
}

export type ValidateMergedPullRequestsResult =
  { ok: true; candidates: MergedCompletionCandidate[] } | { ok: false; error: string };

export interface ActiveStoryState {
  id: number;
  title: string;
  type: StoryType;
  branch: string;
}

export type ReleaseRunStatus = "in-progress" | "completed";

export interface ReleaseRunState {
  status: ReleaseRunStatus;
}

export interface ReviewRoundState {
  storyId: number;
  round: number;
  commit: string;
  configHash: string;
  packetFiles: string[];
  openedAt: string;
}

export interface LoomCodeState {
  schemaVersion: 1;
  releaseBranch: string | null;
  activeStory: ActiveStoryState | null;
  releaseRun: ReleaseRunState | null;
  reviewRound: ReviewRoundState | null;
}

export type ParseStateResult = { ok: true; state: LoomCodeState } | { ok: false; error: string };

export type CompletionBaseResult =
  { ok: true; baseTag: string | null } | { ok: false; error: string };

const STORY_TYPE_SET = new Set<string>(STORY_TYPES);
const STORY_TABLE_COLUMNS = ["#", "Story", "Type"] as const;
const SEPARATOR_CELL = /^:?-+:?$/;
const STATE_FIELDS = new Set([
  "schemaVersion",
  "releaseBranch",
  "activeStory",
  "releaseRun",
  "reviewRound",
]);
const ACTIVE_STORY_FIELDS = new Set(["id", "title", "type", "branch"]);
const RELEASE_RUN_FIELDS = new Set(["status"]);
const REVIEW_ROUND_FIELDS = new Set([
  "storyId",
  "round",
  "commit",
  "configHash",
  "packetFiles",
  "openedAt",
]);
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RELEASE_RUN_STATUSES = new Set<string>(["in-progress", "completed"]);
const TASK_BRANCH = /^task\/([1-9]\d*)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_BRANCH_PREFIX = /^task\/([1-9]\d*)-/;
const MAX_SLUG_LENGTH = 60;

function parsePositiveId(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.length < 2) {
    return null;
  }
  const inner = trimmed.slice(1, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index] as string;
    const next = inner[index + 1];
    if (char === "\\" && (next === "|" || next === "\\")) {
      current += next;
      index += 1;
      continue;
    }
    if (char === "|") {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function columnIndexes(cells: string[]): Record<string, number> | null {
  const indexes: Record<string, number> = {};
  for (const required of STORY_TABLE_COLUMNS) {
    const matches: number[] = [];
    for (let index = 0; index < cells.length; index += 1) {
      if (cells[index] === required) {
        matches.push(index);
      }
    }
    if (matches.length !== 1) {
      return null;
    }
    indexes[required] = matches[0] as number;
  }
  return indexes;
}

function isSeparatorRow(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => SEPARATOR_CELL.test(cell));
}

export function parseBacklog(text: string): ParseBacklogResult {
  const lines = text.split(/\r?\n/);
  const headers: Array<{ lineIndex: number; indexes: Record<string, number> }> = [];
  let fence: { char: "`" | "~"; length: number } | null = null;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] as string;
    if (fence !== null) {
      const closePattern = new RegExp(`^[ ]{0,3}${fence.char}{${fence.length},}[ \\t]*$`);
      if (closePattern.test(line)) {
        fence = null;
      }
      continue;
    }
    const openMatch = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (openMatch !== null) {
      const marker = openMatch[1] as string;
      const rest = openMatch[2] as string;
      const char = marker[0] as "`" | "~";
      if (char === "~" || !rest.includes("`")) {
        fence = { char, length: marker.length };
        continue;
      }
    }
    const cells = splitTableRow(line);
    if (cells === null) continue;
    const indexes = columnIndexes(cells);
    if (indexes !== null) {
      headers.push({ lineIndex, indexes });
    }
  }

  if (headers.length === 0) {
    return {
      ok: false,
      error: "No story table found with required columns #, Story, Type.",
    };
  }
  if (headers.length > 1) {
    const lineNumbers = headers.map((header) => header.lineIndex + 1).join(", ");
    return {
      ok: false,
      error: `Multiple story tables found (lines ${lineNumbers}); expected exactly one.`,
    };
  }

  const header = headers[0] as { lineIndex: number; indexes: Record<string, number> };
  const headerCells = splitTableRow(lines[header.lineIndex] as string) as string[];
  const separatorIndex = header.lineIndex + 1;
  const separatorCells =
    separatorIndex < lines.length ? splitTableRow(lines[separatorIndex] as string) : null;
  if (
    separatorCells === null ||
    separatorCells.length !== headerCells.length ||
    !isSeparatorRow(separatorCells)
  ) {
    return {
      ok: false,
      error: `Line ${separatorIndex + 1}: expected the story table separator row after the header.`,
    };
  }

  const stories: BacklogStory[] = [];
  const seenIds = new Set<number>();
  let previousId: number | null = null;
  for (let lineIndex = separatorIndex + 1; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex] as string;
    const cells = splitTableRow(line);
    if (cells === null) {
      const lineNumber = lineIndex + 1;
      if (line.includes("|")) {
        return {
          ok: false,
          error: `Line ${lineNumber}: malformed story table row; leading and trailing pipes are required.`,
        };
      }
      break;
    }
    const lineNumber = lineIndex + 1;
    if (cells.length !== headerCells.length) {
      return {
        ok: false,
        error: `Line ${lineNumber}: expected ${headerCells.length} columns, found ${cells.length}.`,
      };
    }
    const idText = cells[header.indexes["#"] as number] as string;
    const title = cells[header.indexes["Story"] as number] as string;
    const typeText = cells[header.indexes["Type"] as number] as string;
    const id = parsePositiveId(idText);
    if (id === null) {
      return {
        ok: false,
        error: `Line ${lineNumber}: story ID must be a positive integer.`,
      };
    }
    if (seenIds.has(id)) {
      return { ok: false, error: `Line ${lineNumber}: duplicate story ID ${id}.` };
    }
    if (previousId !== null && id <= previousId) {
      return {
        ok: false,
        error: `Line ${lineNumber}: story ID ${id} must be greater than the previous story ID ${previousId}.`,
      };
    }
    if (title.length === 0) {
      return { ok: false, error: `Line ${lineNumber}: story title must not be empty.` };
    }
    if (!STORY_TYPE_SET.has(typeText)) {
      return {
        ok: false,
        error: `Line ${lineNumber}: invalid story type '${typeText}' (expected ${STORY_TYPES.join(", ")}).`,
      };
    }
    seenIds.add(id);
    previousId = id;
    stories.push({ id, title, type: typeText as StoryType });
  }

  if (stories.length === 0) {
    return { ok: false, error: "Story table has no stories." };
  }
  return { ok: true, stories };
}

export function storyIdFromTaskBranch(branch: string): number | null {
  const match = TASK_BRANCH_PREFIX.exec(branch);
  if (match?.[1] === undefined) {
    return null;
  }
  return parsePositiveId(match[1]);
}

function isMergedPullRequestRecord(value: unknown): value is MergedPullRequestRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateMergedPullRequests(
  records: readonly MergedPullRequestRecord[],
  expectedBaseBranch: string,
): ValidateMergedPullRequestsResult {
  if (!Array.isArray(records)) {
    return { ok: false, error: "Merged pull requests must be an array." };
  }
  const candidates: MergedCompletionCandidate[] = [];
  for (const [index, value] of records.entries()) {
    if (!isMergedPullRequestRecord(value)) {
      return { ok: false, error: `Merged pull request at index ${index} must be an object.` };
    }
    const record = value;
    if (
      typeof record.number !== "number" ||
      !Number.isSafeInteger(record.number) ||
      record.number <= 0
    ) {
      return {
        ok: false,
        error: `Merged pull request at index ${index} must have a positive integer number.`,
      };
    }
    if (typeof record.url !== "string" || record.url.trim().length === 0) {
      return {
        ok: false,
        error: `Merged pull request #${record.number} must have a non-empty URL.`,
      };
    }
    if (typeof record.headRefName !== "string" || record.headRefName.trim().length === 0) {
      return {
        ok: false,
        error: `Merged pull request #${record.number} must have a non-empty head branch name.`,
      };
    }
    if (typeof record.baseRefName !== "string" || record.baseRefName.trim().length === 0) {
      return {
        ok: false,
        error: `Merged pull request #${record.number} must have a non-empty base branch name.`,
      };
    }
    if (typeof record.isCrossRepository !== "boolean" || record.isCrossRepository) {
      return {
        ok: false,
        error: `Merged pull request #${record.number} has an invalid or cross-repository flag; cross-repository pull requests cannot confirm story completion.`,
      };
    }
    if (record.baseRefName !== expectedBaseBranch) {
      return {
        ok: false,
        error: `Merged pull request #${record.number} targets base branch '${record.baseRefName}', expected '${expectedBaseBranch}'.`,
      };
    }
    if (typeof record.mergeCommitOid !== "string" || !COMMIT_SHA.test(record.mergeCommitOid)) {
      return {
        ok: false,
        error: `Merged pull request #${record.number} is missing a valid merge commit SHA.`,
      };
    }
    const storyId = storyIdFromTaskBranch(record.headRefName);
    if (storyId === null) {
      continue;
    }
    candidates.push({ storyId, mergeCommitOid: record.mergeCommitOid });
  }
  return { ok: true, candidates };
}

export function completedStoryIdsFromMergedPullRequests(
  candidates: readonly MergedCompletionCandidate[],
  eligibleMergeCommitOids: readonly string[],
): number[] {
  const eligible = new Set(eligibleMergeCommitOids);
  const completed = new Set<number>();
  for (const candidate of candidates) {
    if (eligible.has(candidate.mergeCommitOid)) {
      completed.add(candidate.storyId);
    }
  }
  return [...completed].sort((a, b) => a - b);
}

export function selectCompletionBaseTag(
  tags: readonly string[],
  reachableTags: readonly string[],
): CompletionBaseResult {
  const versionTags = tags.filter((tag) => isVersionTag(tag));
  if (versionTags.length === 0) {
    return { ok: true, baseTag: null };
  }
  const reachable = new Set(reachableTags.filter((tag) => isVersionTag(tag)));
  const reachableVersionTags = versionTags.filter((tag) => reachable.has(tag));
  if (reachableVersionTags.length === 0) {
    return {
      ok: false,
      error: `Version tags exist (${[...versionTags].sort().join(", ")}) but none is reachable from the release branch.`,
    };
  }
  return { ok: true, baseTag: highestVersionTag(reachableVersionTags) };
}

export function selectNextStory(
  stories: readonly BacklogStory[],
  completedIds: readonly number[],
): BacklogStory | null {
  const completed = new Set(completedIds);
  for (const story of stories) {
    if (!completed.has(story.id)) {
      return story;
    }
  }
  return null;
}

export function storyTaskBranchName(story: BacklogStory): string {
  const normalized = story.title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const truncated = normalized.slice(0, MAX_SLUG_LENGTH).replace(/-+$/g, "");
  const slug = truncated.length > 0 ? truncated : "story";
  return `task/${story.id}-${slug}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: readonly string[],
  prefix: string,
  errors: string[],
): void {
  const unknown = Object.keys(record).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    errors.push(`${prefix} has unknown field(s): ${unknown.join(", ")}`);
  }
  const missing = required.filter((key) => !(key in record));
  if (missing.length > 0) {
    errors.push(`${prefix} is missing field(s): ${missing.join(", ")}`);
  }
}

export function parseState(text: string): ParseStateResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }
  if (!isRecord(value)) {
    return { ok: false, error: "State must be a JSON object" };
  }

  const errors: string[] = [];
  checkKeys(
    value,
    STATE_FIELDS,
    ["schemaVersion", "releaseBranch", "activeStory", "releaseRun"],
    "state",
    errors,
  );
  if ("schemaVersion" in value && value.schemaVersion !== 1) {
    errors.push("schemaVersion must be 1");
  }

  let releaseBranch: string | null = null;
  if ("releaseBranch" in value) {
    if (value.releaseBranch === null) {
      releaseBranch = null;
    } else if (
      typeof value.releaseBranch === "string" &&
      parseReleaseBranch(value.releaseBranch) !== null
    ) {
      releaseBranch = value.releaseBranch;
    } else {
      errors.push("releaseBranch must be null or a release/vX.Y.Z branch name");
    }
  }

  let activeStory: ActiveStoryState | null = null;
  if ("activeStory" in value) {
    if (value.activeStory === null) {
      activeStory = null;
    } else if (!isRecord(value.activeStory)) {
      errors.push("activeStory must be null or an object");
    } else {
      const story = value.activeStory;
      checkKeys(
        story,
        ACTIVE_STORY_FIELDS,
        ["id", "title", "type", "branch"],
        "activeStory",
        errors,
      );
      const id = story.id;
      const title = story.title;
      const type = story.type;
      const branch = story.branch;
      const validId = typeof id === "number" && Number.isSafeInteger(id) && id > 0;
      if (!validId) errors.push("activeStory.id must be a positive integer");
      if (typeof title !== "string" || title.trim().length === 0) {
        errors.push("activeStory.title must be a non-empty string");
      }
      if (typeof type !== "string" || !STORY_TYPE_SET.has(type)) {
        errors.push(`activeStory.type must be one of ${STORY_TYPES.join(", ")}`);
      }
      if (typeof branch !== "string") {
        errors.push("activeStory.branch must be a string");
      } else {
        const match = TASK_BRANCH.exec(branch);
        if (match === null) {
          errors.push("activeStory.branch must match task/<id>-<slug>");
        } else if (validId && Number(match[1]) !== id) {
          errors.push("activeStory.branch story ID must match activeStory.id");
        }
      }
      if (
        validId &&
        typeof title === "string" &&
        typeof type === "string" &&
        typeof branch === "string"
      ) {
        activeStory = {
          id,
          title,
          type: type as StoryType,
          branch,
        };
      }
    }
  }

  let releaseRun: ReleaseRunState | null = null;
  if ("releaseRun" in value) {
    if (value.releaseRun === null) {
      releaseRun = null;
    } else if (!isRecord(value.releaseRun)) {
      errors.push("releaseRun must be null or an object");
    } else {
      checkKeys(value.releaseRun, RELEASE_RUN_FIELDS, ["status"], "releaseRun", errors);
      const status = value.releaseRun.status;
      if (typeof status !== "string" || !RELEASE_RUN_STATUSES.has(status)) {
        errors.push("releaseRun.status must be 'in-progress' or 'completed'");
      } else {
        releaseRun = { status: status as ReleaseRunStatus };
      }
    }
  }

  let reviewRound: ReviewRoundState | null = null;
  if ("reviewRound" in value) {
    if (value.reviewRound === null) {
      reviewRound = null;
    } else if (!isRecord(value.reviewRound)) {
      errors.push("reviewRound must be null or an object");
    } else {
      const round = value.reviewRound;
      const before = errors.length;
      checkKeys(
        round,
        REVIEW_ROUND_FIELDS,
        ["storyId", "round", "commit", "configHash", "packetFiles", "openedAt"],
        "reviewRound",
        errors,
      );
      if (activeStory === null) {
        errors.push("reviewRound requires an active story");
      }
      const storyId = round.storyId;
      const roundNumber = round.round;
      const commit = round.commit;
      const configHash = round.configHash;
      const packetFiles = round.packetFiles;
      const openedAt = round.openedAt;
      const validStoryId =
        typeof storyId === "number" && Number.isSafeInteger(storyId) && storyId > 0;
      if (!validStoryId) {
        errors.push("reviewRound.storyId must be a positive integer");
      } else if (activeStory !== null && storyId !== activeStory.id) {
        errors.push("reviewRound.storyId must match activeStory.id");
      }
      if (
        typeof roundNumber !== "number" ||
        !Number.isSafeInteger(roundNumber) ||
        roundNumber <= 0
      ) {
        errors.push("reviewRound.round must be a positive integer");
      }
      if (typeof commit !== "string" || !COMMIT_SHA.test(commit)) {
        errors.push("reviewRound.commit must be a lowercase 40-character commit SHA");
      }
      if (typeof configHash !== "string" || !SHA256_HEX.test(configHash)) {
        errors.push("reviewRound.configHash must be a lowercase SHA-256 hash");
      }
      let validPacketFiles = false;
      if (!Array.isArray(packetFiles) || packetFiles.length === 0) {
        errors.push("reviewRound.packetFiles must be a non-empty array");
      } else {
        validPacketFiles = true;
        const seen = new Set<string>();
        for (const [index, entry] of packetFiles.entries()) {
          if (typeof entry !== "string" || entry.trim().length === 0) {
            errors.push(`reviewRound.packetFiles[${index}] must be a non-empty string`);
            validPacketFiles = false;
            continue;
          }
          if (seen.has(entry)) {
            errors.push(`reviewRound.packetFiles has duplicate packet file: ${entry}`);
            validPacketFiles = false;
            continue;
          }
          seen.add(entry);
        }
      }
      if (
        typeof openedAt !== "string" ||
        !TIMESTAMP.test(openedAt) ||
        Number.isNaN(new Date(openedAt).getTime()) ||
        new Date(openedAt).toISOString() !== openedAt
      ) {
        errors.push("reviewRound.openedAt must be an ISO-8601 UTC timestamp");
      }
      if (
        errors.length === before &&
        validStoryId &&
        typeof roundNumber === "number" &&
        typeof commit === "string" &&
        typeof configHash === "string" &&
        validPacketFiles &&
        Array.isArray(packetFiles) &&
        typeof openedAt === "string"
      ) {
        reviewRound = {
          storyId,
          round: roundNumber,
          commit,
          configHash,
          packetFiles: packetFiles as string[],
          openedAt,
        };
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, error: errors.join("; ") };
  }
  return {
    ok: true,
    state: {
      schemaVersion: 1,
      releaseBranch,
      activeStory,
      releaseRun,
      reviewRound,
    },
  };
}

export function createEmptyState(): LoomCodeState {
  return {
    schemaVersion: 1,
    releaseBranch: null,
    activeStory: null,
    releaseRun: null,
    reviewRound: null,
  };
}

export function serializeState(state: LoomCodeState): string {
  const canonical = {
    schemaVersion: 1,
    releaseBranch: state.releaseBranch,
    activeStory:
      state.activeStory === null
        ? null
        : {
            id: state.activeStory.id,
            title: state.activeStory.title,
            type: state.activeStory.type,
            branch: state.activeStory.branch,
          },
    releaseRun: state.releaseRun === null ? null : { status: state.releaseRun.status },
    reviewRound:
      state.reviewRound === null
        ? null
        : {
            storyId: state.reviewRound.storyId,
            round: state.reviewRound.round,
            commit: state.reviewRound.commit,
            configHash: state.reviewRound.configHash,
            packetFiles: [...state.reviewRound.packetFiles],
            openedAt: state.reviewRound.openedAt,
          },
  };
  return `${JSON.stringify(canonical, null, 2)}\n`;
}
