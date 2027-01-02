import { validateReviewVerdictEvidence } from "../core/evidence.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort, GitRemote } from "../ports/git.ts";
import type { GitHubPort, PullRequestDetails, PullRequestRef } from "../ports/github.ts";
import { errorDetail } from "./errors.ts";
import {
  CONFIG_FILE,
  EVIDENCE_DIR,
  evidenceDirs,
  loadVerificationEvidence,
  validateRedEvidence,
  type EvidenceGate,
} from "./evidence-gate.ts";
import { resolveGitHubRepository } from "./github-remote.ts";
import { loadRecordedReviews } from "./review.ts";
import { writeState as writeStateFile } from "./state-file.ts";
import { deriveCompletedStories } from "./story-completion.ts";
import { loadActiveStoryGate } from "./story-gate.ts";
import { enforceTaskProtectedDiff } from "./task-diff-guard.ts";

export interface MergeDeps {
  fs: FsPort;
  git: GitPort;
  github: GitHubPort;
}

export interface MergeSuccess {
  ok: true;
  root: string;
  remote: string;
  repository: string;
  story: {
    id: number;
    title: string;
    type: string;
    branch: string;
  };
  releaseBranch: string;
  prNumber: number;
  prUrl: string;
  mergeCommitSha: string;
  releaseHeadSha: string;
  deletedLocalBranch: boolean;
  deletedRemoteBranch: boolean;
  stateCleared: true;
  evidenceDir: string;
}

export type MergeResult = MergeSuccess | { ok: false; message: string };

interface ExpectedPullRequest {
  number: number;
  url: string;
  head: string;
  base: string;
  headOid: string;
}

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

function isFullCommitOid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

function isDisallowedMergeCommitError(detail: string): boolean {
  return /merge commits? (?:are|is) not allowed|merge commits?.*not allowed|not allowed.*merge commits?|merge commits?.*disabled|disallow(?:s|ed)?.*merge commits?/i.test(
    detail,
  );
}

function openPullRequestConfirmationError(
  details: PullRequestDetails,
  expected: ExpectedPullRequest,
): string | null {
  if (details.number !== expected.number) {
    return `Pull request number ${details.number} does not match #${expected.number}.`;
  }
  if (details.url !== expected.url) {
    return `Pull request #${expected.number} URL ${details.url} does not match ${expected.url}.`;
  }
  if (details.isCrossRepository) {
    return `Pull request #${expected.number} is cross-repository and cannot be merged by LoomCode.`;
  }
  if (details.state !== "OPEN") {
    return `Pull request #${expected.number} is ${details.state}, expected OPEN before merging.`;
  }
  if (details.headRefName !== expected.head) {
    return `Pull request #${expected.number} head branch '${details.headRefName}' does not match '${expected.head}'.`;
  }
  if (details.baseRefName !== expected.base) {
    return `Pull request #${expected.number} base branch '${details.baseRefName}' does not match '${expected.base}'.`;
  }
  if (details.headRefOid !== expected.headOid) {
    return `Pull request #${expected.number} head commit ${details.headRefOid} does not match the verified commit ${expected.headOid}.`;
  }
  return null;
}

type MergedConfirmation = { ok: true; mergeCommitSha: string } | { ok: false; reason: string };

function mergedPullRequestConfirmation(
  details: PullRequestDetails,
  expected: ExpectedPullRequest,
): MergedConfirmation {
  if (details.number !== expected.number) {
    return {
      ok: false,
      reason: `pull request number ${details.number} does not match #${expected.number}`,
    };
  }
  if (details.url !== expected.url) {
    return {
      ok: false,
      reason: `pull request URL ${details.url} does not match ${expected.url}`,
    };
  }
  if (details.isCrossRepository) {
    return { ok: false, reason: "pull request is cross-repository" };
  }
  if (details.state !== "MERGED") {
    return {
      ok: false,
      reason: `pull request state is ${details.state}, expected MERGED after merging`,
    };
  }
  if (details.headRefName !== expected.head) {
    return {
      ok: false,
      reason: `head branch '${details.headRefName}' does not match '${expected.head}'`,
    };
  }
  if (details.baseRefName !== expected.base) {
    return {
      ok: false,
      reason: `base branch '${details.baseRefName}' does not match '${expected.base}'`,
    };
  }
  if (details.headRefOid !== expected.headOid) {
    return {
      ok: false,
      reason: `headRefOid ${details.headRefOid} does not match the verified commit ${expected.headOid}`,
    };
  }
  if (!isFullCommitOid(details.mergeCommitOid)) {
    return { ok: false, reason: "merge commit is missing or not a 40-hex SHA" };
  }
  return { ok: true, mergeCommitSha: details.mergeCommitOid };
}

