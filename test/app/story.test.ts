import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { abortStory, startStory } from "../../src/app/story.ts";
import {
  APPROVAL_FILE,
  APPROVAL_TARGETS,
  createApprovalRecord,
  serializeApprovalRecord,
  type ApprovalTarget,
} from "../../src/core/approval.ts";
import { createDefaultConfig, serializeConfig } from "../../src/core/config.ts";
import type { GitRemote, GitTag } from "../../src/ports/git.ts";
import {
  InMemoryFs,
  InMemoryGit,
  InMemoryGitHub,
  type StoredMergedPullRequest,
} from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const GITHUB_URL = "https://github.com/acme/demo.git";
const REPOSITORY = "acme/demo";
const RELEASE = "release/v0.1.0";
const MAIN_SHA = "1111111111111111111111111111111111111111";
const TAG_SHA = "2222222222222222222222222222222222222222";
const RELEASE_SHA = "3333333333333333333333333333333333333333";

function mergeSha(storyId: number): string {
  return storyId.toString(16).padStart(40, "0");
}

function mergedPullRequest(
  storyId: number,
  overrides: Partial<StoredMergedPullRequest> = {},
): StoredMergedPullRequest {
  const number = overrides.number ?? storyId;
  const base = overrides.base ?? RELEASE;
  return {
    number,
    url: overrides.url ?? `https://github.com/acme/demo/pull/${number}`,
    repository: overrides.repository ?? REPOSITORY,
    head: overrides.head ?? `task/${storyId}-story-${storyId}`,
    base,
    mergeCommitOid:
      overrides.mergeCommitOid === undefined ? mergeSha(storyId) : overrides.mergeCommitOid,
    ...(overrides.headOid === undefined ? {} : { headOid: overrides.headOid }),
    ...(overrides.state === undefined ? {} : { state: overrides.state }),
    ...(overrides.isCrossRepository === undefined
      ? {}
      : { isCrossRepository: overrides.isCrossRepository }),
  };
}

const BACKLOG = `# Backlog

| # | Story | Type |
| --- | --- | --- |
| 1 | Walking skeleton | behavior |
| 2 | Story lifecycle | refactor |
| 3 | Release notes | docs |
`;

const CONTENTS: Record<ApprovalTarget, string> = {
  "docs/requirements.md": "# Requirements\n",
  "docs/architecture.md": "# Architecture\n",
  "loomcode.config.json": serializeConfig(createDefaultConfig()),
};

function approvalText(contents: Partial<Record<ApprovalTarget, string>> = {}): string {
  return serializeApprovalRecord(
    createApprovalRecord({
      "docs/requirements.md": contents["docs/requirements.md"] ?? CONTENTS["docs/requirements.md"],
      "docs/architecture.md": contents["docs/architecture.md"] ?? CONTENTS["docs/architecture.md"],
      "loomcode.config.json": CONTENTS["loomcode.config.json"],
    }),
  );
}

interface SetupOptions {
  backlog?: string;
  contents?: Partial<Record<ApprovalTarget, string>>;
  approval?: string | null;
  branchNames?: string[];
  currentBranch?: string | null;
  workingTreeClean?: boolean;
  remotes?: GitRemote[];
  refs?: Record<string, string>;
  tags?: GitTag[];
  reachableShas?: string[];
  ancestry?: Record<string, string[]>;
  mergedPullRequests?: StoredMergedPullRequest[];
  stateText?: string;
  rootError?: string;
  remotesError?: string;
}

function setup(options: SetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  const contents: Record<ApprovalTarget, string> = {
    ...CONTENTS,
    ...options.contents,
  };
  for (const target of APPROVAL_TARGETS) {
    fs.seedFile(`${ROOT}/${target}`, contents[target]);
  }
  fs.seedFile(`${ROOT}/docs/backlog.md`, options.backlog ?? BACKLOG);
  if (options.approval !== null) {
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, options.approval ?? approvalText(contents));
  }
  if (options.stateText !== undefined) {
    fs.seedFile(`${ROOT}/.loomcode/state.json`, options.stateText);
  }
  const refs: Record<string, string> = {
    "refs/heads/main": MAIN_SHA,
    "refs/remotes/origin/main": MAIN_SHA,
    ...options.refs,
  };
  const git = new InMemoryGit(ROOT, [GITHUB_URL], {
    currentBranch: options.currentBranch === undefined ? "main" : options.currentBranch,
    branchNames: options.branchNames ?? ["main"],
    workingTreeClean: options.workingTreeClean ?? true,
    trackedFiles: [...APPROVAL_TARGETS, "docs/backlog.md", APPROVAL_FILE],
    refs,
    tags: options.tags ?? [],
    reachableShas: options.reachableShas ?? [],
    ...(options.ancestry === undefined ? {} : { ancestry: options.ancestry }),
    ...(options.remotes === undefined ? {} : { remotes: options.remotes }),
  });
  if (options.rootError !== undefined) git.rootError = options.rootError;
  if (options.remotesError !== undefined) git.remotesError = options.remotesError;
  const github = new InMemoryGitHub();
  if (options.mergedPullRequests !== undefined) {
    github.mergedPullRequests.push(...options.mergedPullRequests);
  }
  return { fs, git, github, deps: { fs, git, github } };
}

function activeState(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      releaseBranch: RELEASE,
      activeStory: null,
      releaseRun: null,
      ...overrides,
    },
    null,
    2,
  );
}

