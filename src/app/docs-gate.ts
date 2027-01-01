import type { LoomCodeConfig } from "../core/config.ts";
import { isDocsBranchName } from "../core/docs-change.ts";
import { findActiveReleaseBranch } from "../core/version.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort, GitRemote } from "../ports/git.ts";
import { errorDetail } from "./errors.ts";
import { resolveGitHubRepository } from "./github-remote.ts";
import {
  loadProjectConfig,
  requireCleanTree,
  resolveHeadCommit,
  type GateFailure,
} from "./story-gate.ts";
import { readState } from "./state-file.ts";

export interface DocsGateDeps {
  fs: FsPort;
  git: GitPort;
}

export interface DocsGateOptions {
  command: string;
  action: string;
  beforeCleanTree: string;
}

export interface DocsGate {
  ok: true;
  root: string;
  branch: string;
  headSha: string;
  remote: GitRemote;
  repository: string;
  baseBranch: string;
  baseRef: string;
  config: LoomCodeConfig;
  configRaw: string;
  configHash: string;
}

export type DocsGateResult = DocsGate | GateFailure;

function fail(message: string): GateFailure {
  return { ok: false, message };
}

export async function loadDocsGate(
  deps: DocsGateDeps,
  cwd: string,
  options: DocsGateOptions,
): Promise<DocsGateResult> {
  const { fs, git } = deps;

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      `Not a Git repository (or any parent directory). Run ${options.command} inside the target repository.`,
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
  if (state.activeStory !== null) {
    return fail(
      `Story ${state.activeStory.id} is already in progress on ${state.activeStory.branch}; finish or abort it before ${options.action}.`,
    );
  }
  if (state.releaseRun?.status === "in-progress") {
    return fail(
      `An incomplete release run is recorded in .loomcode/state.json; finish or recover the release before ${options.action}.`,
    );
  }

  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return fail(`Cannot ${options.action} on a detached HEAD; check out a docs/* branch first.`);
  }
  if (!isDocsBranchName(branch)) {
    return fail(
      `No active story is recorded in .loomcode/state.json and current branch '${branch}' is not a docs/* branch; start a story with /loomcode:story first or switch to a docs/* branch.`,
    );
  }

  const clean = await requireCleanTree(
    git,
    root,
    `Working tree has uncommitted changes; commit or stash them before ${options.beforeCleanTree}.`,
  );
  if (!clean.ok) return clean;

  const head = await resolveHeadCommit(git, root);
  if (!head.ok) return head;

  const loaded = await loadProjectConfig(fs, root, `Cannot ${options.action}`);
  if (!loaded.ok) return loaded;

  let remotes;
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return fail(`Cannot read Git remotes: ${errorDetail(error)}`);
  }
  const resolved = resolveGitHubRepository(remotes);
  if (!resolved.ok) {
    return fail(resolved.message);
  }
  const remote = resolved.remote;
  const repository = resolved.repository;

  try {
    await git.fetchRemote(root, remote.name);
  } catch (error) {
    return fail(`Failed to fetch ${remote.name} before ${options.action}: ${errorDetail(error)}`);
  }

  let branchNames: string[];
  try {
    branchNames = await git.getBranchNames(root, remote.name);
  } catch (error) {
    return fail(`Cannot list branches for ${remote.name}: ${errorDetail(error)}`);
  }
  const activeRelease = findActiveReleaseBranch(branchNames);
  if (!activeRelease.ok) {
    return fail(activeRelease.error);
  }
  const baseBranch = activeRelease.branch ?? "main";
  const baseRef = `refs/remotes/${remote.name}/${baseBranch}`;

  let baseSha: string | null;
  try {
    baseSha = await git.resolveRef(root, baseRef);
  } catch (error) {
    return fail(
      `Cannot resolve base branch '${baseBranch}' on ${remote.name}: ${errorDetail(error)}`,
    );
  }
  if (baseSha === null) {
    return fail(`Base branch '${baseBranch}' does not exist on ${remote.name}.`);
  }

  return {
    ok: true,
    root,
    branch,
    headSha: head.sha,
    remote,
    repository,
    baseBranch,
    baseRef,
    config: loaded.config,
    configRaw: loaded.raw,
    configHash: loaded.hash,
  };
}
