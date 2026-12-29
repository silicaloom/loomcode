import { parseConfig, type LoomCodeConfig } from "../core/config.ts";
import {
  completedStoryIds,
  createEmptyState,
  parseBacklog,
  parseState,
  selectCompletionBaseTag,
  selectNextStory,
  serializeState,
  storyTaskBranchName,
  type BacklogStory,
  type LoomCodeState,
} from "../core/state.ts";
import {
  isVersionTag,
  parseReleaseBranch,
  releaseBranchFor,
  validateNextVersion,
} from "../core/version.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort, GitTag } from "../ports/git.ts";
import { checkApproval } from "./approve.ts";
import { selectGitHubRemote } from "./github-remote.ts";

export interface StoryDeps {
  fs: FsPort;
  git: GitPort;
}

export interface StoryOptions {
  version?: string;
}

export interface StoryStarted {
  ok: true;
  status: "started";
  root: string;
  remote: string;
  releaseBranch: string;
  releaseBranchCreated: boolean;
  clearedCompletedReleaseRun: boolean;
  story: BacklogStory;
  branch: string;
}

export interface StoryAllComplete {
  ok: true;
  status: "all-complete";
  root: string;
  releaseBranch: string;
  completedStoryIds: number[];
}

export interface StoryFailure {
  ok: false;
  message: string;
}

export type StoryResult = StoryStarted | StoryAllComplete | StoryFailure;

interface TargetInputs {
  config: LoomCodeConfig;
  stories: BacklogStory[];
}

interface NextStoryResult {
  nextStory: BacklogStory | null;
  completedStoryIds: number[];
}

const CONFIG_FILE = "loomcode.config.json";
const BACKLOG_FILE = "docs/backlog.md";
const STATE_DIR = ".loomcode";
const STATE_FILE = ".loomcode/state.json";
const MAIN_BRANCH = "main";

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string): StoryFailure {
  return { ok: false, message };
}

async function readRequiredFile(
  fs: FsPort,
  root: string,
  relativePath: string,
  context: string,
): Promise<{ ok: true; content: string } | StoryFailure> {
  const segments = relativePath.split("/");
  let prefix = root;
  for (const segment of segments.slice(0, -1)) {
    prefix = `${prefix}/${segment}`;
    const kind = await fs.entryKind(prefix);
    if (kind === "missing") {
      return fail(`${context}: missing required file ${relativePath}.`);
    }
    if (kind !== "directory") {
      return fail(
        `${context}: ${relativePath} must be a regular file (found ${kind} in directory component).`,
      );
    }
  }
  const path = `${root}/${relativePath}`;
  const kind = await fs.entryKind(path);
  if (kind === "missing") {
    return fail(`${context}: missing required file ${relativePath}.`);
  }
  if (kind !== "file") {
    return fail(`${context}: ${relativePath} must be a regular file (found ${kind}).`);
  }
  return { ok: true, content: await fs.readFile(path) };
}

async function readState(
  fs: FsPort,
  root: string,
): Promise<{ ok: true; state: LoomCodeState } | StoryFailure> {
  const dirKind = await fs.entryKind(`${root}/${STATE_DIR}`);
  if (dirKind === "missing") {
    return { ok: true, state: createEmptyState() };
  }
  if (dirKind !== "directory") {
    return fail(`Invalid ${STATE_DIR}: expected a directory but found ${dirKind}.`);
  }
  const path = `${root}/${STATE_FILE}`;
  const fileKind = await fs.entryKind(path);
  if (fileKind === "missing") {
    return { ok: true, state: createEmptyState() };
  }
  if (fileKind !== "file") {
    return fail(`Invalid ${STATE_FILE}: expected a regular file but found ${fileKind}.`);
  }
  const parsed = parseState(await fs.readFile(path));
  if (!parsed.ok) {
    return fail(`Invalid ${STATE_FILE}: ${parsed.error}`);
  }
  return { ok: true, state: parsed.state };
}

