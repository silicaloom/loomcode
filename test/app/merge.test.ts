import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeStory } from "../../src/app/merge.ts";
import { hashConfig } from "../../src/core/config.ts";
import {
  serializeRedTestEvidence,
  serializeReviewVerdictEvidence,
  serializeVerificationEvidence,
  type ReviewFinding,
  type ReviewVerdictEvidence,
  type RedTestEvidence,
  type VerificationEvidence,
} from "../../src/core/evidence.ts";
import type {
  GetPullRequestInput,
  MergedPullRequest,
  PullRequestDetails,
} from "../../src/ports/github.ts";
import type { GitRemote } from "../../src/ports/git.ts";
import {
  InMemoryFs,
  InMemoryGit,
  InMemoryGitHub,
  type StoredPullRequest,
} from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const STORY_ID = 18;
const BRANCH = "task/18-exact-sha-merge";
const RELEASE = "release/v0.1.0";
const BASE_REF = `refs/remotes/origin/${RELEASE}`;
const BASE_SHA = "0".repeat(40);
const HEAD_SHA = "1".repeat(40);
const RED_SHA = "2".repeat(40);
const RELEASE_HEAD_SHA = "4".repeat(40);
const MERGE_SHA = "f".repeat(40);
const GITHUB_URL = "https://github.com/acme/loomcode.git";
const REPOSITORY = "acme/loomcode";
const PR_NUMBER = 7;
const PR_URL = `https://github.com/${REPOSITORY}/pull/${PR_NUMBER}`;

const CONFIG_TEXT = `${JSON.stringify(
  {
    checks: [
      { name: "test", kind: "test", command: "npm test" },
      { name: "lint", kind: "lint", command: "npm run lint" },
    ],
    coverageTarget: 90,
    secretScan: true,
    versionFiles: [],
    initialVersion: "v0.1.0",
  },
  null,
  2,
)}\n`;

function reviewEvidence(overrides: Partial<ReviewVerdictEvidence> = {}): ReviewVerdictEvidence {
  return {
    schemaVersion: 1,
    storyId: STORY_ID,
    commit: HEAD_SHA,
    configHash: hashConfig(CONFIG_TEXT),
    recordedAt: "2026-12-29T08:00:00.000Z",
    round: 1,
    agentId: "agent-review-1",
    agentType: "loomcode:reviewer",
    verdict: "PASS",
    findings: [],
    ...overrides,
  };
}

function verificationEvidence(overrides: Partial<VerificationEvidence> = {}): VerificationEvidence {
  return {
    schemaVersion: 1,
    storyId: STORY_ID,
    commit: HEAD_SHA,
    configHash: hashConfig(CONFIG_TEXT),
    recordedAt: "2026-12-29T08:00:00.000Z",
    checks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 0,
        stdoutDigest: "a".repeat(64),
        stderrDigest: "b".repeat(64),
      },
      {
        name: "lint",
        kind: "lint",
        command: "npm run lint",
        exitCode: 0,
        stdoutDigest: "c".repeat(64),
        stderrDigest: "d".repeat(64),
      },
    ],
    ...overrides,
  };
}

function redEvidence(overrides: Partial<RedTestEvidence> = {}): RedTestEvidence {
  return {
    schemaVersion: 1,
    storyId: STORY_ID,
    commit: RED_SHA,
    configHash: hashConfig(CONFIG_TEXT),
    recordedAt: "2026-12-29T07:00:00.000Z",
    failedChecks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 1,
        stdoutDigest: "e".repeat(64),
        stderrDigest: "f".repeat(64),
      },
    ],
    ...overrides,
  };
}

function stateJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      releaseBranch: RELEASE,
      activeStory: {
        id: STORY_ID,
        title: "Exact-SHA story merge",
        type: "behavior",
        branch: BRANCH,
      },
      releaseRun: null,
      reviewRound: null,
      ...overrides,
    },
    null,
    2,
  );
}

