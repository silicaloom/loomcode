import { hashConfig, parseConfig, type LoomCodeConfig } from "../core/config.ts";
import type { LoomCodeState } from "../core/state.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";
import { errorDetail } from "./errors.ts";
import { CONFIG_FILE } from "./evidence-gate.ts";
import { readRequiredFile, readState } from "./state-file.ts";

export interface StoryGateDeps {
  fs: FsPort;
  git: GitPort;
}

export interface GateFailure {
  ok: false;
  message: string;
}

export interface ActiveStoryGateOptions {
  command: string;
  action: string;
  beforeReleaseRun: string;
  beforeCleanTree: string;
  requireReleaseBranch?: boolean;
  missingHeadMessage?: string;
  missingChecksMessage?: string;
  configReadErrorPrefix?: string;
}

export interface ActiveStoryGate<THead extends string | null = string | null> {
  ok: true;
  root: string;
  state: LoomCodeState;
  story: NonNullable<LoomCodeState["activeStory"]>;
  releaseBranch: string | null;
  headSha: THead;
  config: LoomCodeConfig;
  configRaw: string;
  configHash: string;
}

function fail(message: string): GateFailure {
  return { ok: false, message };
}

export async function requireStoryBranch(
  git: GitPort,
  root: string,
  storyBranch: string,
  action: string,
): Promise<{ ok: true } | GateFailure> {
  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return fail(`Cannot ${action} on a detached HEAD; check out the active story branch first.`);
  }
  if (branch !== storyBranch) {
    return fail(`Current branch '${branch}' is not the active story branch '${storyBranch}'.`);
  }
  return { ok: true };
}

export async function requireCleanTree(
  git: GitPort,
  root: string,
  failureMessage: string,
): Promise<{ ok: true } | GateFailure> {
  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return fail(`Cannot check working tree status: ${errorDetail(error)}`);
  }
  if (!clean) {
    return fail(failureMessage);
  }
  return { ok: true };
}

export async function resolveHeadCommit(
  git: GitPort,
  root: string,
  options: { stage?: string; missingMessage?: string } = {},
): Promise<{ ok: true; sha: string } | GateFailure> {
  const stage = options.stage ?? "";
  const context = stage.length > 0 ? ` ${stage}` : "";
  let sha: string | null;
  try {
    sha = await git.resolveRef(root, "HEAD");
  } catch (error) {
    return fail(`Cannot resolve HEAD${context}: ${errorDetail(error)}`);
  }
  if (sha === null) {
    return fail(
      stage.length > 0
        ? `Cannot resolve HEAD${context}.`
        : (options.missingMessage ?? "Cannot resolve HEAD commit."),
    );
  }
  return { ok: true, sha };
}

export async function loadProjectConfig(
  fs: FsPort,
  root: string,
  context: string,
  readErrorPrefix = "Cannot read",
): Promise<{ ok: true; config: LoomCodeConfig; raw: string; hash: string } | GateFailure> {
  let raw: string;
  try {
    const loaded = await readRequiredFile(fs, root, CONFIG_FILE, context);
    if (!loaded.ok) return fail(loaded.message);
    raw = loaded.content;
  } catch (error) {
    return fail(`${readErrorPrefix} ${CONFIG_FILE}: ${errorDetail(error)}`);
  }
  const parsed = parseConfig(raw);
  if (!parsed.ok) {
    return fail(`${context}: invalid ${CONFIG_FILE}: ${parsed.error}`);
  }
  return { ok: true, config: parsed.config, raw, hash: hashConfig(raw) };
}

export async function loadActiveStoryGate(
  deps: StoryGateDeps,
  cwd: string,
  options: ActiveStoryGateOptions & { missingHeadMessage: string; requireReleaseBranch: true },
): Promise<(ActiveStoryGate<string> & { releaseBranch: string }) | GateFailure>;
export async function loadActiveStoryGate(
  deps: StoryGateDeps,
  cwd: string,
  options: ActiveStoryGateOptions & { missingHeadMessage: string },
): Promise<ActiveStoryGate<string> | GateFailure>;
export async function loadActiveStoryGate(
  deps: StoryGateDeps,
  cwd: string,
  options: ActiveStoryGateOptions,
): Promise<ActiveStoryGate | GateFailure>;
export async function loadActiveStoryGate(
  deps: StoryGateDeps,
  cwd: string,
  options: ActiveStoryGateOptions,
): Promise<ActiveStoryGate | GateFailure> {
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
  if (state.activeStory === null) {
    return fail(
      "No active story is recorded in .loomcode/state.json; start a story with /loomcode:story first.",
    );
  }
  if (state.releaseRun?.status === "in-progress") {
    return fail(
      `An incomplete release run is recorded in .loomcode/state.json; finish or recover the release before ${options.beforeReleaseRun}.`,
    );
  }
  if (options.requireReleaseBranch && state.releaseBranch === null) {
    return fail(`Cannot ${options.action}: no release branch is recorded in .loomcode/state.json.`);
  }
  const story = state.activeStory;

  const branch = await requireStoryBranch(git, root, story.branch, options.action);
  if (!branch.ok) return branch;

  const clean = await requireCleanTree(
    git,
    root,
    `Working tree has uncommitted changes; commit or stash them before ${options.beforeCleanTree}.`,
  );
  if (!clean.ok) return clean;

  let headSha: string | null = null;
  if (options.missingHeadMessage !== undefined) {
    const head = await resolveHeadCommit(git, root, {
      missingMessage: options.missingHeadMessage,
    });
    if (!head.ok) return head;
    headSha = head.sha;
  }

  const loaded = await loadProjectConfig(
    fs,
    root,
    `Cannot ${options.action}`,
    options.configReadErrorPrefix,
  );
  if (!loaded.ok) return loaded;
  if (options.missingChecksMessage !== undefined && loaded.config.checks.length === 0) {
    return fail(options.missingChecksMessage);
  }

  return {
    ok: true,
    root,
    state,
    story,
    releaseBranch: state.releaseBranch,
    headSha,
    config: loaded.config,
    configRaw: loaded.raw,
    configHash: loaded.hash,
  };
}
