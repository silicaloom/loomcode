import {
  completedStoryIdsFromMergedPullRequests,
  selectCompletionBaseTag,
  validateMergedPullRequests,
} from "../core/state.ts";
import { isVersionTag } from "../core/version.ts";
import type { GitPort, GitTag } from "../ports/git.ts";
import type { GitHubPort, MergedPullRequest } from "../ports/github.ts";
import { errorDetail } from "./errors.ts";

export interface StoryCompletionDeps {
  git: GitPort;
  github: GitHubPort;
}

export interface StoryCompletionInput {
  root: string;
  remote: string;
  repository: string;
  baseBranch: string;
  baseHead: string;
  tags?: GitTag[];
}

export type StoryCompletionResult =
  { ok: true; baseTag: string | null; completedIds: number[] } | { ok: false; message: string };

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

export async function deriveCompletedStories(
  deps: StoryCompletionDeps,
  input: StoryCompletionInput,
): Promise<StoryCompletionResult> {
  const { git, github } = deps;
  const { root, remote, repository, baseBranch, baseHead } = input;

  let tags: GitTag[];
  if (input.tags !== undefined) {
    tags = input.tags;
  } else {
    try {
      tags = await git.getRemoteTags(root, remote);
    } catch (error) {
      return fail(`Cannot read Git tags from ${remote}: ${errorDetail(error)}`);
    }
  }

  const versionTags = tags.filter((tag) => isVersionTag(tag.name));
  const reachableVersionTags: string[] = [];
  for (const tag of versionTags) {
    let reachable: boolean;
    if (tag.commit === baseHead) {
      reachable = true;
    } else {
      try {
        reachable = await git.isAncestor(root, tag.commit, baseHead);
      } catch (error) {
        return fail(`Cannot check whether tag ${tag.name} is reachable: ${errorDetail(error)}`);
      }
    }
    if (reachable) {
      reachableVersionTags.push(tag.name);
    }
  }

  const selection = selectCompletionBaseTag(
    versionTags.map((tag) => tag.name),
    reachableVersionTags,
  );
  if (!selection.ok) {
    return fail(selection.error);
  }
  let baseTagCommit: string | null = null;
  if (selection.baseTag !== null) {
    const tag = versionTags.find((candidate) => candidate.name === selection.baseTag);
    if (tag === undefined) {
      return fail(`Cannot resolve commit for tag ${selection.baseTag}.`);
    }
    baseTagCommit = tag.commit;
  }

  let records: MergedPullRequest[];
  try {
    records = await github.listMergedPullRequests(root, { repository, base: baseBranch });
  } catch (error) {
    return fail(`Cannot list merged pull requests: ${errorDetail(error)}`);
  }
  const validated = validateMergedPullRequests(records, baseBranch);
  if (!validated.ok) {
    return fail(validated.error);
  }

  const eligibleMergeCommitOids: string[] = [];
  for (const candidate of validated.candidates) {
    const mergeCommitOid = candidate.mergeCommitOid;
    let reachableFromBase: boolean;
    if (mergeCommitOid === baseHead) {
      reachableFromBase = true;
    } else {
      try {
        reachableFromBase = await git.isAncestor(root, mergeCommitOid, baseHead);
      } catch (error) {
        return fail(
          `Cannot check whether merge commit ${mergeCommitOid} is reachable from ${baseBranch}: ${errorDetail(error)}`,
        );
      }
    }
    if (!reachableFromBase) {
      continue;
    }
    if (baseTagCommit !== null) {
      if (mergeCommitOid === baseTagCommit) {
        continue;
      }
      let reachableFromTag: boolean;
      try {
        reachableFromTag = await git.isAncestor(root, mergeCommitOid, baseTagCommit);
      } catch (error) {
        return fail(
          `Cannot check whether merge commit ${mergeCommitOid} is reachable from tag ${selection.baseTag}: ${errorDetail(error)}`,
        );
      }
      if (reachableFromTag) {
        continue;
      }
      let afterTag: boolean;
      try {
        afterTag = await git.isAncestor(root, baseTagCommit, mergeCommitOid);
      } catch (error) {
        return fail(
          `Cannot check whether tag ${selection.baseTag} is an ancestor of merge commit ${mergeCommitOid}: ${errorDetail(error)}`,
        );
      }
      if (!afterTag) {
        continue;
      }
    }
    eligibleMergeCommitOids.push(mergeCommitOid);
  }

  return {
    ok: true,
    baseTag: selection.baseTag,
    completedIds: completedStoryIdsFromMergedPullRequests(
      validated.candidates,
      eligibleMergeCommitOids,
    ),
  };
}
