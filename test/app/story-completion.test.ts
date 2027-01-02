import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deriveCompletedStories } from "../../src/app/story-completion.ts";
import type { GitHubPort, MergedPullRequest } from "../../src/ports/github.ts";
import type { GitTag } from "../../src/ports/git.ts";
import { InMemoryGit, InMemoryGitHub } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const REMOTE = "origin";
const REPOSITORY = "acme/demo";
const BASE = "release/v0.1.0";
const BASE_HEAD = "1111111111111111111111111111111111111111";
const OLD_TAG_COMMIT = "2222222222222222222222222222222222222222";
const TAG_COMMIT = "3333333333333333333333333333333333333333";
const MERGE_1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const MERGE_2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const MERGE_OLD = "cccccccccccccccccccccccccccccccccccccccc";
const UNREACHABLE_TAG_COMMIT = "4444444444444444444444444444444444444444";

function mergedPr(overrides: Partial<MergedPullRequest> = {}): MergedPullRequest {
  return {
    number: 1,
    url: "https://github.com/acme/demo/pull/1",
    headRefName: "task/1-first",
    baseRefName: BASE,
    isCrossRepository: false,
    mergeCommitOid: MERGE_1,
    ...overrides,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    root: ROOT,
    remote: REMOTE,
    repository: REPOSITORY,
    baseBranch: BASE,
    baseHead: BASE_HEAD,
    ...overrides,
  };
}

