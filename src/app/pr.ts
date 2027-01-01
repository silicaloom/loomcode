import {
  approvalLockedDocsTouched,
  docsPullRequestTitle,
  renderDocsPullRequestBody,
  validateDocsOnlyChange,
} from "../core/docs-change.ts";
import { renderStoryPullRequestBody, validatePrNotes } from "../core/pr-body.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitHubPort } from "../ports/github.ts";
import type { GitPort } from "../ports/git.ts";
import { loadDocsGate } from "./docs-gate.ts";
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
import { enforceTaskProtectedDiff } from "./task-diff-guard.ts";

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

export interface DocsPrSuccess {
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
  paths: string[];
  warnings: string[];
}

export type DocsPrResult = DocsPrSuccess | PrFailure;

function fail(message: string): PrFailure {
  return { ok: false, message };
}

interface PullRequestUpsert {
  repository: string;
  head: string;
  base: string;
  title: string;
  body: string;
}

type PullRequestUpsertResult =
  { ok: true; action: "created" | "updated"; number: number; url: string } | PrFailure;

async function upsertPullRequest(
  github: GitHubPort,
  root: string,
  request: PullRequestUpsert,
): Promise<PullRequestUpsertResult> {
  let existing;
  try {
    existing = await github.findOpenPullRequest(root, {
      repository: request.repository,
      head: request.head,
      base: request.base,
    });
  } catch (error) {
    return fail(`Cannot query pull requests for ${request.repository}: ${errorDetail(error)}`);
  }

  if (existing === null) {
    let created;
    try {
      created = await github.createPullRequest(root, request);
    } catch (error) {
      return fail(
        `Cannot create pull request for ${request.head} -> ${request.base}: ${errorDetail(error)}`,
      );
    }
    return { ok: true, action: "created", number: created.number, url: created.url };
  }

  try {
    await github.updatePullRequest(root, {
      repository: request.repository,
      number: existing.number,
      title: request.title,
      body: request.body,
    });
  } catch (error) {
    return fail(`Cannot update pull request #${existing.number}: ${errorDetail(error)}`);
  }
  return { ok: true, action: "updated", number: existing.number, url: existing.url };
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

  try {
    await git.fetchRemote(root, remote.name);
  } catch (error) {
    return fail(`Failed to fetch ${remote.name}: ${errorDetail(error)}`);
  }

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

  const baseRef = `refs/remotes/${remote.name}/${releaseBranch}`;
  let baseSha: string | null;
  try {
    baseSha = await git.resolveRef(root, baseRef);
  } catch (error) {
    return fail(`Cannot resolve base branch ${releaseBranch}: ${errorDetail(error)}`);
  }
  if (baseSha === null) {
    return fail(
      `Base branch '${releaseBranch}' does not exist on ${remote.name}; fetch the release branch before opening a pull request.`,
    );
  }

  let changedPaths: string[];
  try {
    changedPaths = await git.getChangedPaths(root, baseRef, headSha);
  } catch (error) {
    return fail(`Cannot read changed paths for story ${story.id}: ${errorDetail(error)}`);
  }
  const guarded = await enforceTaskProtectedDiff(git, root, baseRef, headSha, changedPaths);
  if (!guarded.ok) {
    return fail(`Cannot open a pull request: ${guarded.message}`);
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

  const opened = await upsertPullRequest(github, root, {
    repository,
    head: storyBranch,
    base: releaseBranch,
    title,
    body,
  });
  if (!opened.ok) return opened;
  return success(opened.action, opened.number, opened.url);
}

export async function openDocsPullRequest(deps: PrDeps, cwd: string): Promise<DocsPrResult> {
  const { git, github } = deps;

  const loaded = await loadDocsGate(deps, cwd, {
    command: "loomcode pr",
    action: "open a docs pull request",
    beforeCleanTree: "opening a docs pull request",
  });
  if (!loaded.ok) return loaded;

  const { root, branch, headSha, remote, repository, baseBranch, baseRef } = loaded;

  let changedPaths: string[];
  try {
    changedPaths = await git.getChangedPaths(root, baseRef, headSha);
  } catch (error) {
    return fail(`Cannot read changed paths for the docs-only change: ${errorDetail(error)}`);
  }
  const validated = validateDocsOnlyChange(changedPaths);
  if (!validated.ok) {
    return fail(`Cannot open a docs pull request: ${validated.error}`);
  }

  let remoteSha: string | null;
  try {
    remoteSha = await git.getRemoteBranchSha(root, remote.name, branch);
  } catch (error) {
    return fail(
      `Cannot check the remote branch tip for ${remote.name}/${branch}: ${errorDetail(error)}`,
    );
  }
  if (remoteSha === null) {
    return fail(
      `Remote branch '${remote.name}/${branch}' does not exist; push the docs branch with loomcode push before opening a pull request.`,
    );
  }
  if (remoteSha !== headSha) {
    return fail(
      `Remote branch '${remote.name}/${branch}' tip ${remoteSha} is not the current commit ${headSha}; run loomcode push before opening a pull request.`,
    );
  }

  let title: string;
  let body: string;
  try {
    title = docsPullRequestTitle(branch);
    body = renderDocsPullRequestBody(validated.paths);
  } catch (error) {
    return fail(`Cannot render pull request body: ${errorDetail(error)}`);
  }
  const touched = approvalLockedDocsTouched(validated.paths);
  const warnings =
    touched.length > 0
      ? [
          `This docs pull request changes approval-locked planning document(s): ${touched.join(", ")}. Merging it will make approval stale; run /loomcode:approve before starting the next story.`,
        ]
      : [];
  const success = (action: "created" | "updated", number: number, url: string): DocsPrSuccess => ({
    ok: true,
    root,
    action,
    number,
    url,
    repository,
    remote: remote.name,
    head: branch,
    base: baseBranch,
    title,
    commit: headSha,
    paths: validated.paths,
    warnings,
  });

  const opened = await upsertPullRequest(github, root, {
    repository,
    head: branch,
    base: baseBranch,
    title,
    body,
  });
  if (!opened.ok) return opened;
  return success(opened.action, opened.number, opened.url);
}
