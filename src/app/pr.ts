import { renderStoryPullRequestBody, validatePrNotes } from "../core/pr-body.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitHubPort } from "../ports/github.ts";
import type { GitPort } from "../ports/git.ts";
import { errorDetail } from "./errors.ts";
import {
  CONFIG_FILE,
  evidenceDirs,
  loadVerificationEvidence,
  validateRedEvidence,
  type EvidenceGate,
} from "./evidence-gate.ts";
import { resolveGitHubRepository } from "./github-remote.ts";
import { loadActiveStoryGate } from "./story-gate.ts";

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

function fail(message: string): PrFailure {
  return { ok: false, message };
}

export async function openStoryPullRequest(
  deps: PrDeps,
  cwd: string,
  notes: string,
): Promise<PrResult> {
  const { git, github } = deps;

  const validatedNotes = validatePrNotes(notes);
  if (!validatedNotes.ok) {
    return fail(`Cannot open a pull request: invalid notes: ${validatedNotes.error}`);
  }

  const loaded = await loadActiveStoryGate(deps, cwd, {
    command: "loomcode pr",
    action: "open a pull request",
    beforeReleaseRun: "opening a pull request",
    beforeCleanTree: "opening a pull request",
    requireReleaseBranch: true,
    missingHeadMessage: "Cannot resolve HEAD commit to bind verification evidence.",
    missingChecksMessage:
      `Cannot open a pull request: no checks are configured in ${CONFIG_FILE}. ` +
      "Record confirmed checks before opening a pull request.",
  });
  if (!loaded.ok) return loaded;

  const { root, story, releaseBranch, headSha, config, configHash } = loaded;
  const storyBranch = story.branch;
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