interface SetupOptions {
  storyType?: "behavior" | "refactor" | "docs";
  stateText?: string | null;
  stateOverrides?: Record<string, unknown>;
  verification?: string | null;
  red?: string | null;
  reviews?: Record<number, string>;
  openPr?: boolean;
  prOverrides?: Partial<StoredPullRequest>;
  currentBranch?: string | null;
  workingTreeClean?: boolean;
  remotes?: GitRemote[];
  refs?: Record<string, string | undefined>;
  reachableShas?: string[];
  changedPaths?: string[];
  onMerge?: (git: InMemoryGit, mergeCommitOid: string) => void;
  getPullRequestAfterMerge?: (details: PullRequestDetails) => PullRequestDetails;
  listMergedPullRequestsAfterMerge?: () => MergedPullRequest[];
}

function setup(options: SetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  fs.seedFile(`${ROOT}/loomcode.config.json`, CONFIG_TEXT);
  fs.seedDir(`${ROOT}/.loomcode`);
  fs.seedDir(`${ROOT}/.loomcode/evidence`);
  if (options.stateText === null) {
    // no state file
  } else if (options.stateText !== undefined) {
    fs.seedFile(`${ROOT}/.loomcode/state.json`, options.stateText);
  } else {
    const stateOverrides = options.stateOverrides ?? {};
    if (options.storyType !== undefined && stateOverrides.activeStory === undefined) {
      stateOverrides.activeStory = {
        id: STORY_ID,
        title: "Exact-SHA story merge",
        type: options.storyType,
        branch: BRANCH,
      };
    }
    fs.seedFile(`${ROOT}/.loomcode/state.json`, stateJson(stateOverrides));
  }
  fs.seedDir(`${ROOT}/.loomcode/evidence/${STORY_ID}`);
  if (options.verification === null) {
    // absent
  } else if (options.verification !== undefined) {
    fs.seedFile(`${ROOT}/.loomcode/evidence/${STORY_ID}/verification.json`, options.verification);
  } else {
    fs.seedFile(
      `${ROOT}/.loomcode/evidence/${STORY_ID}/verification.json`,
      serializeVerificationEvidence(verificationEvidence()),
    );
  }
  if (options.red === null) {
    // absent
  } else if (options.red !== undefined) {
    fs.seedFile(`${ROOT}/.loomcode/evidence/${STORY_ID}/red.json`, options.red);
  } else {
    fs.seedFile(
      `${ROOT}/.loomcode/evidence/${STORY_ID}/red.json`,
      serializeRedTestEvidence(redEvidence()),
    );
  }
  const reviews = options.reviews ?? {
    1: serializeReviewVerdictEvidence(reviewEvidence()),
  };
  for (const [round, raw] of Object.entries(reviews)) {
    fs.seedFile(`${ROOT}/.loomcode/evidence/${STORY_ID}/review-${round}.json`, raw);
  }
  fs.seedFile(
    `${ROOT}/.loomcode/evidence/17/verification.json`,
    `${JSON.stringify({ previous: true })}\n`,
  );

  const remotes = options.remotes ?? [
    { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
  ];
  const rawRefs: Record<string, string | undefined> = {
    HEAD: HEAD_SHA,
    [`refs/heads/${BRANCH}`]: HEAD_SHA,
    [`refs/heads/${RELEASE}`]: BASE_SHA,
    [`refs/remotes/origin/${BRANCH}`]: HEAD_SHA,
    [BASE_REF]: BASE_SHA,
    ...(options.refs ?? {}),
  };
  const refs: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawRefs)) {
    if (value !== undefined) refs[key] = value;
  }
  const git = new InMemoryGit(
    ROOT,
    remotes.map((remote) => remote.fetchUrls[0] ?? ""),
    {
      currentBranch: options.currentBranch === undefined ? BRANCH : options.currentBranch,
      workingTreeClean: options.workingTreeClean ?? true,
      remotes,
      refs,
      reachableShas: options.reachableShas ?? [RED_SHA, BASE_SHA, MERGE_SHA],
      changedPaths: {
        [`${BASE_REF}...${HEAD_SHA}`]: options.changedPaths ?? ["src/app/merge.ts"],
      },
    },
  );

  const github = new InMemoryGitHub();
  github.prUrlPrefix = `https://github.com/${REPOSITORY}/pull`;
  github.nextNumber = PR_NUMBER + 1;
  github.nextMergeCommitOid = MERGE_SHA;
  if (options.openPr !== false) {
    github.openPullRequests.push({
      number: PR_NUMBER,
      url: PR_URL,
      repository: REPOSITORY,
      head: BRANCH,
      base: RELEASE,
      title: `Story ${STORY_ID}: Exact-SHA story merge`,
      body: "Story PR body\n",
      headOid: HEAD_SHA,
      state: "OPEN",
      ...options.prOverrides,
    });
  }
  github.onMerge = (input) => {
    if (options.onMerge !== undefined) {
      options.onMerge(git, github.nextMergeCommitOid);
      return;
    }
    assert.equal(input.expectedHeadOid, HEAD_SHA);
    git.refs.set(BASE_REF, RELEASE_HEAD_SHA);
  };
  if (options.getPullRequestAfterMerge !== undefined) {
    const transform = options.getPullRequestAfterMerge;
    const original = github.getPullRequest.bind(github);
    let calls = 0;
    github.getPullRequest = async (cwd: string, input: GetPullRequestInput) => {
      calls += 1;
      const details = await original(cwd, input);
      return calls === 1 ? details : transform(details);
    };
  }
  if (options.listMergedPullRequestsAfterMerge !== undefined) {
    const list = options.listMergedPullRequestsAfterMerge;
    const original = github.listMergedPullRequests.bind(github);
    github.listMergedPullRequests = async (cwd, input) => {
      const merged = await original(cwd, input);
      return merged.length === 0 ? merged : list();
    };
  }

  const deps = { fs, git, github };
  return { deps, fs, git, github };
}

