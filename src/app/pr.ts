import { hashConfig, parseConfig, type LoomCodeConfig } from "../core/config.ts";
import { renderStoryPullRequestBody, validatePrNotes } from "../core/pr-body.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitHubPort } from "../ports/github.ts";
import type { GitPort } from "../ports/git.ts";
import {
  CONFIG_FILE,
  evidenceDirs,
  loadVerificationEvidence,
  validateRedEvidence,
  type EvidenceGate,
} from "./evidence-gate.ts";
import { resolveGitHubRepository } from "./github-remote.ts";
import { readRequiredFile, readState } from "./state-file.ts";

export interface PrDeps {
  fs: FsPort;
  git: GitPort;
  github: GitHubPort;
}

export interface PrSuccess {
  ok: true;
  root: string;
  action: "created" | "updated";
  number: number;
  url: string;
  repository: string;
  remote: string;
  head: string;
  base: string;
  title: string;
  commit: string;
  configHash: string;
}

export interface PrFailure {
  ok: false;
  message: string;
}

export type PrResult = PrSuccess | PrFailure;

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string): PrFailure {
  return { ok: false, message };
}

export async function openStoryPullRequest(
  deps: PrDeps,
  cwd: string,
  notes: string,
): Promise<PrResult> {
  const { fs, git, github } = deps;

  const validatedNotes = validatePrNotes(notes);
  if (!validatedNotes.ok) {
    return fail(`Cannot open a pull request: invalid notes: ${validatedNotes.error}`);
  }

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      "Not a Git repository (or any parent directory). Run loomcode pr inside the target repository.",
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
      "An incomplete release run is recorded in .loomcode/state.json; finish or recover the release before opening a pull request.",
    );
  }
  if (state.releaseBranch === null) {
    return fail(
      "Cannot open a pull request: no release branch is recorded in .loomcode/state.json.",
    );
  }
  const releaseBranch = state.releaseBranch;
  const story = state.activeStory;
  const storyBranch = story.branch;

  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return fail(
      "Cannot open a pull request on a detached HEAD; check out the active story branch first.",
    );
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
      "Working tree has uncommitted changes; commit or stash them before opening a pull request.",
    );
  }

  let headSha: string | null;
  try {
    headSha = await git.resolveRef(root, "HEAD");
  } catch (error) {
    return fail(`Cannot resolve HEAD: ${errorDetail(error)}`);
  }
  if (headSha === null) {
    return fail("Cannot resolve HEAD commit to bind verification evidence.");
  }

  let rawConfig: string;
  try {
    const loaded = await readRequiredFile(fs, root, CONFIG_FILE, "Cannot open a pull request");
    if (!loaded.ok) return fail(loaded.message);
    rawConfig = loaded.content;
  } catch (error) {
    return fail(`Cannot read ${CONFIG_FILE}: ${errorDetail(error)}`);
  }
  const parsedConfig = parseConfig(rawConfig);
  if (!parsedConfig.ok) {
    return fail(`Cannot open a pull request: invalid ${CONFIG_FILE}: ${parsedConfig.error}`);
  }
  const config: LoomCodeConfig = parsedConfig.config;
  if (config.checks.length === 0) {
    return fail(
      `Cannot open a pull request: no checks are configured in ${CONFIG_FILE}. ` +
        "Record confirmed checks before opening a pull request.",
    );
  }
  const configHash = hashConfig(rawConfig);
  const gate: EvidenceGate = {
    root,
    storyId: story.id,
    headSha,
    configHash,
    config,
    dirs: evidenceDirs(root, story.id),
  };

  const verification = await loadVerificationEvidence(deps, gate);
  if (!verification.ok) {
    return fail(verification.message);
  }

  if (story.type === "behavior") {
    const redError = await validateRedEvidence(deps, gate);
    if (redError !== null) {
      return fail(redError);
    }
  }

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

  let remoteSha: string | null;
  try {
    remoteSha = await git.getRemoteBranchSha(root, remote.name, storyBranch);
  } catch (error) {
    return fail(
      `Cannot check the remote branch tip for ${remote.name}/${storyBranch}: ${errorDetail(error)}`,
    );
  }
  if (remoteSha === null) {
    return fail(
      `Remote branch '${remote.name}/${storyBranch}' does not exist; push the story branch with loomcode push before opening a pull request.`,
    );
  }
  if (remoteSha !== headSha) {
    return fail(
      `Remote branch '${remote.name}/${storyBranch}' tip ${remoteSha} is not the verified commit ${headSha}; run loomcode push before opening a pull request.`,
    );
  }

  const title = `Story ${story.id}: ${story.title}`;
  let body: string;
  try {
    body = renderStoryPullRequestBody({
      notes: validatedNotes.notes,
      evidence: verification.evidence,
    });
  } catch (error) {
    return fail(`Cannot render pull request body: ${errorDetail(error)}`);
  }
  const success = (action: "created" | "updated", number: number, url: string): PrSuccess => ({
    ok: true,
    root,
    action,
    number,
    url,
    repository,
    remote: remote.name,
    head: storyBranch,
    base: releaseBranch,
    title,
    commit: headSha,
    configHash,
  });

  let existing;
  try {
    existing = await github.findOpenPullRequest(root, {
      repository,
      head: storyBranch,
      base: releaseBranch,
    });
  } catch (error) {
    return fail(`Cannot query pull requests for ${repository}: ${errorDetail(error)}`);
  }

  if (existing === null) {
    let created;
    try {
      created = await github.createPullRequest(root, {
        repository,
        head: storyBranch,
        base: releaseBranch,
        title,
        body,
      });
    } catch (error) {
      return fail(
        `Cannot create pull request for ${storyBranch} -> ${releaseBranch}: ${errorDetail(error)}`,
      );
    }
    return success("created", created.number, created.url);
  }

  try {
    await github.updatePullRequest(root, {
      repository,
      number: existing.number,
      title,
      body,
    });
  } catch (error) {
    return fail(`Cannot update pull request #${existing.number}: ${errorDetail(error)}`);
  }
  return success("updated", existing.number, existing.url);
}