describe("app/story-completion", () => {
  it("derives deduplicated completed story IDs from merged pull requests and remote tags", async () => {
    const git = new InMemoryGit(ROOT, [], {
      tags: [
        { name: "v0.1.0", commit: OLD_TAG_COMMIT },
        { name: "v0.2.0", commit: TAG_COMMIT },
      ],
      ancestry: {
        [BASE_HEAD]: [MERGE_1, MERGE_2, MERGE_OLD, TAG_COMMIT, OLD_TAG_COMMIT],
        [MERGE_1]: [TAG_COMMIT, OLD_TAG_COMMIT],
        [MERGE_2]: [TAG_COMMIT, OLD_TAG_COMMIT],
        [MERGE_OLD]: [OLD_TAG_COMMIT],
        [TAG_COMMIT]: [OLD_TAG_COMMIT],
      },
    });
    const github = new InMemoryGitHub();
    github.mergedPullRequests.push(
      {
        number: 1,
        url: "https://github.com/acme/demo/pull/1",
        repository: REPOSITORY,
        head: "task/1-first",
        base: BASE,
        mergeCommitOid: MERGE_1,
      },
      {
        number: 2,
        url: "https://github.com/acme/demo/pull/2",
        repository: REPOSITORY,
        head: "task/1-first-again",
        base: BASE,
        mergeCommitOid: MERGE_2,
      },
      {
        number: 3,
        url: "https://github.com/acme/demo/pull/3",
        repository: REPOSITORY,
        head: "task/2-before-tag",
        base: BASE,
        mergeCommitOid: MERGE_OLD,
      },
      {
        number: 4,
        url: "https://github.com/acme/demo/pull/4",
        repository: REPOSITORY,
        head: "feature/not-a-story",
        base: BASE,
        mergeCommitOid: MERGE_1,
      },
    );

    const result = await deriveCompletedStories({ git, github }, input());
    assert.deepEqual(result, {
      ok: true,
      baseTag: "v0.2.0",
      completedIds: [1],
    });
    assert.deepEqual(github.calls.listMergedPullRequests, [
      { cwd: ROOT, input: { repository: REPOSITORY, base: BASE } },
    ]);
    assert.deepEqual(git.calls.getRemoteTags, [{ cwd: ROOT, remote: REMOTE }]);
    assert.equal(
      git.calls.isAncestor.some(
        (call) => call.ancestor === MERGE_OLD && call.descendant === TAG_COMMIT,
      ),
      true,
    );
  });

  it("scans all history when no remote version tag exists and accepts preloaded tags", async () => {
    const git = new InMemoryGit(ROOT, [], {
      ancestry: {
        [BASE_HEAD]: [MERGE_1],
        [MERGE_1]: [],
      },
    });
    const github = new InMemoryGitHub();
    github.mergedPullRequests.push({
      number: 1,
      url: "https://github.com/acme/demo/pull/1",
      repository: REPOSITORY,
      head: "task/4-first",
      base: BASE,
      mergeCommitOid: MERGE_1,
    });
    const tags: GitTag[] = [];
    const result = await deriveCompletedStories({ git, github }, { ...input(), tags });
    assert.deepEqual(result, { ok: true, baseTag: null, completedIds: [4] });
    assert.equal(git.calls.getRemoteTags.length, 0);
  });

  it("fails closed when version tags exist but none is reachable", async () => {
    const git = new InMemoryGit(ROOT, [], {
      tags: [{ name: "v0.1.0", commit: UNREACHABLE_TAG_COMMIT }],
      ancestry: { [BASE_HEAD]: [] },
    });
    const github = new InMemoryGitHub();
    const result = await deriveCompletedStories({ git, github }, input());
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /none is reachable from the release branch/i);
    assert.equal(github.calls.listMergedPullRequests.length, 0);
  });

  it("fails closed on GitHub errors, malformed records, and Git ancestry errors", async () => {
    const tags: GitTag[] = [];
    const githubError = new InMemoryGitHub();
    githubError.listMergedError = "github down";
    const git = new InMemoryGit(ROOT, [], { ancestry: { [BASE_HEAD]: [] } });
    const failedList = await deriveCompletedStories(
      { git, github: githubError },
      { ...input(), tags },
    );
    assert.equal(failedList.ok, false);
    if (!failedList.ok) assert.match(failedList.message, /github down/);

    const wrongBase: GitHubPort = {
      findOpenPullRequest: async () => null,
      getPullRequest: async () => {
        throw new Error("unused");
      },
      listMergedPullRequests: async () => [mergedPr({ baseRefName: "main" })],
      createPullRequest: async () => ({ number: 1, url: "https://github.com/acme/demo/pull/1" }),
      updatePullRequest: async () => {},
      mergePullRequest: async () => {},
      addPullRequestComment: async () => {},
    };
    const badBase = await deriveCompletedStories({ git, github: wrongBase }, { ...input(), tags });
    assert.equal(badBase.ok, false);
    if (!badBase.ok) assert.match(badBase.message, /base branch/i);

    const nullMerge: GitHubPort = {
      ...wrongBase,
      listMergedPullRequests: async () => [mergedPr({ mergeCommitOid: null })],
    };
    const badMerge = await deriveCompletedStories({ git, github: nullMerge }, { ...input(), tags });
    assert.equal(badMerge.ok, false);
    if (!badMerge.ok) assert.match(badMerge.message, /merge commit/i);

    const ancestryGit = new InMemoryGit(ROOT, [], { ancestry: { [BASE_HEAD]: [] } });
    ancestryGit.ancestorError = "ancestry failed";
    const github = new InMemoryGitHub();
    github.mergedPullRequests.push({
      number: 1,
      url: "https://github.com/acme/demo/pull/1",
      repository: REPOSITORY,
      head: "task/1-first",
      base: BASE,
      mergeCommitOid: MERGE_1,
    });
    const failedAncestry = await deriveCompletedStories(
      { git: ancestryGit, github },
      { ...input(), tags },
    );
    assert.equal(failedAncestry.ok, false);
    if (!failedAncestry.ok) assert.match(failedAncestry.message, /ancestry failed/);

    const tagErrorGit = new InMemoryGit(ROOT, [], {});
    tagErrorGit.tagError = "tags failed";
    const failedTags = await deriveCompletedStories({ git: tagErrorGit, github }, input());
    assert.equal(failedTags.ok, false);
    if (!failedTags.ok) assert.match(failedTags.message, /tags failed/);
  });

  it("fails closed when reachability of a merge commit from the base tag errors", async () => {
    const tags: GitTag[] = [{ name: "v0.1.0", commit: TAG_COMMIT }];
    const git = new InMemoryGit(ROOT, [], {
      tags,
      ancestry: { [BASE_HEAD]: [TAG_COMMIT], [TAG_COMMIT]: [MERGE_1], [MERGE_1]: [] },
    });
    const github = new InMemoryGitHub();
    github.mergedPullRequests.push({
      number: 1,
      url: "https://github.com/acme/demo/pull/1",
      repository: REPOSITORY,
      head: "task/1-first",
      base: BASE,
      mergeCommitOid: MERGE_1,
    });
    const result = await deriveCompletedStories({ git, github }, { ...input(), tags });
    assert.deepEqual(result, { ok: true, baseTag: "v0.1.0", completedIds: [] });

    git.ancestorError = "ancestry failed";
    const failed = await deriveCompletedStories({ git, github }, { ...input(), tags });
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.match(failed.message, /ancestry failed/);
  });
});