async function writeState(
  fs: FsPort,
  root: string,
  state: LoomCodeState,
): Promise<{ ok: true } | StoryFailure> {
  const dirPath = `${root}/${STATE_DIR}`;
  try {
    const dirKind = await fs.entryKind(dirPath);
    if (dirKind === "missing") {
      await fs.mkdir(dirPath);
    } else if (dirKind !== "directory") {
      return fail(`Invalid ${STATE_DIR}: expected a directory but found ${dirKind}.`);
    }
    await fs.writeFile(`${root}/${STATE_FILE}`, serializeState(state));
  } catch (error) {
    return fail(`Failed to write ${STATE_FILE}: ${errorDetail(error)}`);
  }
  return { ok: true };
}

async function loadTargetInputs(
  deps: StoryDeps,
  root: string,
): Promise<{ ok: true; inputs: TargetInputs } | StoryFailure> {
  const { fs } = deps;

  let config: LoomCodeConfig;
  try {
    const loadedConfig = await readRequiredFile(fs, root, CONFIG_FILE, "Cannot start story");
    if (!loadedConfig.ok) return loadedConfig;
    const parsedConfig = parseConfig(loadedConfig.content);
    if (!parsedConfig.ok) {
      return fail(`Cannot start story: invalid ${CONFIG_FILE}: ${parsedConfig.error}`);
    }
    config = parsedConfig.config;
  } catch (error) {
    return fail(`Cannot read ${CONFIG_FILE}: ${errorDetail(error)}`);
  }

  let approval;
  try {
    approval = await checkApproval(deps, root);
  } catch (error) {
    return fail(`Cannot check approval: ${errorDetail(error)}`);
  }
  if (!approval.ok) {
    return fail(approval.message);
  }
  if (approval.status !== "approved") {
    const drifted = approval.drifted.length > 0 ? ` (drifted: ${approval.drifted.join(", ")})` : "";
    return fail(
      `Approval is ${approval.status}${drifted}; run /loomcode:approve before starting a story.`,
    );
  }

  let backlogContent: string;
  try {
    const loadedBacklog = await readRequiredFile(
      fs,
      root,
      BACKLOG_FILE,
      `Cannot parse ${BACKLOG_FILE}`,
    );
    if (!loadedBacklog.ok) return loadedBacklog;
    backlogContent = loadedBacklog.content;
  } catch (error) {
    return fail(`Cannot read ${BACKLOG_FILE}: ${errorDetail(error)}`);
  }
  const parsedBacklog = parseBacklog(backlogContent);
  if (!parsedBacklog.ok) {
    return fail(`Cannot parse ${BACKLOG_FILE}: ${parsedBacklog.error}`);
  }
  return { ok: true, inputs: { config, stories: parsedBacklog.stories } };
}

async function findNextStory(
  git: GitPort,
  root: string,
  releaseHead: string,
  tags: GitTag[],
  stories: BacklogStory[],
  versionTagNames: string[],
): Promise<{ ok: true; result: NextStoryResult } | StoryFailure> {
  const tagCommits = new Map(tags.map((tag) => [tag.name, tag.commit]));
  const reachableVersionTags: string[] = [];
  for (const tag of tags) {
    if (!isVersionTag(tag.name)) continue;
    if (tag.commit === releaseHead) {
      reachableVersionTags.push(tag.name);
      continue;
    }
    let reachable: boolean;
    try {
      reachable = await git.isAncestor(root, tag.commit, releaseHead);
    } catch (error) {
      return fail(`Cannot check whether tag ${tag.name} is reachable: ${errorDetail(error)}`);
    }
    if (reachable) {
      reachableVersionTags.push(tag.name);
    }
  }
  const baseSelection = selectCompletionBaseTag(versionTagNames, reachableVersionTags);
  if (!baseSelection.ok) {
    return fail(`Cannot derive story progress: ${baseSelection.error}`);
  }
  const baseCommit =
    baseSelection.baseTag === null ? undefined : tagCommits.get(baseSelection.baseTag);
  if (baseSelection.baseTag !== null && baseCommit === undefined) {
    return fail(`Cannot resolve commit for tag ${baseSelection.baseTag}.`);
  }

  let commits;
  try {
    commits = await git.getFirstParentCommits(root, releaseHead, baseCommit);
  } catch (error) {
    return fail(`Cannot derive story progress from Git history: ${errorDetail(error)}`);
  }
  const completed = completedStoryIds(commits);
  if (!completed.ok) {
    return fail(`Cannot derive story progress from Git history: ${completed.error}`);
  }
  const nextStory = selectNextStory(stories, completed.completedIds);
  return {
    ok: true,
    result: { nextStory, completedStoryIds: completed.completedIds },
  };
}

