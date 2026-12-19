import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

export interface ReleaseNoteEntry {
  version: string;
  notes: string;
}

export interface ChangelogCheckResult {
  matches: boolean;
  expected: string;
  actual: string | null;
}

const RELEASE_VERSION_PATTERN = /^v(\d+)\.(\d+)\.(\d+)$/;

export class ChangelogError extends Error {
  readonly code = "CHANGELOG_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "ChangelogError";
  }
}

export function parseReleaseVersion(version: string): ParsedVersion | null {
  const match = RELEASE_VERSION_PATTERN.exec(version);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: version,
  };
}

export function compareReleaseVersionsDesc(left: string, right: string): number {
  const leftVersion = parseReleaseVersion(left);
  const rightVersion = parseReleaseVersion(right);
  if (!leftVersion || !rightVersion) {
    throw new ChangelogError(`Invalid release version comparison: "${left}" vs "${right}"`);
  }
  if (leftVersion.major !== rightVersion.major) {
    return rightVersion.major - leftVersion.major;
  }
  if (leftVersion.minor !== rightVersion.minor) {
    return rightVersion.minor - leftVersion.minor;
  }
  if (leftVersion.patch !== rightVersion.patch) {
    return rightVersion.patch - leftVersion.patch;
  }
  if (left === right) {
    return 0;
  }
  return left < right ? 1 : -1;
}

export function collectReleaseNotes(repoRoot: string): ReleaseNoteEntry[] {
  const releasesDir = join(repoRoot, ".loom", "releases");
  let directoryEntries;
  try {
    directoryEntries = readdirSync(releasesDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const entries: ReleaseNoteEntry[] = [];
  for (const entry of directoryEntries) {
    if (!entry.isDirectory() || parseReleaseVersion(entry.name) === null) {
      continue;
    }
    const notesPath = join(releasesDir, entry.name, "release-notes.md");
    if (!existsSync(notesPath)) {
      continue;
    }
    entries.push({
      version: entry.name,
      notes: readFileSync(notesPath, "utf8").trim(),
    });
  }
  return entries.sort((left, right) => compareReleaseVersionsDesc(left.version, right.version));
}

export function renderChangelog(entries: readonly ReleaseNoteEntry[]): string {
  for (const entry of entries) {
    if (parseReleaseVersion(entry.version) === null) {
      throw new ChangelogError(`Invalid release version in changelog entry: "${entry.version}"`);
    }
  }
  const sorted = [...entries].sort((left, right) =>
    compareReleaseVersionsDesc(left.version, right.version),
  );
  const sections = sorted.map((entry) => {
    const body = entry.notes.trim();
    return body.length > 0 ? `## ${entry.version}\n\n${body}` : `## ${entry.version}`;
  });
  if (sections.length === 0) {
    return "# Changelog\n";
  }
  return `# Changelog\n\n${sections.join("\n\n")}\n`;
}

export function writeChangelog(repoRoot: string): string {
  const expected = renderChangelog(collectReleaseNotes(repoRoot));
  writeFileSync(join(repoRoot, "CHANGELOG.md"), expected, "utf8");
  return expected;
}

export function checkChangelog(repoRoot: string): ChangelogCheckResult {
  const expected = renderChangelog(collectReleaseNotes(repoRoot));
  const changelogPath = join(repoRoot, "CHANGELOG.md");
  if (!existsSync(changelogPath)) {
    return { matches: false, expected, actual: null };
  }
  const actual = readFileSync(changelogPath, "utf8");
  return { matches: actual === expected, expected, actual };
}