async function findMergedPullRequestOid(
  github: GitHubPort,
  root: string,
  repository: string,
  releaseBranch: string,
  prNumber: number,
): Promise<string | null> {
  try {
    const merged = await github.listMergedPullRequests(root, {
      repository,
      base: releaseBranch,
    });
    const match = merged.find((entry) => entry.number === prNumber);
    const oid = match?.mergeCommitOid;
    return isFullCommitOid(oid) ? oid : null;
  } catch {
    return null;
  }
}

export async function mergeStory(deps: MergeDeps, cwd: string): Promise<MergeResult> {
  const { fs, git, github } = deps;

  const loaded = await loadActiveStoryGate(deps, cwd, {
    command: "loomcode merge",
    action: "merge the story",
    beforeReleaseRun: "merging the story",
    beforeCleanTree: "merging the story",
    requireReleaseBranch: true,
    missingHeadMessage: "Cannot resolve HEAD commit.",
    missingChecksMessage:
      `Cannot merge: no checks are configured in ${CONFIG_FILE}. ` +
      "Record confirmed checks before merging.",
  });
  if (!loaded.ok) return loaded;

  const { root, state, story, releaseBranch, headSha, config, configHash } = loaded;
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
  if (state.reviewRound !== null) {
    return fail(
      `Cannot merge story ${story.id}: review round ${state.reviewRound.round} is still open; finish the review loop before merging.`,
    );
  }
  const recorded = await loadRecordedReviews(fs, root, story.id);
  if (!recorded.ok) {
    return fail(recorded.message);
  }
  const latest = recorded.reviews.at(-1);
  if (latest === undefined) {
    return fail(
      `Cannot merge story ${story.id}: no recorded review verdict exists; run loomcode review and record the reviewer verdict before merging.`,
    );
  }
  const validated = validateReviewVerdictEvidence(latest.evidence, {
    storyId: story.id,
    commit: headSha,
    configHash,
  });
  if (!validated.ok) {
    return fail(`Cannot merge: ${validated.message}`);
  }
  const blockingFindings = latest.evidence.findings.filter(
    (finding) => finding.severity === "blocking",
  );
  if (latest.evidence.verdict !== "PASS" || blockingFindings.length > 0) {
    return fail(
      `Cannot merge story ${story.id}: the latest recorded review verdict is ${latest.evidence.verdict} with ${blockingFindings.length} blocking finding(s); a PASS verdict with zero blocking findings is required before merging.`,
    );
  }

  let remotes: GitRemote[];
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return fail(`Cannot read Git remotes: ${errorDetail(error)}`);
  }
  const resolved = resolveGitHubRepository(remotes);
  if (!resolved.ok) {
    return fail(resolved.message);
  }
  const remoteName = resolved.remote.name;
  const repository = resolved.repository;

  try {
    await git.fetchRemote(root, remoteName);
  } catch (error) {
    return fail(`Failed to fetch ${remoteName}: ${errorDetail(error)}`);
  }

  let remoteTaskSha: string | null;
  try {
    remoteTaskSha = await git.getRemoteBranchSha(root, remoteName, story.branch);
  } catch (error) {
    return fail(
      `Cannot check the remote branch tip for ${remoteName}/${story.branch}: ${errorDetail(error)}`,
    );
  }
  if (remoteTaskSha === null) {
    return fail(
      `Remote branch '${remoteName}/${story.branch}' does not exist; push the story branch with loomcode push before merging.`,
    );
  }
  if (remoteTaskSha !== headSha) {
    return fail(
      `Remote branch '${remoteName}/${story.branch}' tip ${remoteTaskSha} is not the verified commit ${headSha}; run loomcode push before merging.`,
    );
  }

  const baseRef = `refs/remotes/${remoteName}/${releaseBranch}`;
  let baseSha: string | null;
  try {
    baseSha = await git.resolveRef(root, baseRef);
  } catch (error) {
    return fail(`Cannot resolve base branch ${releaseBranch}: ${errorDetail(error)}`);
  }
  if (baseSha === null) {
    return fail(
      `Base branch '${releaseBranch}' does not exist on ${remoteName}; fetch the release branch before merging.`,
    );
  }

  let changedPaths: string[];
  try {
    changedPaths = await git.getChangedPaths(root, baseRef, headSha);
  } catch (error) {
    return fail(`Cannot read changed paths for story ${story.id}: ${errorDetail(error)}`);
  }
  if (changedPaths.length === 0) {
    return fail(
      `Story ${story.id} has no changed paths relative to ${releaseBranch}; nothing to merge.`,
    );
  }
  const guarded = await enforceTaskProtectedDiff(git, root, baseRef, headSha, changedPaths);
  if (!guarded.ok) {
    return fail(`Cannot merge story ${story.id}: ${guarded.message}`);
  }

  let found: PullRequestRef | null;
  try {
    found = await github.findOpenPullRequest(root, {
      repository,
      head: story.branch,
      base: releaseBranch,
    });
  } catch (error) {
    return fail(`Cannot find the open story pull request: ${errorDetail(error)}`);
  }
  if (found === null) {
    return fail(
      `No open pull request found for ${story.branch} -> ${releaseBranch}; open one with loomcode pr before merging.`,
    );
  }

  const expected: ExpectedPullRequest = {
    number: found.number,
    url: found.url,
    head: story.branch,
    base: releaseBranch,
    headOid: headSha,
  };
  let openDetails: PullRequestDetails;
  try {
    openDetails = await github.getPullRequest(root, { repository, number: found.number });
  } catch (error) {
    return fail(`Cannot inspect pull request #${found.number}: ${errorDetail(error)}`);
  }
  const openDetailsError = openPullRequestConfirmationError(openDetails, expected);
  if (openDetailsError !== null) {
    return fail(openDetailsError);
  }

  try {
    await github.mergePullRequest(root, {
      repository,
      number: found.number,
      expectedHeadOid: headSha,
    });
  } catch (error) {
    const detail = errorDetail(error);
    if (isDisallowedMergeCommitError(detail)) {
      return fail(
        `Cannot merge pull request #${found.number}: repository settings must allow merge commits; GitHub rejected the merge (${detail}). LoomCode does not squash or rebase pull requests.`,
      );
    }
    return fail(`Failed to merge pull request #${found.number}: ${detail}`);
  }

  const wrapPostMerge = (
    step: string,
    detail: string,
    mergeCommitSha: string | null,
  ): { ok: false; message: string } =>
    fail(
      `Pull request #${found.number} (${found.url}) was merged into ${releaseBranch}` +
        `${mergeCommitSha === null ? "" : ` with merge commit ${mergeCommitSha}`}, but ${step} failed: ${detail}. ` +
        "Post-merge steps are not transactional; inspect the repository and pull request state before continuing.",
    );

  try {
    await git.fetchRemote(root, remoteName);
  } catch (error) {
    return wrapPostMerge("release branch fetch", errorDetail(error), null);
  }

  let currentBranch: string | null;
  try {
    currentBranch = await git.getCurrentBranch(root);
  } catch (error) {
    return wrapPostMerge("branch inspection", errorDetail(error), null);
  }
  if (currentBranch !== releaseBranch) {
    try {
      await git.switchBranch(root, releaseBranch);
    } catch (error) {
      return wrapPostMerge("release branch switch", errorDetail(error), null);
    }
  }

  try {
    await git.syncBranchFromRemote(root, remoteName, releaseBranch);
  } catch (error) {
    return wrapPostMerge("release branch sync", errorDetail(error), null);
  }

  let releaseHeadSha: string | null;
  try {
    releaseHeadSha = await git.resolveRef(root, `refs/heads/${releaseBranch}`);
  } catch (error) {
    return wrapPostMerge("release branch head resolution", errorDetail(error), null);
  }
  if (releaseHeadSha === null) {
    return wrapPostMerge(
      "release branch head resolution",
      `release branch '${releaseBranch}' does not exist locally after syncing`,
      null,
    );
  }

  let mergedDetails: PullRequestDetails;
  try {
    mergedDetails = await github.getPullRequest(root, { repository, number: found.number });
  } catch (error) {
    const fallbackSha = await findMergedPullRequestOid(
      github,
      root,
      repository,
      releaseBranch,
      found.number,
    );
    return wrapPostMerge("merge confirmation", errorDetail(error), fallbackSha);
  }
  const confirmed = mergedPullRequestConfirmation(mergedDetails, expected);
  if (!confirmed.ok) {
    const fallbackSha = isFullCommitOid(mergedDetails.mergeCommitOid)
      ? mergedDetails.mergeCommitOid
      : await findMergedPullRequestOid(github, root, repository, releaseBranch, found.number);
    return wrapPostMerge("merge confirmation", confirmed.reason, fallbackSha);
  }
  const mergeCommitSha = confirmed.mergeCommitSha;

  let reachable: boolean;
  if (mergeCommitSha === releaseHeadSha) {
    reachable = true;
  } else {
    try {
      reachable = await git.isAncestor(root, mergeCommitSha, releaseHeadSha);
    } catch (error) {
      return wrapPostMerge("merge commit ancestry check", errorDetail(error), mergeCommitSha);
    }
  }
  if (!reachable) {
    return wrapPostMerge(
      "merge commit confirmation",
      `merge commit ${mergeCommitSha} is not reachable from ${releaseBranch} head ${releaseHeadSha}`,
      mergeCommitSha,
    );
  }

  const derived = await deriveCompletedStories(
    { git, github },
    {
      root,
      remote: remoteName,
      repository,
      baseBranch: releaseBranch,
      baseHead: releaseHeadSha,
    },
  );
  if (!derived.ok) {
    return wrapPostMerge(
      "merged pull request completion confirmation",
      derived.message,
      mergeCommitSha,
    );
  }
  if (!derived.completedIds.includes(story.id)) {
    return wrapPostMerge(
      "merged pull request completion confirmation",
      `merged pull requests do not confirm story ${story.id} as completed`,
      mergeCommitSha,
    );
  }

  let deletedLocalBranch = false;
  let localSha: string | null;
  try {
    localSha = await git.resolveRef(root, `refs/heads/${story.branch}`);
  } catch (error) {
    return wrapPostMerge(
      "task branch cleanup",
      `Cannot check local task branch ${story.branch}: ${errorDetail(error)}`,
      mergeCommitSha,
    );
  }
  if (localSha !== null) {
    try {
      await git.deleteLocalBranch(root, story.branch);
      deletedLocalBranch = true;
    } catch (error) {
      return wrapPostMerge(
        "task branch cleanup",
        `Cannot delete local task branch ${story.branch}: ${errorDetail(error)}`,
        mergeCommitSha,
      );
    }
  }

  let deletedRemoteBranch = false;
  let remoteSha: string | null;
  try {
    remoteSha = await git.getRemoteBranchSha(root, remoteName, story.branch);
  } catch (error) {
    return wrapPostMerge(
      "task branch cleanup",
      `Cannot check remote task branch ${remoteName}/${story.branch}: ${errorDetail(error)}`,
      mergeCommitSha,
    );
  }
  if (remoteSha !== null) {
    try {
      await git.deleteRemoteBranch(root, remoteName, story.branch);
      deletedRemoteBranch = true;
    } catch (error) {
      return wrapPostMerge(
        "task branch cleanup",
        `Cannot delete remote task branch ${remoteName}/${story.branch}: ${errorDetail(error)}`,
        mergeCommitSha,
      );
    }
  }

  const written = await writeStateFile(fs, root, {
    ...state,
    activeStory: null,
    reviewRound: null,
  });
  if (!written.ok) {
    return wrapPostMerge("state clearing", written.message, mergeCommitSha);
  }

  return {
    ok: true,
    root,
    remote: remoteName,
    repository,
    story: {
      id: story.id,
      title: story.title,
      type: story.type,
      branch: story.branch,
    },
    releaseBranch,
    prNumber: found.number,
    prUrl: found.url,
    mergeCommitSha,
    releaseHeadSha,
    deletedLocalBranch,
    deletedRemoteBranch,
    stateCleared: true,
    evidenceDir: `${EVIDENCE_DIR}/${story.id}`,
  };
}