async function restorePreviousBranch(
  git: GitPort,
  root: string,
  previousBranch: string,
  currentBranch: string,
): Promise<string | null> {
  if (currentBranch === previousBranch) {
    return null;
  }
  try {
    await git.switchBranch(root, previousBranch);
    return null;
  } catch (error) {
    return errorDetail(error);
  }
}

async function failAfterRestore(
  git: GitPort,
  root: string,
  previousBranch: string,
  currentBranch: string,
  message: string,
): Promise<StoryFailure> {
  const restoreError = await restorePreviousBranch(git, root, previousBranch, currentBranch);
  return fail(
    restoreError === null
      ? message
      : `${message} Restoring ${previousBranch} failed: ${restoreError}.`,
  );
}

async function deleteLocalBranchNote(git: GitPort, root: string, branch: string): Promise<string> {
  try {
    await git.deleteLocalBranch(root, branch);
    return "";
  } catch (error) {
    return ` Cleanup of local ${branch} also failed: ${errorDetail(error)}.`;
  }
}

async function deleteRemoteBranchNote(
  git: GitPort,
  root: string,
  remoteName: string,
  branch: string,
): Promise<string> {
  try {
    await git.deleteRemoteBranch(root, remoteName, branch);
    return "";
  } catch (error) {
    return ` Cleanup of remote ${remoteName}/${branch} also failed: ${errorDetail(error)}.`;
  }
}

async function cleanupNewReleaseBranch(
  git: GitPort,
  root: string,
  remoteName: string,
  branch: string,
): Promise<string> {
  const localNote = await deleteLocalBranchNote(git, root, branch);
  const remoteNote = await deleteRemoteBranchNote(git, root, remoteName, branch);
  return `${localNote}${remoteNote}`;
}

async function rollbackTaskBranch(
  git: GitPort,
  root: string,
  previousBranch: string,
  taskBranch: string,
): Promise<string | null> {
  try {
    await git.switchBranch(root, previousBranch);
    await git.deleteLocalBranch(root, taskBranch);
    return null;
  } catch (error) {
    return errorDetail(error);
  }
}

async function checkTaskBranchAvailable(
  git: GitPort,
  root: string,
  remoteName: string,
  taskBranch: string,
  storyId: number,
): Promise<StoryFailure | null> {
  let localTask: string | null;
  let remoteTask: string | null;
  try {
    localTask = await git.resolveRef(root, `refs/heads/${taskBranch}`);
    remoteTask = await git.resolveRef(root, `refs/remotes/${remoteName}/${taskBranch}`);
  } catch (error) {
    return fail(`Cannot check whether branch ${taskBranch} exists: ${errorDetail(error)}`);
  }
  if (localTask !== null || remoteTask !== null) {
    return fail(
      `Branch ${taskBranch} already exists; finish or delete it before starting story ${storyId}.`,
    );
  }
  return null;
}

function resolveNewCycleVersion(
  options: StoryOptions,
  config: LoomCodeConfig,
  versionTagNames: string[],
): { ok: true; version: string } | StoryFailure {
  if (versionTagNames.length === 0) {
    const version = config.initialVersion;
    if (options.version !== undefined && options.version !== version) {
      return fail(
        `No release version tags exist yet; the first release cycle uses initialVersion ${version}. Omit --version or pass ${version}.`,
      );
    }
    return { ok: true, version };
  }
  if (options.version === undefined) {
    return fail(
      `Version tags exist (${[...versionTagNames].sort().join(", ")}); provide the next release version with --version vX.Y.Z.`,
    );
  }
  const validated = validateNextVersion(options.version, versionTagNames);
  if (!validated.ok) {
    return fail(validated.error);
  }
  return { ok: true, version: validated.version };
}

