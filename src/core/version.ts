export interface Version {
  major: number;
  minor: number;
  patch: number;
}

const VERSION_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_BRANCH = /^release\/(v\d+\.\d+\.\d+)$/;

function parseComponent(raw: string | undefined): number | null {
  if (raw === undefined) {
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    return null;
  }
  return value;
}

export function parseVersionTag(tag: string): Version | null {
  const match = VERSION_TAG.exec(tag);
  if (match === null) {
    return null;
  }
  const major = parseComponent(match[1]);
  const minor = parseComponent(match[2]);
  const patch = parseComponent(match[3]);
  if (major === null || minor === null || patch === null) {
    return null;
  }
  return { major, minor, patch };
}

export function isVersionTag(tag: string): boolean {
  return parseVersionTag(tag) !== null;
}

function compareNumbers(a: number, b: number): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function compareVersionTags(a: string, b: string): number {
  const left = parseVersionTag(a);
  const right = parseVersionTag(b);
  if (left === null || right === null) {
    throw new Error(`Invalid version tag comparison: '${a}' and '${b}'`);
  }
  return (
    compareNumbers(left.major, right.major) ||
    compareNumbers(left.minor, right.minor) ||
    compareNumbers(left.patch, right.patch)
  );
}

export function highestVersionTag(tags: readonly string[]): string | null {
  let highest: string | null = null;
  for (const tag of tags) {
    if (!isVersionTag(tag)) {
      continue;
    }
    if (highest === null || compareVersionTags(tag, highest) > 0) {
      highest = tag;
    }
  }
  return highest;
}

export function releaseBranchFor(version: string): string {
  if (!isVersionTag(version)) {
    throw new Error(`Invalid version tag: '${version}'`);
  }
  return `release/${version}`;
}

export function parseReleaseBranch(branch: string): string | null {
  const match = RELEASE_BRANCH.exec(branch);
  if (match === null) {
    return null;
  }
  const version = match[1] as string;
  return isVersionTag(version) ? version : null;
}

export type FindActiveReleaseBranchResult =
  { ok: true; branch: string | null } | { ok: false; branches: string[]; error: string };

export function findActiveReleaseBranch(
  branchNames: readonly string[],
  targetLabel = "active release branch",
): FindActiveReleaseBranchResult {
  const releaseBranches = [
    ...new Set(branchNames.filter((name) => parseReleaseBranch(name) !== null)),
  ].sort();
  if (releaseBranches.length > 1) {
    return {
      ok: false,
      branches: releaseBranches,
      error: `Multiple release branches exist (${releaseBranches.join(", ")}); cannot determine the ${targetLabel}.`,
    };
  }
  return { ok: true, branch: releaseBranches[0] ?? null };
}

export type ValidateNextVersionResult =
  { ok: true; version: string } | { ok: false; error: string };

export function validateNextVersion(
  candidate: string,
  existingTags: readonly string[],
): ValidateNextVersionResult {
  if (!isVersionTag(candidate)) {
    return { ok: false, error: `Invalid release version '${candidate}': expected vX.Y.Z.` };
  }
  const highest = highestVersionTag(existingTags);
  if (highest !== null && compareVersionTags(candidate, highest) <= 0) {
    return {
      ok: false,
      error: `Release version ${candidate} must be greater than the highest existing tag ${highest}.`,
    };
  }
  return { ok: true, version: candidate };
}