describe("app/story", () => {
  it("starts the first story on a task branch from a new release branch", async () => {
    const { fs, git, deps } = setup();
    const result = await startStory(deps, `${ROOT}/nested`);

    assert.equal(result.ok, true);
    if (!result.ok || result.status !== "started") return assert.fail("expected started");
    assert.equal(result.root, ROOT);
    assert.equal(result.remote, "origin");
    assert.equal(result.releaseBranch, RELEASE);
    assert.equal(result.releaseBranchCreated, true);
    assert.equal(result.clearedCompletedReleaseRun, false);
    assert.deepEqual(result.story, {
      id: 1,
      title: "Walking skeleton",
      type: "behavior",
    });
    assert.equal(result.branch, "task/1-walking-skeleton");
    assert.equal(git.currentBranch, "task/1-walking-skeleton");
    assert.equal(await git.resolveRef(ROOT, `refs/heads/${RELEASE}`), MAIN_SHA);
    assert.equal(await git.resolveRef(ROOT, "refs/remotes/origin/release/v0.1.0"), MAIN_SHA);
    assert.deepEqual(git.calls.fetchRemote, [{ cwd: ROOT, remote: "origin" }]);
    assert.deepEqual(git.calls.syncBranchFromRemote, [
      { cwd: ROOT, remote: "origin", branch: "main" },
    ]);
    assert.deepEqual(git.calls.createLocalBranch, [
      { cwd: ROOT, branch: RELEASE, startRef: "main" },
    ]);
    assert.deepEqual(git.calls.pushBranch, [{ cwd: ROOT, remote: "origin", branch: RELEASE }]);
    assert.deepEqual(git.calls.createAndSwitchBranch, [
      { cwd: ROOT, branch: "task/1-walking-skeleton", startRef: RELEASE },
    ]);

    const state = JSON.parse(fs.file(`${ROOT}/.loomcode/state.json`) ?? "{}");
    assert.deepEqual(state, {
      schemaVersion: 1,
      releaseBranch: RELEASE,
      activeStory: {
        id: 1,
        title: "Walking skeleton",
        type: "behavior",
        branch: "task/1-walking-skeleton",
      },
      releaseRun: null,
      reviewRound: null,
    });
  });

  it("derives progress from merged story pull requests on an existing release branch", async () => {
    const { fs, git, github, deps } = setup({
      branchNames: ["main", RELEASE],
      currentBranch: "main",
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
      stateText: activeState({ releaseRun: { status: "completed" } }),
      mergedPullRequests: [mergedPullRequest(1)],
      reachableShas: [mergeSha(1)],
    });
    const result = await startStory(deps, ROOT);

    assert.equal(result.ok, true);
    if (!result.ok || result.status !== "started") return assert.fail("expected started");
    assert.equal(result.releaseBranchCreated, false);
    assert.equal(result.clearedCompletedReleaseRun, true);
    assert.deepEqual(result.story, { id: 2, title: "Story lifecycle", type: "refactor" });
    assert.equal(result.branch, "task/2-story-lifecycle");
    assert.equal(git.calls.syncBranchFromRemote[0]?.branch, RELEASE);
    assert.equal(git.calls.createLocalBranch.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
    assert.deepEqual(github.calls.listMergedPullRequests, [
      { cwd: ROOT, input: { repository: REPOSITORY, base: RELEASE } },
    ]);
    assert.equal(
      git.calls.isAncestor.some(
        (call) => call.ancestor === mergeSha(1) && call.descendant === RELEASE_SHA,
      ),
      true,
    );
    const state = JSON.parse(fs.file(`${ROOT}/.loomcode/state.json`) ?? "{}");
    assert.equal(state.releaseRun, null);
  });

  it("excludes merged pull requests before the highest reachable version tag", async () => {
    const oldTagSha = "4444444444444444444444444444444444444444";
    const mergeCommitSha = mergeSha(1);
    const unreachableTagSha = "5555555555555555555555555555555555555555";
    const { git, github, deps } = setup({
      branchNames: ["main", "release/v0.2.0"],
      currentBranch: "main",
      tags: [
        { name: "v0.1.0", commit: oldTagSha },
        { name: "v0.2.0", commit: TAG_SHA },
        { name: "v0.3.0", commit: unreachableTagSha },
      ],
      refs: {
        "refs/heads/release/v0.2.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.2.0": RELEASE_SHA,
      },
      ancestry: {
        [RELEASE_SHA]: [mergeCommitSha, TAG_SHA, oldTagSha],
        [mergeCommitSha]: [TAG_SHA, oldTagSha],
        [TAG_SHA]: [oldTagSha],
      },
      mergedPullRequests: [mergedPullRequest(1, { base: "release/v0.2.0" })],
    });
    const result = await startStory(deps, ROOT, { version: "v0.2.0" });
    assert.equal(result.ok, true);
    if (!result.ok || result.status !== "started") return assert.fail("expected started");
    assert.deepEqual(result.story, { id: 2, title: "Story lifecycle", type: "refactor" });
    assert.deepEqual(github.calls.listMergedPullRequests, [
      { cwd: ROOT, input: { repository: REPOSITORY, base: "release/v0.2.0" } },
    ]);
    assert.equal(
      git.calls.isAncestor.some(
        (call) => call.ancestor === mergeCommitSha && call.descendant === RELEASE_SHA,
      ),
      true,
    );
    assert.equal(
      git.calls.isAncestor.some(
        (call) => call.ancestor === mergeCommitSha && call.descendant === TAG_SHA,
      ),
      true,
    );
  });

  it("requires and validates a next version when creating a later release branch", async () => {
    const tags = [{ name: "v0.1.0", commit: MAIN_SHA }];
    const missing = setup({ tags });
    const missingResult = await startStory(missing.deps, ROOT);
    assert.equal(missingResult.ok, false);
    if (missingResult.ok) return;
    assert.match(missingResult.message, /provide the next release version.*--version/i);
    assert.equal(missing.git.calls.createLocalBranch.length, 0);

    const invalid = setup({ tags });
    const invalidResult = await startStory(invalid.deps, ROOT, { version: "next" });
    assert.equal(invalidResult.ok, false);
    if (invalidResult.ok) return;
    assert.match(invalidResult.message, /expected vX\.Y\.Z/i);

    const old = setup({ tags });
    const oldResult = await startStory(old.deps, ROOT, { version: "v0.1.0" });
    assert.equal(oldResult.ok, false);
    if (oldResult.ok) return;
    assert.match(oldResult.message, /greater than.*v0\.1\.0/i);

    const ok = setup({ tags });
    const okResult = await startStory(ok.deps, ROOT, { version: "v0.2.0" });
    assert.equal(okResult.ok, true);
    if (!okResult.ok || okResult.status !== "started") return assert.fail("expected started");
    assert.equal(okResult.releaseBranch, "release/v0.2.0");
    assert.equal(okResult.releaseBranchCreated, true);
    assert.deepEqual(ok.git.calls.pushBranch, [
      { cwd: ROOT, remote: "origin", branch: "release/v0.2.0" },
    ]);
  });

  it("validates --version for the first cycle and existing release branches", async () => {
    const wrongFirst = setup();
    const wrongFirstResult = await startStory(wrongFirst.deps, ROOT, { version: "v0.2.0" });
    assert.equal(wrongFirstResult.ok, false);
    if (wrongFirstResult.ok) return;
    assert.match(wrongFirstResult.message, /initialVersion v0\.1\.0/i);

    const matchingFirst = setup();
    const matchingFirstResult = await startStory(matchingFirst.deps, ROOT, {
      version: "v0.1.0",
    });
    assert.equal(matchingFirstResult.ok, true);

    const existing = setup({
      branchNames: ["main", RELEASE],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
    });
    const mismatch = await startStory(existing.deps, ROOT, { version: "v0.2.0" });
    assert.equal(mismatch.ok, false);
    if (mismatch.ok) return;
    assert.match(mismatch.message, /active release branch is release\/v0\.1\.0/i);

    const badExisting = await startStory(existing.deps, ROOT, { version: "v0.1" });
    assert.equal(badExisting.ok, false);
    if (badExisting.ok) return;
    assert.match(badExisting.message, /expected vX\.Y\.Z/i);

    const matchingExisting = await startStory(existing.deps, ROOT, { version: "v0.1.0" });
    assert.equal(matchingExisting.ok, true);
  });

  it("fails closed when version tags exist but none is reachable", async () => {
    const { git, deps } = setup({
      branchNames: ["main", RELEASE],
      tags: [{ name: "v0.1.0", commit: "9999999999999999999999999999999999999999" }],
      reachableShas: [],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
    });
    const result = await startStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /none is reachable from the release branch/i);
    assert.equal(git.calls.createAndSwitchBranch.length, 0);
  });

  it("reports all-complete without creating a task branch or state", async () => {
    const { fs, git, deps } = setup({
      branchNames: ["main", RELEASE],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
      mergedPullRequests: [mergedPullRequest(1), mergedPullRequest(2), mergedPullRequest(3)],
      reachableShas: [mergeSha(1), mergeSha(2), mergeSha(3)],
    });
    const result = await startStory(deps, ROOT);
    assert.deepEqual(result, {
      ok: true,
      status: "all-complete",
      root: ROOT,
      releaseBranch: RELEASE,
      completedStoryIds: [1, 2, 3],
    });
    assert.equal(git.calls.createAndSwitchBranch.length, 0);
    assert.equal(fs.file(`${ROOT}/.loomcode/state.json`), undefined);
  });

  it("refuses to start when approval is missing, stale, or uncommitted", async () => {
    const draft = setup({ approval: null });
    const draftResult = await startStory(draft.deps, ROOT);
    assert.equal(draftResult.ok, false);
    if (draftResult.ok) return;
    assert.match(draftResult.message, /approval is draft/i);

    const stale = setup({
      contents: { "docs/requirements.md": "# Changed\n" },
      approval: approvalText(),
    });
    const staleResult = await startStory(stale.deps, ROOT);
    assert.equal(staleResult.ok, false);
    if (staleResult.ok) return;
    assert.match(staleResult.message, /approval is stale.*docs\/requirements\.md/i);

    const uncommitted = setup();
    uncommitted.git.trackedFiles.delete(APPROVAL_FILE);
    const uncommittedResult = await startStory(uncommitted.deps, ROOT);
    assert.equal(uncommittedResult.ok, false);
    if (uncommittedResult.ok) return;
    assert.match(uncommittedResult.message, /not committed/i);
  });

  it("starts a story when only docs/backlog.md differs from the approved state", async () => {
    const editedBacklog = BACKLOG.replace("Walking skeleton", "Walking skeleton refined");
    const { fs, deps } = setup({ backlog: editedBacklog });
    const result = await startStory(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok || result.status !== "started") return assert.fail("expected started");
    assert.equal(result.story.title, "Walking skeleton refined");
    assert.match(fs.file(`${ROOT}/.loomcode/state.json`) ?? "", /Walking skeleton refined/);
  });

  it("refuses dirty trees, detached HEAD, active stories, and incomplete releases", async () => {
    const dirty = setup({ workingTreeClean: false });
    const dirtyResult = await startStory(dirty.deps, ROOT);
    assert.equal(dirtyResult.ok, false);
    if (dirtyResult.ok) return;
    assert.match(dirtyResult.message, /uncommitted changes/i);

    const detached = setup({ currentBranch: null });
    const detachedResult = await startStory(detached.deps, ROOT);
    assert.equal(detachedResult.ok, false);
    if (detachedResult.ok) return;
    assert.match(detachedResult.message, /detached HEAD/i);

    const active = setup({
      stateText: activeState({
        activeStory: {
          id: 1,
          title: "Walking skeleton",
          type: "behavior",
          branch: "task/1-walking-skeleton",
        },
      }),
    });
    const activeResult = await startStory(active.deps, ROOT);
    assert.equal(activeResult.ok, false);
    if (activeResult.ok) return;
    assert.match(activeResult.message, /story 1 is already in progress/i);

    const release = setup({ stateText: activeState({ releaseRun: { status: "in-progress" } }) });
    const releaseResult = await startStory(release.deps, ROOT);
    assert.equal(releaseResult.ok, false);
    if (releaseResult.ok) return;
    assert.match(releaseResult.message, /incomplete release run/i);

    const corrupt = setup({ stateText: "{ broken" });
    const corruptResult = await startStory(corrupt.deps, ROOT);
    assert.equal(corruptResult.ok, false);
    if (corruptResult.ok) return;
    assert.match(corruptResult.message, /invalid \.loomcode\/state\.json/i);
  });

  it("refuses to start when fetched history cannot be parsed or branches conflict", async () => {
    const badBacklog = setup({ backlog: "# Backlog\n\nNo table.\n" });
    const badBacklogResult = await startStory(badBacklog.deps, ROOT);
    assert.equal(badBacklogResult.ok, false);
    if (badBacklogResult.ok) return;
    assert.match(badBacklogResult.message, /cannot parse docs\/backlog\.md/i);

    const noRemote = setup({ remotes: [] });
    const noRemoteResult = await startStory(noRemote.deps, ROOT);
    assert.equal(noRemoteResult.ok, false);
    if (noRemoteResult.ok) return;
    assert.match(noRemoteResult.message, /no github remote/i);

    const twoRemotes = setup({
      remotes: [
        { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
        { name: "upstream", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
      ],
    });
    const twoRemotesResult = await startStory(twoRemotes.deps, ROOT);
    assert.equal(twoRemotesResult.ok, false);
    if (twoRemotesResult.ok) return;
    assert.match(twoRemotesResult.message, /multiple github remotes/i);

    const twoRelease = setup({
      branchNames: ["main", "release/v0.1.0", "release/v0.2.0"],
    });
    const twoReleaseResult = await startStory(twoRelease.deps, ROOT);
    assert.equal(twoReleaseResult.ok, false);
    if (twoReleaseResult.ok) return;
    assert.match(twoReleaseResult.message, /multiple release branches/i);

    const existingTask = setup({
      refs: { "refs/remotes/origin/task/1-walking-skeleton": "task-sha" },
    });
    const existingTaskResult = await startStory(existingTask.deps, ROOT);
    assert.equal(existingTaskResult.ok, false);
    if (existingTaskResult.ok) return;
    assert.match(existingTaskResult.message, /branch task\/1-walking-skeleton already exists/i);
    assert.equal(existingTask.git.calls.createLocalBranch.length, 0);
    assert.equal(existingTask.git.calls.pushBranch.length, 0);
    assert.equal(await existingTask.git.resolveRef(ROOT, "refs/heads/release/v0.1.0"), null);

    const badHistory = setup({
      mergedPullRequests: [mergedPullRequest(1, { mergeCommitOid: null, base: "main" })],
    });
    const badHistoryResult = await startStory(badHistory.deps, ROOT);
    assert.equal(badHistoryResult.ok, false);
    if (badHistoryResult.ok) return;
    assert.match(badHistoryResult.message, /merge commit/i);
    assert.equal(badHistory.git.calls.createLocalBranch.length, 0);
    assert.equal(badHistory.git.calls.pushBranch.length, 0);

    const githubDown = setup();
    githubDown.github.listMergedError = "github down";
    const githubDownResult = await startStory(githubDown.deps, ROOT);
    assert.equal(githubDownResult.ok, false);
    if (githubDownResult.ok) return;
    assert.match(githubDownResult.message, /cannot derive story progress.*github down/i);
    assert.equal(githubDown.git.calls.createLocalBranch.length, 0);
    assert.equal(githubDown.git.calls.pushBranch.length, 0);
  });

  it("fails closed on cross-repository completion data and remote repository mismatches", async () => {
    const crossRepo = setup({
      mergedPullRequests: [mergedPullRequest(1, { isCrossRepository: true, base: "main" })],
      reachableShas: [mergeSha(1)],
    });
    const crossRepoResult = await startStory(crossRepo.deps, ROOT);
    assert.equal(crossRepoResult.ok, false);
    if (crossRepoResult.ok) return;
    assert.match(crossRepoResult.message, /cross-repository/i);
    assert.equal(crossRepo.git.calls.createLocalBranch.length, 0);

    const wrongBase = setup({
      branchNames: ["main", RELEASE],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
      mergedPullRequests: [mergedPullRequest(1, { base: "main" })],
      reachableShas: [mergeSha(1)],
    });
    const wrongBaseResult = await startStory(wrongBase.deps, ROOT);
    assert.equal(wrongBaseResult.ok, true);
    if (!wrongBaseResult.ok || wrongBaseResult.status !== "started") {
      return assert.fail("expected started");
    }
    assert.deepEqual(wrongBaseResult.story, {
      id: 1,
      title: "Walking skeleton",
      type: "behavior",
    });

    const mismatchedRemote = setup({
      remotes: [
        {
          name: "origin",
          fetchUrls: ["https://github.com/acme/demo.git"],
          pushUrls: ["https://github.com/acme/other.git"],
        },
      ],
    });
    const mismatchedResult = await startStory(mismatchedRemote.deps, ROOT);
    assert.equal(mismatchedResult.ok, false);
    if (mismatchedResult.ok) return;
    assert.match(mismatchedResult.message, /does not identify a single github repository/i);
    assert.equal(mismatchedRemote.git.calls.fetchRemote.length, 0);
  });

  it("ignores non-task merged pull requests and merge commits not reachable from the base head", async () => {
    const nonTask = setup({
      branchNames: ["main", RELEASE],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
      mergedPullRequests: [
        mergedPullRequest(1, { head: "feature/one" }),
        mergedPullRequest(2, { repository: "acme/other" }),
      ],
      reachableShas: [mergeSha(1), mergeSha(2)],
    });
    const nonTaskResult = await startStory(nonTask.deps, ROOT);
    assert.equal(nonTaskResult.ok, true);
    if (!nonTaskResult.ok || nonTaskResult.status !== "started")
      return assert.fail("expected started");
    assert.deepEqual(nonTaskResult.story, { id: 1, title: "Walking skeleton", type: "behavior" });

    const unreachable = setup({
      branchNames: ["main", RELEASE],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
      mergedPullRequests: [mergedPullRequest(1)],
      reachableShas: [],
    });
    const unreachableResult = await startStory(unreachable.deps, ROOT);
    assert.equal(unreachableResult.ok, true);
    if (!unreachableResult.ok || unreachableResult.status !== "started") {
      return assert.fail("expected started");
    }
    assert.deepEqual(unreachableResult.story, {
      id: 1,
      title: "Walking skeleton",
      type: "behavior",
    });
  });

  it("fails on non-repository, missing config, fetch, tag, and resolve errors", async () => {
    const outside = new InMemoryFs();
    const notRepo = new InMemoryGit(null, []);
    const notRepoResult = await startStory(
      { fs: outside, git: notRepo, github: new InMemoryGitHub() },
      ROOT,
    );
    assert.equal(notRepoResult.ok, false);
    if (notRepoResult.ok) return;
    assert.match(notRepoResult.message, /not a git repository/i);

    const missingConfig = setup();
    missingConfig.fs.removeFile(`${ROOT}/loomcode.config.json`);
    const missingConfigResult = await startStory(missingConfig.deps, ROOT);
    assert.equal(missingConfigResult.ok, false);
    if (missingConfigResult.ok) return;
    assert.match(missingConfigResult.message, /missing required file loomcode\.config\.json/i);

    const invalidConfig = setup();
    invalidConfig.fs.seedFile(`${ROOT}/loomcode.config.json`, "{ broken");
    const invalidConfigResult = await startStory(invalidConfig.deps, ROOT);
    assert.equal(invalidConfigResult.ok, false);
    if (invalidConfigResult.ok) return;
    assert.match(invalidConfigResult.message, /invalid loomcode\.config\.json/i);

    const fetch = setup();
    fetch.git.fetchError = "network down";
    const fetchResult = await startStory(fetch.deps, ROOT);
    assert.equal(fetchResult.ok, false);
    if (fetchResult.ok) return;
    assert.match(fetchResult.message, /failed to fetch origin.*network down/i);

    const tags = setup();
    tags.git.tagError = "tags failed";
    const tagsResult = await startStory(tags.deps, ROOT);
    assert.equal(tagsResult.ok, false);
    if (tagsResult.ok) return;
    assert.match(tagsResult.message, /cannot read git tags.*tags failed/i);

    const ancestor = setup({
      branchNames: ["main", RELEASE],
      tags: [{ name: "v0.1.0", commit: "abc" }],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
    });
    ancestor.git.ancestorError = "ancestry failed";
    const ancestorResult = await startStory(ancestor.deps, ROOT);
    assert.equal(ancestorResult.ok, false);
    if (ancestorResult.ok) return;
    assert.match(ancestorResult.message, /cannot check whether tag v0\.1\.0 is reachable/i);
  });

  it("cleans up a newly created release branch when pushing it fails", async () => {
    const { git, deps } = setup();
    git.pushError = "permission denied";
    const result = await startStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(
      result.message,
      /failed to push release branch release\/v0\.1\.0.*permission denied/i,
    );
    assert.equal(await git.resolveRef(ROOT, `refs/heads/${RELEASE}`), null);
    assert.deepEqual(git.calls.createAndSwitchBranch, []);
  });

  it("rolls back the task branch when writing state fails", async () => {
    const { fs, git, deps } = setup();
    fs.writeError = "disk full";
    const result = await startStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /failed to write \.loomcode\/state\.json.*disk full/i);
    assert.equal(git.currentBranch, "main");
    assert.equal(await git.resolveRef(ROOT, "refs/heads/task/1-walking-skeleton"), null);
    assert.equal(await git.resolveRef(ROOT, `refs/heads/${RELEASE}`), null);
    assert.deepEqual(git.calls.switchBranch, [{ cwd: ROOT, branch: "main" }]);
    assert.deepEqual(git.calls.deleteLocalBranch, [
      { cwd: ROOT, branch: "task/1-walking-skeleton" },
      { cwd: ROOT, branch: RELEASE },
    ]);
    assert.deepEqual(git.calls.deleteRemoteBranch, [
      { cwd: ROOT, remote: "origin", branch: RELEASE },
    ]);
    assert.equal(await git.resolveRef(ROOT, `refs/remotes/origin/${RELEASE}`), null);

    const failingRollback = setup();
    failingRollback.fs.writeError = "disk full";
    failingRollback.git.deleteBranchError = "locked";
    const rollbackResult = await startStory(failingRollback.deps, ROOT);
    assert.equal(rollbackResult.ok, false);
    if (rollbackResult.ok) return;
    assert.match(rollbackResult.message, /rollback of task\/1-walking-skeleton failed: locked/i);

    const remoteCleanupFailure = setup();
    remoteCleanupFailure.fs.writeError = "disk full";
    remoteCleanupFailure.git.deleteRemoteError = "protected";
    const remoteCleanupResult = await startStory(remoteCleanupFailure.deps, ROOT);
    assert.equal(remoteCleanupResult.ok, false);
    if (remoteCleanupResult.ok) return;
    assert.match(
      remoteCleanupResult.message,
      /cleanup of remote origin\/release\/v0\.1\.0 also failed: protected/i,
    );
    assert.equal(
      await remoteCleanupFailure.git.resolveRef(ROOT, `refs/remotes/origin/${RELEASE}`),
      MAIN_SHA,
    );
  });

  it("reports all-complete without creating a release branch on a new cycle", async () => {
    const { fs, git, github, deps } = setup({
      mergedPullRequests: [
        mergedPullRequest(1, { base: "main" }),
        mergedPullRequest(2, { base: "main" }),
        mergedPullRequest(3, { base: "main" }),
      ],
      reachableShas: [mergeSha(1), mergeSha(2), mergeSha(3)],
    });
    const result = await startStory(deps, ROOT);
    assert.deepEqual(result, {
      ok: true,
      status: "all-complete",
      root: ROOT,
      releaseBranch: null,
      completedStoryIds: [1, 2, 3],
    });
    assert.deepEqual(github.calls.listMergedPullRequests, [
      { cwd: ROOT, input: { repository: REPOSITORY, base: "main" } },
    ]);
    assert.equal(git.calls.createLocalBranch.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
    assert.equal(git.calls.createAndSwitchBranch.length, 0);
    assert.equal(await git.resolveRef(ROOT, `refs/heads/${RELEASE}`), null);
    assert.equal(fs.file(`${ROOT}/.loomcode/state.json`), undefined);
  });

  it("evaluates tag scope and merged pull requests against main when no release branch exists", async () => {
    const mergeCommitSha = mergeSha(1);
    const oldTagSha = "4444444444444444444444444444444444444444";
    const { deps } = setup({
      tags: [{ name: "v0.1.0", commit: TAG_SHA }],
      refs: {
        "refs/heads/main": MAIN_SHA,
        "refs/remotes/origin/main": MAIN_SHA,
      },
      ancestry: {
        [MAIN_SHA]: [mergeCommitSha, TAG_SHA, oldTagSha],
        [mergeCommitSha]: [TAG_SHA, oldTagSha],
        [TAG_SHA]: [oldTagSha],
      },
      mergedPullRequests: [mergedPullRequest(1, { base: "main" })],
    });
    const result = await startStory(deps, ROOT, { version: "v0.2.0" });
    assert.equal(result.ok, true);
    if (!result.ok || result.status !== "started") return assert.fail("expected started");
    assert.equal(result.releaseBranch, "release/v0.2.0");
    assert.deepEqual(result.story, { id: 2, title: "Story lifecycle", type: "refactor" });
  });

  it("starts story 1 when a merged pull request is not reachable from main", async () => {
    const { deps } = setup({
      tags: [{ name: "v0.1.0", commit: TAG_SHA }],
      reachableShas: [TAG_SHA],
      mergedPullRequests: [mergedPullRequest(1, { base: "main" })],
    });
    const result = await startStory(deps, ROOT, { version: "v0.2.0" });
    assert.equal(result.ok, true);
    if (!result.ok || result.status !== "started") return assert.fail("expected started");
    assert.deepEqual(result.story, { id: 1, title: "Walking skeleton", type: "behavior" });
  });

  it("fails an unreachable tag before creating a new release branch", async () => {
    const { git, deps } = setup({
      tags: [{ name: "v0.2.0", commit: "unreachable" }],
      reachableShas: [],
    });
    const result = await startStory(deps, ROOT, { version: "v0.3.0" });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /none is reachable from the release branch/i);
    assert.equal(git.calls.createLocalBranch.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
    assert.equal(await git.resolveRef(ROOT, "refs/heads/release/v0.3.0"), null);
  });

  it("restores the previous branch on failures after switching to the target", async () => {
    const { git, deps } = setup({
      branchNames: ["main", "feature"],
      currentBranch: "feature",
      refs: { "refs/heads/feature": "feature-sha" },
      workingTreeClean: true,
      contents: { "docs/requirements.md": "# Changed\n" },
      approval: approvalText(),
    });
    const result = await startStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /Approval is stale/);
    assert.equal(git.currentBranch, "feature");
    assert.deepEqual(git.calls.switchBranch, [
      { cwd: ROOT, branch: "main" },
      { cwd: ROOT, branch: "feature" },
    ]);
    assert.equal(git.calls.createLocalBranch.length, 0);
  });

  it("cleans up and restores the previous branch when task branch creation fails", async () => {
    const { git, deps } = setup({
      branchNames: ["main", "feature"],
      currentBranch: "feature",
      refs: { "refs/heads/feature": "feature-sha" },
    });
    git.createAndSwitchError = "switch failed";
    const result = await startStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /cannot create task branch.*switch failed/i);
    assert.equal(await git.resolveRef(ROOT, `refs/heads/${RELEASE}`), null);
    assert.equal(git.currentBranch, "feature");
    assert.deepEqual(git.calls.deleteLocalBranch, [{ cwd: ROOT, branch: RELEASE }]);
    assert.deepEqual(git.calls.deleteRemoteBranch, [
      { cwd: ROOT, remote: "origin", branch: RELEASE },
    ]);
    assert.equal(await git.resolveRef(ROOT, `refs/remotes/origin/${RELEASE}`), null);
    assert.deepEqual(git.calls.switchBranch, [
      { cwd: ROOT, branch: "main" },
      { cwd: ROOT, branch: "feature" },
    ]);
  });

  it("fails on sync, branch listing, tag reachability, and GitHub completion errors", async () => {
    const syncFailure = setup();
    syncFailure.git.syncError = "remote rejected";
    const syncResult = await startStory(syncFailure.deps, ROOT);
    assert.equal(syncResult.ok, false);
    if (syncResult.ok) return;
    assert.match(syncResult.message, /cannot sync main.*remote rejected/i);

    const existing = {
      branchNames: ["main", RELEASE],
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
    };
    const syncExisting = setup({
      ...existing,
      currentBranch: "main",
      refs: {
        ...existing.refs,
        "refs/heads/release/v0.1.0": "local-release-sha",
      },
    });
    syncExisting.git.syncError = "diverged";
    const syncExistingResult = await startStory(syncExisting.deps, ROOT);
    assert.equal(syncExistingResult.ok, false);
    if (syncExistingResult.ok) return;
    assert.match(syncExistingResult.message, /cannot sync release\/v0\.1\.0.*diverged/i);
    assert.equal(syncExisting.git.calls.switchBranch.length, 0);

    const githubFailure = setup({ ...existing });
    githubFailure.github.listMergedError = "github list failed";
    const githubResult = await startStory(githubFailure.deps, ROOT);
    assert.equal(githubResult.ok, false);
    if (githubResult.ok) return;
    assert.match(githubResult.message, /cannot derive story progress.*github list failed/i);

    const ancestryFailure = setup({
      ...existing,
      mergedPullRequests: [mergedPullRequest(1)],
      reachableShas: [mergeSha(1)],
    });
    ancestryFailure.git.ancestorError = "ancestry failed";
    const ancestryResult = await startStory(ancestryFailure.deps, ROOT);
    assert.equal(ancestryResult.ok, false);
    if (ancestryResult.ok) return;
    assert.match(ancestryResult.message, /cannot derive story progress.*ancestry failed/i);

    const existingAllComplete = setup({
      ...existing,
      mergedPullRequests: [mergedPullRequest(1), mergedPullRequest(2), mergedPullRequest(3)],
      reachableShas: [mergeSha(1), mergeSha(2), mergeSha(3)],
    });
    const existingAllCompleteResult = await startStory(existingAllComplete.deps, ROOT);
    assert.equal(existingAllCompleteResult.ok, true);
    assert.equal(existingAllCompleteResult.status, "all-complete");
    assert.equal(existingAllComplete.git.currentBranch, "main");
    assert.equal(existingAllComplete.git.calls.createAndSwitchBranch.length, 0);
  });

  it("rolls back an existing-branch task when writing state fails", async () => {
    const { fs, git, deps } = setup({
      branchNames: ["main", RELEASE],
      currentBranch: "main",
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
    });
    fs.writeError = "disk full";
    const result = await startStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /disk full/i);
    assert.equal(git.currentBranch, "main");
    assert.equal(await git.resolveRef(ROOT, "refs/heads/task/1-walking-skeleton"), null);
    assert.deepEqual(git.calls.switchBranch, [
      { cwd: ROOT, branch: RELEASE },
      { cwd: ROOT, branch: "main" },
    ]);
    assert.deepEqual(git.calls.deleteLocalBranch, [
      { cwd: ROOT, branch: "task/1-walking-skeleton" },
    ]);
    assert.deepEqual(git.calls.deleteRemoteBranch, []);
  });

  it("covers existing-release switch, resolve, collision, and task-creation failures", async () => {
    const base = {
      branchNames: ["main", RELEASE],
      currentBranch: "main",
      refs: {
        "refs/heads/release/v0.1.0": RELEASE_SHA,
        "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
      },
    };

    const switchFailure = setup(base);
    switchFailure.git.switchError = "checkout refused";
    const switchResult = await startStory(switchFailure.deps, ROOT);
    assert.equal(switchResult.ok, false);
    if (switchResult.ok) return;
    assert.match(switchResult.message, /cannot switch to release\/v0\.1\.0.*checkout refused/i);
    assert.equal(switchFailure.git.currentBranch, "main");
    assert.equal(switchFailure.git.calls.createAndSwitchBranch.length, 0);
    assert.equal(switchFailure.git.calls.deleteLocalBranch.length, 0);

    const resolveFailure = setup(base);
    resolveFailure.git.resolveRefError = "resolve failed";
    const resolveResult = await startStory(resolveFailure.deps, ROOT);
    assert.equal(resolveResult.ok, false);
    if (resolveResult.ok) return;
    assert.match(
      resolveResult.message,
      /cannot resolve release branch release\/v0\.1\.0.*resolve failed/i,
    );
    assert.equal(resolveFailure.git.currentBranch, "main");
    assert.deepEqual(resolveFailure.git.calls.switchBranch, [
      { cwd: ROOT, branch: RELEASE },
      { cwd: ROOT, branch: "main" },
    ]);

    const collision = setup({
      ...base,
      refs: {
        ...base.refs,
        "refs/heads/task/1-walking-skeleton": "task-sha",
      },
    });
    const collisionResult = await startStory(collision.deps, ROOT);
    assert.equal(collisionResult.ok, false);
    if (collisionResult.ok) return;
    assert.match(collisionResult.message, /branch task\/1-walking-skeleton already exists/i);
    assert.equal(collision.git.currentBranch, "main");
    assert.equal(collision.git.calls.createAndSwitchBranch.length, 0);
    assert.equal(collision.git.calls.deleteLocalBranch.length, 0);

    const createFailure = setup(base);
    createFailure.git.createAndSwitchError = "switch refused";
    const createResult = await startStory(createFailure.deps, ROOT);
    assert.equal(createResult.ok, false);
    if (createResult.ok) return;
    assert.match(createResult.message, /cannot create task branch.*switch refused/i);
    assert.equal(createFailure.git.currentBranch, "main");
    assert.equal(createFailure.git.calls.deleteLocalBranch.length, 0);
  });

  it("fails when branch listing or switching to the target branch fails", async () => {
    const branchList = setup();
    branchList.git.branchNamesError = "branch listing failed";
    const branchListResult = await startStory(branchList.deps, ROOT);
    assert.equal(branchListResult.ok, false);
    if (branchListResult.ok) return;
    assert.match(
      branchListResult.message,
      /cannot list branches for origin.*branch listing failed/i,
    );

    const switchTarget = setup({
      branchNames: ["main", "feature"],
      currentBranch: "feature",
      refs: { "refs/heads/feature": "feature-sha" },
    });
    switchTarget.git.switchError = "checkout refused";
    const switchResult = await startStory(switchTarget.deps, ROOT);
    assert.equal(switchResult.ok, false);
    if (switchResult.ok) return;
    assert.match(switchResult.message, /cannot switch to main.*checkout refused/i);
    assert.equal(switchTarget.git.calls.createLocalBranch.length, 0);
    assert.equal(switchTarget.git.calls.deleteLocalBranch.length, 0);
  });
});