export async function startStory(
  deps: StoryDeps,
  cwd: string,
  options: StoryOptions = {},
): Promise<StoryResult> {
  const { fs, git } = deps;

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      "Not a Git repository (or any parent directory). Run /loomcode:story inside a Git repository.",
    );
  }

  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return fail(`Cannot check working tree status: ${errorDetail(error)}`);
  }
  if (!clean) {
    return fail(
      "Working tree has uncommitted changes; commit or stash them before starting a story.",
    );
  }

  let previousBranch: string | null;
  try {
    previousBranch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (previousBranch === null) {
    return fail("Cannot start a story on a detached HEAD; check out a branch first.");
  }

  let state: LoomCodeState;
  try {
    const loadedState = await readState(fs, root);
    if (!loadedState.ok) return loadedState;
    state = loadedState.state;
  } catch (error) {
    return fail(`Cannot read ${STATE_FILE}: ${errorDetail(error)}`);
  }
  if (state.activeStory !== null) {
    return fail(
      `Story ${state.activeStory.id} is already in progress on ${state.activeStory.branch}; finish it before starting another story.`,
    );
  }
  if (state.releaseRun?.status === "in-progress") {
    return fail(
      "An incomplete release run is recorded in .loomcode/state.json; finish or recover the release before starting a story.",
    );
  }

  let remotes;
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return fail(`Cannot read Git remotes: ${errorDetail(error)}`);
  }
  const selectedRemote = selectGitHubRemote(remotes);
  if (!selectedRemote.ok) {
    return selectedRemote;
  }
  const remoteName = selectedRemote.remote.name;

  try {
    await git.fetchRemote(root, remoteName);
  } catch (error) {
    return fail(`Failed to fetch ${remoteName} before starting a story: ${errorDetail(error)}`);
  }

  let branchNames: string[];
  try {
    branchNames = await git.getBranchNames(root, remoteName);
  } catch (error) {
    return fail(`Cannot list branches for ${remoteName}: ${errorDetail(error)}`);
  }
  const releaseBranches = [
    ...new Set(branchNames.filter((name) => parseReleaseBranch(name) !== null)),
  ].sort();
  if (releaseBranches.length > 1) {
    return fail(
      `Multiple release branches exist (${releaseBranches.join(", ")}); cannot determine the active release branch.`,
    );
  }

  let tags: GitTag[];
  try {
    tags = await git.getRemoteTags(root, remoteName);
  } catch (error) {
    return fail(`Cannot read Git tags from ${remoteName}: ${errorDetail(error)}`);
  }
  const versionTagNames = tags.map((tag) => tag.name).filter((name) => isVersionTag(name));

  if (releaseBranches.length === 0) {
    try {
      await git.syncBranchFromRemote(root, remoteName, MAIN_BRANCH);
    } catch (error) {
      return fail(`Cannot sync ${MAIN_BRANCH} with ${remoteName}: ${errorDetail(error)}`);
    }

    let currentBranch = previousBranch;
    if (previousBranch !== MAIN_BRANCH) {
      try {
        await git.switchBranch(root, MAIN_BRANCH);
      } catch (error) {
        return fail(`Cannot switch to ${MAIN_BRANCH}: ${errorDetail(error)}`);
      }
      currentBranch = MAIN_BRANCH;
    }

    const loaded = await loadTargetInputs(deps, root);
    if (!loaded.ok) {
      return failAfterRestore(git, root, previousBranch, currentBranch, loaded.message);
    }
    const selectedVersion = resolveNewCycleVersion(options, loaded.inputs.config, versionTagNames);
    if (!selectedVersion.ok) {
      return failAfterRestore(git, root, previousBranch, currentBranch, selectedVersion.message);
    }
    const releaseBranch = releaseBranchFor(selectedVersion.version);

    let releaseHead: string | null;
    try {
      releaseHead = await git.resolveRef(root, `refs/heads/${MAIN_BRANCH}`);
    } catch (error) {
      return failAfterRestore(
        git,
        root,
        previousBranch,
        currentBranch,
        `Cannot resolve ${MAIN_BRANCH}: ${errorDetail(error)}`,
      );
    }
    if (releaseHead === null) {
      return failAfterRestore(
        git,
        root,
        previousBranch,
        currentBranch,
        `Cannot resolve ${MAIN_BRANCH}.`,
      );
    }

    const derived = await findNextStory(
      git,
      root,
      releaseHead,
      tags,
      loaded.inputs.stories,
      versionTagNames,
    );
    if (!derived.ok) {
      return failAfterRestore(git, root, previousBranch, currentBranch, derived.message);
    }
    if (derived.result.nextStory === null) {
      const restoreError = await restorePreviousBranch(git, root, previousBranch, currentBranch);
      if (restoreError !== null) {
        return fail(
          `All backlog stories are complete on ${releaseBranch}, but restoring ${previousBranch} failed: ${restoreError}.`,
        );
      }
      return {
        ok: true,
        status: "all-complete",
        root,
        releaseBranch,
        completedStoryIds: derived.result.completedStoryIds,
      };
    }

    const nextStory = derived.result.nextStory;
    const taskBranch = storyTaskBranchName(nextStory);
    const collision = await checkTaskBranchAvailable(
      git,
      root,
      remoteName,
      taskBranch,
      nextStory.id,
    );
    if (collision !== null) {
      return failAfterRestore(git, root, previousBranch, currentBranch, collision.message);
    }

    try {
      await git.createLocalBranch(root, releaseBranch, MAIN_BRANCH);
    } catch (error) {
      return failAfterRestore(
        git,
        root,
        previousBranch,
        currentBranch,
        `Cannot create release branch ${releaseBranch}: ${errorDetail(error)}`,
      );
    }
    try {
      await git.pushBranch(root, remoteName, releaseBranch);
    } catch (error) {
      const cleanupNote = await deleteLocalBranchNote(git, root, releaseBranch);
      return failAfterRestore(
        git,
        root,
        previousBranch,
        currentBranch,
        `Failed to push release branch ${releaseBranch} to ${remoteName}: ${errorDetail(error)}.${cleanupNote}`,
      );
    }
    try {
      await git.createAndSwitchBranch(root, taskBranch, releaseBranch);
    } catch (error) {
      const cleanupNote = await cleanupNewReleaseBranch(git, root, remoteName, releaseBranch);
      return failAfterRestore(
        git,
        root,
        previousBranch,
        currentBranch,
        `Cannot create task branch ${taskBranch}: ${errorDetail(error)}.${cleanupNote}`,
      );
    }

    const clearedCompletedReleaseRun = state.releaseRun?.status === "completed";
    const nextState: LoomCodeState = {
      schemaVersion: 1,
      releaseBranch,
      activeStory: {
        id: nextStory.id,
        title: nextStory.title,
        type: nextStory.type,
        branch: taskBranch,
      },
      releaseRun: null,
    };
    const written = await writeState(fs, root, nextState);
    if (!written.ok) {
      const rollbackError = await rollbackTaskBranch(git, root, previousBranch, taskBranch);
      const rollbackNote =
        rollbackError === null ? "" : ` Rollback of ${taskBranch} failed: ${rollbackError}.`;
      const cleanupNote = await cleanupNewReleaseBranch(git, root, remoteName, releaseBranch);
      return fail(`${written.message}${rollbackNote}${cleanupNote}`);
    }

    return {
      ok: true,
      status: "started",
      root,
      remote: remoteName,
      releaseBranch,
      releaseBranchCreated: true,
      clearedCompletedReleaseRun,
      story: nextStory,
      branch: taskBranch,
    };
  }

  const releaseBranch = releaseBranches[0] as string;
  if (options.version !== undefined) {
    if (!isVersionTag(options.version)) {
      return fail(`Invalid release version '${options.version}': expected vX.Y.Z.`);
    }
    const activeVersion = parseReleaseBranch(releaseBranch);
    if (releaseBranch !== releaseBranchFor(options.version)) {
      return fail(
        `Active release branch is ${releaseBranch}; --version ${options.version} does not match. Omit --version or pass ${activeVersion}.`,
      );
    }
  }
  try {
    await git.syncBranchFromRemote(root, remoteName, releaseBranch);
  } catch (error) {
    return fail(`Cannot sync ${releaseBranch} with ${remoteName}: ${errorDetail(error)}`);
  }

  let currentBranch = previousBranch;
  if (previousBranch !== releaseBranch) {
    try {
      await git.switchBranch(root, releaseBranch);
    } catch (error) {
      return fail(`Cannot switch to ${releaseBranch}: ${errorDetail(error)}`);
    }
    currentBranch = releaseBranch;
  }

  const loaded = await loadTargetInputs(deps, root);
  if (!loaded.ok) {
    return failAfterRestore(git, root, previousBranch, currentBranch, loaded.message);
  }

  let releaseHead: string | null;
  try {
    releaseHead = await git.resolveRef(root, `refs/heads/${releaseBranch}`);
  } catch (error) {
    return failAfterRestore(
      git,
      root,
      previousBranch,
      currentBranch,
      `Cannot resolve release branch ${releaseBranch}: ${errorDetail(error)}`,
    );
  }
  if (releaseHead === null) {
    return failAfterRestore(
      git,
      root,
      previousBranch,
      currentBranch,
      `Cannot resolve release branch ${releaseBranch}.`,
    );
  }

  const derived = await findNextStory(
    git,
    root,
    releaseHead,
    tags,
    loaded.inputs.stories,
    versionTagNames,
  );
  if (!derived.ok) {
    return failAfterRestore(git, root, previousBranch, currentBranch, derived.message);
  }
  if (derived.result.nextStory === null) {
    const restoreError = await restorePreviousBranch(git, root, previousBranch, currentBranch);
    if (restoreError !== null) {
      return fail(
        `All backlog stories are complete on ${releaseBranch}, but restoring ${previousBranch} failed: ${restoreError}.`,
      );
    }
    return {
      ok: true,
      status: "all-complete",
      root,
      releaseBranch,
      completedStoryIds: derived.result.completedStoryIds,
    };
  }

  const nextStory = derived.result.nextStory;
  const taskBranch = storyTaskBranchName(nextStory);
  const collision = await checkTaskBranchAvailable(git, root, remoteName, taskBranch, nextStory.id);
  if (collision !== null) {
    return failAfterRestore(git, root, previousBranch, currentBranch, collision.message);
  }

  try {
    await git.createAndSwitchBranch(root, taskBranch, releaseBranch);
  } catch (error) {
    return failAfterRestore(
      git,
      root,
      previousBranch,
      currentBranch,
      `Cannot create task branch ${taskBranch}: ${errorDetail(error)}`,
    );
  }

  const clearedCompletedReleaseRun = state.releaseRun?.status === "completed";
  const nextState: LoomCodeState = {
    schemaVersion: 1,
    releaseBranch,
    activeStory: {
      id: nextStory.id,
      title: nextStory.title,
      type: nextStory.type,
      branch: taskBranch,
    },
    releaseRun: null,
  };
  const written = await writeState(fs, root, nextState);
  if (!written.ok) {
    const rollbackError = await rollbackTaskBranch(git, root, previousBranch, taskBranch);
    const rollbackNote =
      rollbackError === null ? "" : ` Rollback of ${taskBranch} failed: ${rollbackError}.`;
    return fail(`${written.message}${rollbackNote}`);
  }

  return {
    ok: true,
    status: "started",
    root,
    remote: remoteName,
    releaseBranch,
    releaseBranchCreated: false,
    clearedCompletedReleaseRun,
    story: nextStory,
    branch: taskBranch,
  };
}