describe("app/merge", () => {
  it("merges the exact verified head commit, syncs the release branch, cleans up, and clears state", async () => {
    const { deps, fs, git, github } = setup();
    const result = await mergeStory(deps, `${ROOT}/subdir`);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      remote: "origin",
      repository: REPOSITORY,
      story: {
        id: STORY_ID,
        title: "Exact-SHA story merge",
        type: "behavior",
        branch: BRANCH,
      },
      releaseBranch: RELEASE,
      prNumber: PR_NUMBER,
      prUrl: PR_URL,
      mergeCommitSha: MERGE_SHA,
      releaseHeadSha: RELEASE_HEAD_SHA,
      deletedLocalBranch: true,
      deletedRemoteBranch: true,
      stateCleared: true,
      evidenceDir: `.loomcode/evidence/${STORY_ID}`,
    });
    assert.deepEqual(github.calls.mergePullRequest, [
      {
        cwd: ROOT,
        input: { repository: REPOSITORY, number: PR_NUMBER, expectedHeadOid: HEAD_SHA },
      },
    ]);
    assert.equal(github.calls.getPullRequest.length, 2);
    assert.deepEqual(github.calls.getPullRequest[0]?.input, {
      repository: REPOSITORY,
      number: PR_NUMBER,
    });
    assert.deepEqual(github.calls.findOpenPullRequest[0]?.input, {
      repository: REPOSITORY,
      head: BRANCH,
      base: RELEASE,
    });
    assert.deepEqual(git.calls.fetchRemote, [
      { cwd: ROOT, remote: "origin" },
      { cwd: ROOT, remote: "origin" },
    ]);
    assert.deepEqual(git.calls.switchBranch, [{ cwd: ROOT, branch: RELEASE }]);
    assert.deepEqual(git.calls.syncBranchFromRemote, [
      { cwd: ROOT, remote: "origin", branch: RELEASE },
    ]);
    assert.equal(git.refs.get(`refs/heads/${RELEASE}`), RELEASE_HEAD_SHA);
    assert.equal(git.refs.has(`refs/heads/${BRANCH}`), false);
    assert.equal(git.refs.has(`refs/remotes/origin/${BRANCH}`), false);
    assert.deepEqual(git.calls.deleteLocalBranch, [{ cwd: ROOT, branch: BRANCH }]);
    assert.deepEqual(git.calls.deleteRemoteBranch, [
      { cwd: ROOT, remote: "origin", branch: BRANCH },
    ]);

    const state = JSON.parse(fs.file(`${ROOT}/.loomcode/state.json`) ?? "{}") as Record<
      string,
      unknown
    >;
    assert.equal(state.releaseBranch, RELEASE);
    assert.equal(state.activeStory, null);
    assert.equal(state.reviewRound, null);
    assert.equal(state.releaseRun, null);
    assert.equal(
      fs.file(`${ROOT}/.loomcode/evidence/${STORY_ID}/verification.json`) !== undefined,
      true,
    );
    assert.equal(
      fs.file(`${ROOT}/.loomcode/evidence/${STORY_ID}/review-1.json`) !== undefined,
      true,
    );
    assert.equal(
      fs.file(`${ROOT}/.loomcode/evidence/17/verification.json`),
      `${JSON.stringify({ previous: true })}\n`,
    );
  });

  it("allows a PASS verdict with advisory non-blocking findings", async () => {
    const finding: ReviewFinding = {
      severity: "non-blocking",
      category: "naming",
      summary: "Consider a clearer helper name.",
      citation: "src/app/merge.ts:1",
    };
    const { deps, github } = setup({
      reviews: {
        1: serializeReviewVerdictEvidence(reviewEvidence({ findings: [finding] })),
      },
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, true);
    assert.equal(github.calls.mergePullRequest.length, 1);
  });

  it("rejects merges without verification evidence for the current commit", async () => {
    const { deps, github } = setup({
      verification: serializeVerificationEvidence(verificationEvidence({ commit: "a".repeat(40) })),
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /verification evidence/i);
    assert.equal(github.calls.findOpenPullRequest.length, 0);
    assert.equal(github.calls.mergePullRequest.length, 0);
  });

  it("requires red-test evidence for behavior stories", async () => {
    const { deps, github } = setup({ red: null });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /red-test evidence/i);
    assert.equal(github.calls.mergePullRequest.length, 0);
  });

  it("does not require red-test evidence for refactor and docs stories", async () => {
    const refactor = setup({ storyType: "refactor", red: null });
    const refactorResult = await mergeStory(refactor.deps, ROOT);
    assert.equal(refactorResult.ok, true);

    const docs = setup({ storyType: "docs", red: null });
    const docsResult = await mergeStory(docs.deps, ROOT);
    assert.equal(docsResult.ok, true);
  });

  it("blocks merge while a review round is still open", async () => {
    const { deps, github } = setup({
      stateOverrides: {
        reviewRound: {
          storyId: STORY_ID,
          round: 1,
          commit: HEAD_SHA,
          configHash: hashConfig(CONFIG_TEXT),
          packetFiles: [`.loomcode/evidence/${STORY_ID}/review/round-1/packet.md`],
          openedAt: "2026-12-29T08:00:00.000Z",
        },
      },
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /review round 1.*still open|still open.*review round/i);
    assert.equal(github.calls.findOpenPullRequest.length, 0);
  });

  it("requires a recorded review verdict before merging", async () => {
    const { deps, github } = setup({ reviews: {} });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /no recorded review verdict/i);
    assert.equal(github.calls.mergePullRequest.length, 0);
  });

  it("blocks a BLOCKING latest verdict", async () => {
    const blockingFinding: ReviewFinding = {
      severity: "blocking",
      category: "correctness",
      summary: "Merge uses the wrong head commit.",
      citation: "src/app/merge.ts:1",
    };
    const { deps, github } = setup({
      reviews: {
        1: serializeReviewVerdictEvidence(
          reviewEvidence({ verdict: "BLOCKING", findings: [blockingFinding] }),
        ),
      },
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /blocking/i);
    assert.equal(github.calls.mergePullRequest.length, 0);
  });

  it("blocks a stale latest PASS verdict bound to another commit or config", async () => {
    const staleCommit = setup({
      reviews: {
        1: serializeReviewVerdictEvidence(reviewEvidence({ commit: "a".repeat(40) })),
      },
    });
    const staleCommitResult = await mergeStory(staleCommit.deps, ROOT);
    assert.equal(staleCommitResult.ok, false);
    if (!staleCommitResult.ok) {
      assert.match(staleCommitResult.message, /commit/i);
    }
    assert.equal(staleCommit.github.calls.mergePullRequest.length, 0);

    const staleConfig = setup({
      reviews: {
        1: serializeReviewVerdictEvidence(reviewEvidence({ configHash: "a".repeat(64) })),
      },
    });
    const staleConfigResult = await mergeStory(staleConfig.deps, ROOT);
    assert.equal(staleConfigResult.ok, false);
    if (!staleConfigResult.ok) {
      assert.match(staleConfigResult.message, /config/i);
    }
    assert.equal(staleConfig.github.calls.mergePullRequest.length, 0);
  });

  it("fails closed on corrupted review verdict evidence", async () => {
    const { deps, github } = setup({ reviews: { 1: "{not json" } });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /corrupted/i);
    assert.equal(github.calls.mergePullRequest.length, 0);
  });

  it("uses the latest recorded review verdict", async () => {
    const { deps, github } = setup({
      reviews: {
        1: serializeReviewVerdictEvidence(
          reviewEvidence({
            round: 1,
            verdict: "BLOCKING",
            findings: [
              {
                severity: "blocking",
                category: "tests",
                summary: "Missing test.",
                citation: "test/app/merge.test.ts:1",
              },
            ],
          }),
        ),
        2: serializeReviewVerdictEvidence(reviewEvidence({ round: 2 })),
      },
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, true);
    assert.equal(github.calls.mergePullRequest.length, 1);
  });

  it("runs the protected-path guard before any GitHub pull request query", async () => {
    const { deps, fs, github, git } = setup({
      changedPaths: ["src/app/merge.ts", "docs/backlog.md"],
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /docs\/backlog\.md/);
    assert.equal(github.calls.findOpenPullRequest.length, 0);
    assert.equal(github.calls.getPullRequest.length, 0);
    assert.equal(github.calls.mergePullRequest.length, 0);
    assert.equal(git.calls.syncBranchFromRemote.length, 0);
    assert.equal(fs.file(`${ROOT}/.loomcode/state.json`)?.includes(`"activeStory"`), true);
  });

  it("refuses merges when the remote task branch tip is not the verified HEAD", async () => {
    const { deps, github } = setup({
      refs: { [`refs/remotes/origin/${BRANCH}`]: "a".repeat(40) },
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /verified commit|tip/i);
    assert.equal(github.calls.findOpenPullRequest.length, 0);
  });

  it("fails closed when remotes do not identify one GitHub repository", async () => {
    const { deps, github } = setup({
      remotes: [
        {
          name: "origin",
          fetchUrls: ["https://github.com/acme/loomcode.git"],
          pushUrls: ["https://github.com/acme/other.git"],
        },
      ],
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /does not identify a single github repository/i);
    assert.equal(github.calls.findOpenPullRequest.length, 0);
  });

  it("fails closed when the release base ref is missing or the diff is empty", async () => {
    const missingBase = setup({ refs: { [BASE_REF]: undefined } });
    const missingBaseResult = await mergeStory(missingBase.deps, ROOT);
    assert.equal(missingBaseResult.ok, false);
    if (!missingBaseResult.ok) {
      assert.match(missingBaseResult.message, /base branch|does not exist/i);
    }
    assert.equal(missingBase.github.calls.mergePullRequest.length, 0);

    const emptyDiff = setup({ changedPaths: [] });
    const emptyDiffResult = await mergeStory(emptyDiff.deps, ROOT);
    assert.equal(emptyDiffResult.ok, false);
    if (!emptyDiffResult.ok) {
      assert.match(emptyDiffResult.message, /changed path/i);
    }
    assert.equal(emptyDiff.github.calls.mergePullRequest.length, 0);
  });

  it("fails before merging when no open story pull request exists", async () => {
    const { deps, github } = setup({ openPr: false });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /no open pull request/i);
    assert.equal(github.calls.mergePullRequest.length, 0);
  });

  it("fails before merging when the pull request details do not match the verified head", async () => {
    const { deps, github } = setup({ prOverrides: { headOid: "a".repeat(40) } });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /head commit|headRefOid|verified commit|does not match/i);
    assert.equal(github.calls.mergePullRequest.length, 0);
  });

  it("reports repository settings when merge commits are not allowed and does not squash", async () => {
    const { deps, fs, github } = setup();
    github.mergeError = "GraphQL: Merge commits are not allowed on this repository.";
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /repository settings/i);
    assert.match(result.message, /merge commits/i);
    assert.match(result.message, /does not squash/i);
    assert.equal(github.openPullRequests.length, 1);
    assert.equal(github.mergedPullRequests.length, 0);
    assert.equal(github.calls.updatePullRequest.length, 0);
    assert.equal(fs.file(`${ROOT}/.loomcode/state.json`)?.includes(`"activeStory"`), true);
  });

  it("names the merged pull request and merge commit when post-merge confirmation fails", async () => {
    const { deps } = setup({
      getPullRequestAfterMerge: (details) => ({ ...details, state: "OPEN", mergeCommitOid: null }),
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, new RegExp(`#${PR_NUMBER}`));
    assert.ok(result.message.includes(PR_URL));
    assert.ok(result.message.includes(MERGE_SHA));
    assert.match(result.message, /merged/i);
    assert.match(result.message, /not transactional|inspect/i);
  });

  it("fails post-merge confirmation when the merge commit is not reachable from the release head", async () => {
    const { deps, fs } = setup({ reachableShas: [RED_SHA, BASE_SHA] });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /reachable|ancestor/i);
    assert.ok(result.message.includes(PR_URL));
    assert.ok(result.message.includes(MERGE_SHA));
    assert.equal(fs.file(`${ROOT}/.loomcode/state.json`)?.includes(`"activeStory"`), true);
  });

  it("fails post-merge confirmation when merged pull requests do not complete the story", async () => {
    const { deps } = setup({ listMergedPullRequestsAfterMerge: () => [] });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /completed|completion/i);
    assert.ok(result.message.includes(PR_URL));
  });

  it("reports cleanup failures after the pull request is already merged", async () => {
    const { deps, git } = setup();
    git.deleteBranchError = "cannot delete branch";
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.ok(result.message.includes(PR_URL));
    assert.ok(result.message.includes(MERGE_SHA));
    assert.match(result.message, /cannot delete branch|cleanup|delete/i);
    assert.match(result.message, /not transactional|inspect/i);
  });

  it("tolerates task branches already removed after the merge", async () => {
    const { deps, git } = setup({
      onMerge: (memoryGit) => {
        memoryGit.refs.set(BASE_REF, RELEASE_HEAD_SHA);
        memoryGit.refs.delete(`refs/heads/${BRANCH}`);
        memoryGit.refs.delete(`refs/remotes/origin/${BRANCH}`);
      },
    });
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.deletedLocalBranch, false);
    assert.equal(result.deletedRemoteBranch, false);
    assert.equal(git.refs.has(`refs/heads/${BRANCH}`), false);
    assert.equal(git.refs.has(`refs/remotes/origin/${BRANCH}`), false);
  });

  it("fails closed on GitHub errors before the merge", async () => {
    const { deps, github } = setup();
    github.mergeError = "network unavailable";
    const result = await mergeStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /network unavailable/);
    assert.equal(github.mergedPullRequests.length, 0);
  });
});