const TASK_BRANCH = "task/1-walking-skeleton";

function activeStoryState(overrides: Record<string, unknown> = {}): string {
  return activeState({
    activeStory: {
      id: 1,
      title: "Walking skeleton",
      type: "behavior",
      branch: TASK_BRANCH,
    },
    reviewRound: {
      storyId: 1,
      round: 1,
      commit: MAIN_SHA,
      configHash: "a".repeat(64),
      packetFiles: [".loomcode/evidence/1/review/round-1/packet.md"],
      openedAt: "2026-12-29T08:00:00.000Z",
    },
    ...overrides,
  });
}

function abortSetup(
  options: SetupOptions & { remoteTaskBranch?: boolean; localTaskBranch?: boolean } = {},
) {
  const remoteTaskBranch = options.remoteTaskBranch ?? true;
  const localTaskBranch = options.localTaskBranch ?? true;
  const refs: Record<string, string> = {
    [`refs/heads/${RELEASE}`]: RELEASE_SHA,
    "refs/remotes/origin/release/v0.1.0": RELEASE_SHA,
    ...(localTaskBranch ? { [`refs/heads/${TASK_BRANCH}`]: "task-sha" } : {}),
    ...(remoteTaskBranch ? { [`refs/remotes/origin/${TASK_BRANCH}`]: "task-sha" } : {}),
    ...options.refs,
  };
  const setupResult = setup({
    currentBranch: TASK_BRANCH,
    branchNames: ["main", RELEASE, TASK_BRANCH],
    stateText: options.stateText ?? activeStoryState(),
    ...options,
    refs,
  });
  setupResult.fs.seedFile(`${ROOT}/.loomcode/evidence/1/review-1.json`, '{"preserved":true}\n');
  return setupResult;
}

