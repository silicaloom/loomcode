import { parseConfig, type LoomCodeConfig } from "../core/config.ts";
import { scanDiff, type Finding } from "../core/secret-scan.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";
import { selectGitHubRemote } from "./github-remote.ts";
import { readRequiredFile, readState } from "./state-file.ts";

export interface PushDeps {
  fs: FsPort;
  git: GitPort;
}

export interface PushSuccess {
  ok: true;
  root: string;
  remote: string;
  branch: string;
  scan: "enabled" | "disabled";
}

export interface PushFailure {
  ok: false;
  message: string;
  findings?: Finding[];
}

export type PushResult = PushSuccess | PushFailure;

const CONFIG_FILE = "loomcode.config.json";

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string, findings?: Finding[]): PushFailure {
  return findings === undefined ? { ok: false, message } : { ok: false, message, findings };
}

async function loadConfig(
  fs: FsPort,
  root: string,
): Promise<{ ok: true; config: LoomCodeConfig } | PushFailure> {
  let raw: string;
  try {
    const loaded = await readRequiredFile(fs, root, CONFIG_FILE, "Cannot push");
    if (!loaded.ok) return fail(loaded.message);
    raw = loaded.content;
  } catch (error) {
    return fail(`Cannot read ${CONFIG_FILE}: ${errorDetail(error)}`);
  }
  const parsed = parseConfig(raw);
  if (!parsed.ok) {
    return fail(`Cannot push: invalid ${CONFIG_FILE}: ${parsed.error}`);
  }
  return { ok: true, config: parsed.config };
}

function formatFindings(findings: readonly Finding[]): string {
  return findings.map((finding) => `${finding.ruleId} ${finding.path}:${finding.line}`).join(", ");
}

export async function pushBranch(deps: PushDeps, cwd: string): Promise<PushResult> {
  const { fs, git } = deps;

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      "Not a Git repository (or any parent directory). Run loomcode push inside the target repository.",
    );
  }

  let stateResult: Awaited<ReturnType<typeof readState>>;
  try {
    stateResult = await readState(fs, root);
  } catch (error) {
    return fail(`Cannot read .loomcode/state.json: ${errorDetail(error)}`);
  }
  if (!stateResult.ok) {
    return fail(stateResult.message);
  }
  const state = stateResult.state;
  if (state.activeStory === null) {
    return fail(
      "No active story is recorded in .loomcode/state.json; start a story with /loomcode:story first.",
    );
  }
  const storyBranch = state.activeStory.branch;
  if (state.releaseBranch === null) {
    return fail(
      "Cannot scan the branch diff: no release branch is recorded in .loomcode/state.json.",
    );
  }
  const releaseBranch = state.releaseBranch;

  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return fail("Cannot push on a detached HEAD; check out the active story branch first.");
  }
  if (branch !== storyBranch) {
    return fail(`Current branch '${branch}' is not the active story branch '${storyBranch}'.`);
  }

  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return fail(`Cannot check working tree status: ${errorDetail(error)}`);
  }
  if (!clean) {
    return fail(
      "Working tree has uncommitted changes; commit or stash them before pushing the story branch.",
    );
  }

  const loaded = await loadConfig(fs, root);
  if (!loaded.ok) return loaded;

  let remotes;
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return fail(`Cannot read Git remotes: ${errorDetail(error)}`);
  }
  const selectedRemote = selectGitHubRemote(remotes);
  if (!selectedRemote.ok) {
    return fail(selectedRemote.message);
  }
  const remoteName = selectedRemote.remote.name;

  let scan: "enabled" | "disabled" = "disabled";
  if (loaded.config.secretScan) {
    scan = "enabled";
    let diff: string;
    try {
      diff = await git.getDiff(root, releaseBranch, storyBranch);
    } catch (error) {
      return fail(`Cannot scan the branch diff: ${errorDetail(error)}`);
    }
    const findings = scanDiff(diff);
    if (findings.length > 0) {
      return fail(
        `Push blocked: secret scan found ${findings.length} potential secret(s) in added lines: ${formatFindings(findings)}. Remove the secret or disable secretScan in ${CONFIG_FILE}.`,
        findings,
      );
    }
  }

  try {
    await git.pushBranch(root, remoteName, storyBranch);
  } catch (error) {
    return fail(`git push ${remoteName} ${storyBranch} failed: ${errorDetail(error)}`);
  }

  return { ok: true, root, remote: remoteName, branch: storyBranch, scan };
}