function stateOf(fs: InMemoryFs): Record<string, unknown> {
  return JSON.parse(fs.file(`${ROOT}/.loomcode/state.json`) ?? "{}") as Record<string, unknown>;
}

describe("app/story abortStory", () => {
  it("aborts the active story, returns to the release branch, deletes task branches, and clears state", async () => {
    const { fs, git, deps } = abortSetup();
    const result = await abortStory(deps, `${ROOT}/nested`);

    assert.equal(result.ok, true, result.ok ? "" : result.message);
    if (!result.ok) return;
    assert.equal(result.status, "aborted");
    assert.equal(result.root, ROOT);
    assert.equal(result.remote, "origin");
    assert.equal(result.releaseBranch, RELEASE);
    assert.equal(result.story.id, 1);
    assert.equal(result.story.title, "Walking skeleton");
    assert.equal(result.story.type, "behavior");
    assert.equal(result.story.branch, TASK_BRANCH);
    assert.equal(result.switchedToReleaseBranch, true);
    assert.equal(result.deletedLocalBranch, true);
    assert.equal(result.deletedRemoteBranch, true);

    assert.equal(git.currentBranch, RELEASE);
    assert.deepEqual(git.calls.switchBranch, [{ cwd: ROOT, branch: RELEASE }]);
    assert.deepEqual(git.calls.deleteLocalBranch, [{ cwd: ROOT, branch: TASK_BRANCH }]);
    assert.deepEqual(git.calls.deleteRemoteBranch, [
      { cwd: ROOT, remote: "origin", branch: TASK_BRANCH },
    ]);
    assert.equal(await git.resolveRef(ROOT, `refs/heads/${TASK_BRANCH}`), null);
    assert.equal(await git.resolveRef(ROOT, `refs/remotes/origin/${TASK_BRANCH}`), null);
    const state = stateOf(fs);
    assert.equal(state.activeStory, null);
    assert.equal(state.reviewRound, null);
    assert.equal(state.releaseBranch, RELEASE);
    assert.equal(state.releaseRun, null);
    assert.equal(fs.file(`${ROOT}/.loomcode/evidence/1/review-1.json`), '{"preserved":true}\n');
  });

  it("tolerates missing local or remote task branches and already being on the release branch", async () => {
    const noRemote = abortSetup({ remoteTaskBranch: false });
    const noRemoteResult = await abortStory(noRemote.deps, ROOT);
    assert.equal(noRemoteResult.ok, true, noRemoteResult.ok ? "" : noRemoteResult.message);
    if (noRemoteResult.ok) {
      assert.equal(noRemoteResult.deletedRemoteBranch, false);
      assert.equal(noRemoteResult.deletedLocalBranch, true);
    }
    assert.equal(noRemote.git.calls.deleteRemoteBranch.length, 0);
    assert.equal(noRemote.git.calls.getRemoteBranchSha[0]?.branch, TASK_BRANCH);

    const noLocal = abortSetup({ localTaskBranch: false });
    const noLocalResult = await abortStory(noLocal.deps, ROOT);
    assert.equal(noLocalResult.ok, true, noLocalResult.ok ? "" : noLocalResult.message);
    if (noLocalResult.ok) {
      assert.equal(noLocalResult.deletedLocalBranch, false);
      assert.equal(noLocalResult.deletedRemoteBranch, true);
    }
    assert.equal(noLocal.git.calls.deleteLocalBranch.length, 0);

    const onRelease = abortSetup({ currentBranch: RELEASE });
    const onReleaseResult = await abortStory(onRelease.deps, ROOT);
    assert.equal(onReleaseResult.ok, true, onReleaseResult.ok ? "" : onReleaseResult.message);
    if (onReleaseResult.ok) {
      assert.equal(onReleaseResult.switchedToReleaseBranch, false);
    }
    assert.equal(onRelease.git.calls.switchBranch.length, 0);
    assert.equal(noLocalResult.ok && noLocalResult.deletedLocalBranch, false);
  });

  it("fails closed without mutating branches or state when gates fail", async () => {
    const cases: Array<
      [SetupOptions & { remoteTaskBranch?: boolean; localTaskBranch?: boolean }, RegExp]
    > = [
      [{ workingTreeClean: false }, /uncommitted changes/i],
      [{ stateText: activeState() }, /No active story/i],
      [{ stateText: activeState({ releaseBranch: null, activeStory: null }) }, /No active story/i],
      [
        {
          stateText: JSON.stringify({
            schemaVersion: 1,
            releaseBranch: null,
            activeStory: {
              id: 1,
              title: "Walking skeleton",
              type: "behavior",
              branch: TASK_BRANCH,
            },
            releaseRun: null,
          }),
        },
        /release branch/i,
      ],
      [{ stateText: "{not json" }, /Invalid \.loomcode\/state\.json/i],
      [{ remotes: [] }, /No GitHub remote/i],
      [{ remotesError: "remote failure" }, /Cannot read Git remotes/i],
      [
        {
          remotes: [
            { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
            { name: "upstream", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
          ],
        },
        /multiple github remotes/i,
      ],
      [{ rootError: "git broken" }, /Cannot resolve repository root/i],
    ];
    for (const [options, expected] of cases) {
      const { fs, git, deps } = abortSetup(options);
      const before = fs.file(`${ROOT}/.loomcode/state.json`);
      const result = await abortStory(deps, ROOT);
      assert.equal(result.ok, false, String(expected));
      assert.match(result.ok ? "" : result.message, expected);
      assert.equal(git.calls.switchBranch.length, 0, String(expected));
      assert.equal(git.calls.deleteLocalBranch.length, 0, String(expected));
      assert.equal(git.calls.deleteRemoteBranch.length, 0, String(expected));
      assert.equal(fs.file(`${ROOT}/.loomcode/state.json`), before, String(expected));
    }

    const outside = await abortStory(
      { fs: new InMemoryFs(), git: new InMemoryGit(null, []), github: new InMemoryGitHub() },
      ROOT,
    );
    assert.equal(outside.ok, false);
    assert.match(outside.ok ? "" : outside.message, /Not a Git repository/i);
  });

  it("fails with context on branch operation errors and stays retryable", async () => {
    const switchFail = abortSetup();
    switchFail.git.switchError = "checkout refused";
    const switchResult = await abortStory(switchFail.deps, ROOT);
    assert.equal(switchResult.ok, false);
    assert.match(
      switchResult.ok ? "" : switchResult.message,
      /Cannot switch to release\/v0\.1\.0.*checkout refused/i,
    );
    assert.equal(switchFail.git.calls.deleteLocalBranch.length, 0);
    assert.notEqual(stateOf(switchFail.fs).activeStory, null);

    const resolveFail = abortSetup();
    resolveFail.git.resolveRefError = "resolve failed";
    const resolveResult = await abortStory(resolveFail.deps, ROOT);
    assert.equal(resolveResult.ok, false);
    assert.match(resolveResult.ok ? "" : resolveResult.message, /Cannot check whether branch/i);
    assert.notEqual(stateOf(resolveFail.fs).activeStory, null);

    const remoteCheckFail = abortSetup();
    remoteCheckFail.git.remoteBranchShaError = "ls-remote failed";
    const remoteCheckResult = await abortStory(remoteCheckFail.deps, ROOT);
    assert.equal(remoteCheckResult.ok, false);
    assert.match(
      remoteCheckResult.ok ? "" : remoteCheckResult.message,
      /Cannot check the remote branch/i,
    );

    const localDeleteFail = abortSetup();
    localDeleteFail.git.deleteBranchError = "locked";
    const localDeleteResult = await abortStory(localDeleteFail.deps, ROOT);
    assert.equal(localDeleteResult.ok, false);
    assert.match(
      localDeleteResult.ok ? "" : localDeleteResult.message,
      /Cannot delete local branch/i,
    );
    assert.equal(localDeleteFail.git.calls.deleteRemoteBranch.length, 0);
    assert.notEqual(stateOf(localDeleteFail.fs).activeStory, null);

    const remoteDeleteFail = abortSetup();
    remoteDeleteFail.git.deleteRemoteError = "protected";
    const remoteDeleteResult = await abortStory(remoteDeleteFail.deps, ROOT);
    assert.equal(remoteDeleteResult.ok, false);
    assert.match(
      remoteDeleteResult.ok ? "" : remoteDeleteResult.message,
      /Cannot delete remote branch/i,
    );
    assert.notEqual(stateOf(remoteDeleteFail.fs).activeStory, null);
    assert.equal(remoteDeleteFail.git.currentBranch, RELEASE);

    // Retry after the partial failure only performs the remaining steps.
    remoteDeleteFail.git.deleteRemoteError = null;
    const retryResult = await abortStory(remoteDeleteFail.deps, ROOT);
    assert.equal(retryResult.ok, true, retryResult.ok ? "" : retryResult.message);
    if (retryResult.ok) {
      assert.equal(retryResult.switchedToReleaseBranch, false);
      assert.equal(retryResult.deletedLocalBranch, false);
      assert.equal(retryResult.deletedRemoteBranch, true);
    }
    assert.equal(stateOf(remoteDeleteFail.fs).activeStory, null);
    assert.equal(stateOf(remoteDeleteFail.fs).reviewRound, null);
  });

  it("keeps branch deletions idempotent when state writing fails", async () => {
    const { fs, git, deps } = abortSetup();
    fs.writeError = "disk full";
    const first = await abortStory(deps, ROOT);
    assert.equal(first.ok, false);
    assert.match(
      first.ok ? "" : first.message,
      /Failed to write \.loomcode\/state\.json.*disk full/i,
    );
    assert.notEqual(stateOf(fs).activeStory, null);
    assert.equal(git.currentBranch, RELEASE);

    fs.writeError = null;
    const retry = await abortStory(deps, ROOT);
    assert.equal(retry.ok, true, retry.ok ? "" : retry.message);
    if (retry.ok) {
      assert.equal(retry.deletedLocalBranch, false);
      assert.equal(retry.deletedRemoteBranch, false);
    }
    assert.equal(stateOf(fs).activeStory, null);
    assert.equal(stateOf(fs).reviewRound, null);
    assert.equal(git.calls.deleteLocalBranch.length, 1);
    assert.equal(git.calls.deleteRemoteBranch.length, 1);
  });
});
