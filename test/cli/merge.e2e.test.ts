import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hashConfig } from "../../src/core/config.ts";
import {
  serializeRedTestEvidence,
  serializeReviewVerdictEvidence,
  type ReviewFinding,
  type ReviewVerdictEvidence,
  type RedTestEvidence,
} from "../../src/core/evidence.ts";
import { installFakeGh } from "../helpers/fake-gh-install.ts";
import {
  REVIEW_BRANCH,
  REVIEW_RELEASE,
  REVIEW_STORY_ID,
  cleanupReviewRepo,
  configText,
  readFakeGhState,
  readStateFile,
  repoRoot,
  runReviewCli,
  setupReviewRepo,
  type ReviewRepo,
} from "../helpers/review-fixture.ts";
import { makeTempDir, removeTempDir, runGit } from "../helpers/temp.ts";

const PR_URL = "https://github.com/acme/loomcode/pull/1";
const repos: ReviewRepo[] = [];
const dirs: string[] = [];
let fakeGhBinDir: string | null = null;
let originalPath: string | undefined;

before(async () => {
  originalPath = process.env.PATH;
  const fakeGh = await installFakeGh();
  fakeGhBinDir = fakeGh.binDir;
  process.env.PATH = fakeGh.env.PATH;
});

afterEach(async () => {
  delete process.env.FAKE_GH_FAIL;
  delete process.env.FAKE_GH_FAIL_MODE;
  delete process.env.FAKE_GH_FAIL_MESSAGE;
  delete process.env.FAKE_GH_LOG;
  await Promise.all(repos.splice(0).map(cleanupReviewRepo));
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

after(async () => {
  delete process.env.FAKE_GH_FAIL;
  delete process.env.FAKE_GH_FAIL_MODE;
  delete process.env.FAKE_GH_FAIL_MESSAGE;
  delete process.env.FAKE_GH_LOG;
  if (originalPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = originalPath;
  }
  if (fakeGhBinDir !== null) {
    await removeTempDir(fakeGhBinDir);
  }
});

async function repo(options: Parameters<typeof setupReviewRepo>[0] = {}): Promise<ReviewRepo> {
  const created = await setupReviewRepo(options);
  repos.push(created);
  return created;
}

function reviewEvidence(overrides: Partial<ReviewVerdictEvidence> = {}): ReviewVerdictEvidence {
  return {
    schemaVersion: 1,
    storyId: REVIEW_STORY_ID,
    commit: "0".repeat(40),
    configHash: hashConfig(configText()),
    recordedAt: "2026-12-29T08:00:00.000Z",
    round: 1,
    agentId: "agent-review-1",
    agentType: "loomcode:reviewer",
    verdict: "PASS",
    findings: [],
    ...overrides,
  };
}

async function seedReviewEvidence(
  dir: string,
  head: string,
  overrides: Partial<ReviewVerdictEvidence> = {},
): Promise<void> {
  await mkdir(join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}`), { recursive: true });
  await writeFile(
    join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}/review-1.json`),
    serializeReviewVerdictEvidence(reviewEvidence({ commit: head, ...overrides })),
  );
}

async function seedRedEvidence(dir: string, head: string): Promise<void> {
  const evidence: RedTestEvidence = {
    schemaVersion: 1,
    storyId: REVIEW_STORY_ID,
    commit: head,
    configHash: hashConfig(configText()),
    recordedAt: "2026-12-29T07:00:00.000Z",
    failedChecks: [
      {
        name: "test",
        kind: "test",
        command: "test -f changed.txt",
        exitCode: 1,
        stdoutDigest: "e".repeat(64),
        stderrDigest: "f".repeat(64),
      },
    ],
  };
  await mkdir(join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}`), { recursive: true });
  await writeFile(
    join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}/red.json`),
    serializeRedTestEvidence(evidence),
  );
}

async function readGhLog(path: string): Promise<string[][]> {
  const raw = await readFile(path, "utf8");
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => (JSON.parse(line) as { args: string[] }).args);
}

async function assertPullRequestStillOpen(dir: string): Promise<void> {
  const state = await readFakeGhState(dir);
  assert.equal(state.pullRequests.length, 1);
  assert.equal(state.pullRequests[0]?.state ?? "open", "open");
  assert.equal(state.pullRequests[0]?.mergeCommit, null);
}

async function assertStoryStillActive(dir: string): Promise<void> {
  const state = await readStateFile(dir);
  const active = state.activeStory as Record<string, unknown> | null;
  assert.equal(active?.id, REVIEW_STORY_ID);
  assert.equal((await runGit(["branch", "--show-current"], dir)).stdout.trim(), REVIEW_BRANCH);
}

describe("cli merge e2e", () => {
  it("merges the story pull request with a merge commit, syncs the release branch, cleans up, clears state, and stops", async () => {
    const { dir, origin, head } = await repo({ storyType: "behavior" });
    await seedRedEvidence(dir, head);
    await seedReviewEvidence(dir, head);
    const logPath = join(dir, ".git/fake-gh.log");
    process.env.FAKE_GH_LOG = logPath;

    const result = await runReviewCli(dir, "merge");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Merged story 11 pull request #1/);
    assert.ok(result.stdout.includes(PR_URL));
    assert.match(result.stdout, /Merge commit: ([0-9a-f]{40})/);
    assert.match(result.stdout, new RegExp(`Synced ${REVIEW_RELEASE.replace("/", "\\/")}`));
    assert.match(result.stdout, /local task branch .*deleted/i);
    assert.match(result.stdout, /remote task branch .*deleted/i);
    assert.match(result.stdout, /Cleared activeStory and reviewRound/);
    assert.ok(result.stdout.includes(`.loomcode/evidence/${REVIEW_STORY_ID}/`));
    assert.match(result.stdout, /PR review comment/i);
    assert.match(result.stdout, /Stopped after this merged story/);

    const ghState = await readFakeGhState(dir);
    const mergedPr = ghState.pullRequests[0];
    assert.equal(mergedPr?.state, "merged");
    const mergeCommitOid = mergedPr?.mergeCommit?.oid;
    assert.match(mergeCommitOid ?? "", /^[0-9a-f]{40}$/);

    const currentBranch = (await runGit(["branch", "--show-current"], dir)).stdout.trim();
    assert.equal(currentBranch, REVIEW_RELEASE);
    assert.equal((await runGit(["branch", "--list", REVIEW_BRANCH], dir)).stdout.trim(), "");
    const remoteRefs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(remoteRefs.stdout, /refs\/heads\/task\//);
    assert.equal(
      (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim(),
      (await runGit(["rev-parse", `refs/remotes/origin/${REVIEW_RELEASE}`], dir)).stdout.trim(),
    );

    const commitObject = await runGit(["cat-file", "-p", mergeCommitOid ?? ""], dir);
    assert.equal(commitObject.code, 0, commitObject.stderr);
    assert.equal(
      commitObject.stdout.split("\n").filter((line) => line.startsWith("parent ")).length,
      2,
    );
    const ancestor = await runGit(["merge-base", "--is-ancestor", head, mergeCommitOid ?? ""], dir);
    assert.equal(ancestor.code, 0, ancestor.stderr);
    assert.doesNotMatch(commitObject.stdout, /LoomCode-Story/);

    const state = await readStateFile(dir);
    assert.equal(state.activeStory, null);
    assert.equal(state.reviewRound, null);
    assert.equal(state.releaseBranch, REVIEW_RELEASE);
    assert.equal(
      await readFile(
        join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}/verification.json`),
        "utf8",
      ).then((text) => text.length > 0),
      true,
    );
    assert.equal(
      await readFile(join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}/review-1.json`), "utf8").then(
        (text) => text.length > 0,
      ),
      true,
    );
    assert.equal(
      await readFile(join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}/red.json`), "utf8").then(
        (text) => text.length > 0,
      ),
      true,
    );

    const log = await readGhLog(logPath);
    assert.ok(
      log.some(
        (args) =>
          args[0] === "pr" &&
          args[1] === "merge" &&
          args.includes("--merge") &&
          args.includes("--match-head-commit") &&
          args.includes(head),
      ),
      `gh pr merge invoked with exact head: ${JSON.stringify(log)}`,
    );
  });

  it("refuses to merge without a valid latest review verdict", async () => {
    const noVerdict = await repo();
    const missing = await runReviewCli(noVerdict.dir, "merge");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no recorded review verdict/i);
    await assertPullRequestStillOpen(noVerdict.dir);
    await assertStoryStillActive(noVerdict.dir);

    const blocking = await repo();
    const finding: ReviewFinding = {
      severity: "blocking",
      category: "correctness",
      summary: "The merge target is wrong.",
      citation: "src/app/merge.ts:1",
    };
    await seedReviewEvidence(blocking.dir, blocking.head, {
      verdict: "BLOCKING",
      findings: [finding],
    });
    const blockingResult = await runReviewCli(blocking.dir, "merge");
    assert.equal(blockingResult.code, 1);
    assert.match(blockingResult.stderr, /blocking/i);
    await assertPullRequestStillOpen(blocking.dir);

    const stale = await repo();
    await seedReviewEvidence(stale.dir, "a".repeat(40));
    const staleResult = await runReviewCli(stale.dir, "merge");
    assert.equal(staleResult.code, 1);
    assert.match(staleResult.stderr, /commit/i);
    await assertPullRequestStillOpen(stale.dir);
  });

  it("refuses to merge while a review round is open and before any GitHub query", async () => {
    const { dir } = await repo();
    const opened = await runReviewCli(dir, "review");
    assert.equal(opened.code, 0, opened.stderr);
    const logPath = join(dir, ".git/fake-gh.log");
    process.env.FAKE_GH_LOG = logPath;

    const result = await runReviewCli(dir, "merge");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /review round 1.*still open|still open.*review round/i);
    await assertPullRequestStillOpen(dir);
    const log = await readGhLog(logPath).catch(() => []);
    assert.equal(
      log.some((args) => args[0] === "pr" && (args[1] === "view" || args[1] === "merge")),
      false,
    );
  });

  it("requires red-test evidence for behavior stories before merging", async () => {
    const { dir, head } = await repo({ storyType: "behavior" });
    await rm(join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}/red.json`));
    await seedReviewEvidence(dir, head);
    const result = await runReviewCli(dir, "merge");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /red-test evidence/i);
    await assertPullRequestStillOpen(dir);
    await assertStoryStillActive(dir);
  });

  it("refuses merges with protected path changes before any GitHub pull request query", async () => {
    const { dir } = await repo();
    await writeFile(join(dir, "docs/backlog.md"), "# Backlog\n\nChanged on task branch.\n");
    assert.equal((await runGit(["add", "docs/backlog.md"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "touch backlog"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", REVIEW_BRANCH], dir)).code, 0);
    const verified = await runReviewCli(dir, "verify");
    assert.equal(verified.code, 0, verified.stderr);
    const newHead = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    await seedReviewEvidence(dir, newHead);
    const logPath = join(dir, ".git/fake-gh.log");
    process.env.FAKE_GH_LOG = logPath;

    const result = await runReviewCli(dir, "merge");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /docs\/backlog\.md/);
    await assertPullRequestStillOpen(dir);
    const log = await readGhLog(logPath).catch(() => []);
    assert.equal(
      log.some((args) => args[0] === "pr" && (args[1] === "view" || args[1] === "merge")),
      false,
    );
  });

  it("fails before merging when the pull request head commit is stale or no open PR exists", async () => {
    const staleHead = await repo();
    await writeFile(join(staleHead.dir, "extra.txt"), "extra\n");
    assert.equal((await runGit(["add", "extra.txt"], staleHead.dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "later work"], staleHead.dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", REVIEW_BRANCH], staleHead.dir)).code, 0);
    const verified = await runReviewCli(staleHead.dir, "verify");
    assert.equal(verified.code, 0, verified.stderr);
    const newHead = (await runGit(["rev-parse", "HEAD"], staleHead.dir)).stdout.trim();
    await seedReviewEvidence(staleHead.dir, newHead);
    const staleState = await readFakeGhState(staleHead.dir);
    assert.equal(staleState.pullRequests[0]?.headOid, staleHead.head);
    const logPath = join(staleHead.dir, ".git/fake-gh.log");
    process.env.FAKE_GH_LOG = logPath;

    const stale = await runReviewCli(staleHead.dir, "merge");
    assert.equal(stale.code, 1);
    assert.match(stale.stderr, /head commit|headRefOid|does not match|verified commit/i);
    await assertPullRequestStillOpen(staleHead.dir);
    const log = await readGhLog(logPath).catch(() => []);
    assert.equal(
      log.some((args) => args[0] === "pr" && args[1] === "merge"),
      false,
    );

    const noPr = await repo();
    await seedReviewEvidence(noPr.dir, noPr.head);
    const statePath = join(noPr.dir, ".git/loomcode-fake-gh.json");
    const ghState = await readFakeGhState(noPr.dir);
    await writeFile(statePath, `${JSON.stringify({ ...ghState, pullRequests: [] }, null, 2)}\n`);
    const missing = await runReviewCli(noPr.dir, "merge");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no open pull request/i);
    await assertStoryStillActive(noPr.dir);
  });

  it("reports repository settings when GitHub disallows merge commits and never squashes", async () => {
    const { dir, head } = await repo();
    await seedReviewEvidence(dir, head);
    process.env.FAKE_GH_FAIL = "merge";
    process.env.FAKE_GH_FAIL_MESSAGE = "GraphQL: Merge commits are not allowed on this repository.";
    const logPath = join(dir, ".git/fake-gh.log");
    process.env.FAKE_GH_LOG = logPath;

    const result = await runReviewCli(dir, "merge");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /repository settings/i);
    assert.match(result.stderr, /merge commits/i);
    assert.match(result.stderr, /does not squash/i);
    await assertPullRequestStillOpen(dir);
    await assertStoryStillActive(dir);
    const log = await readGhLog(logPath);
    assert.ok(
      log.some(
        (args) =>
          args[0] === "pr" &&
          args[1] === "merge" &&
          args.includes("--merge") &&
          !args.includes("--squash"),
      ),
    );
  });

  it("rejects unknown merge options and non-repository directories", async () => {
    const unknown = await runReviewCli(repoRoot, "merge", "--bogus");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Unknown option: --bogus/);
    assert.match(unknown.stderr, /Usage: loomcode/);

    const outside = await makeTempDir();
    dirs.push(outside);
    const notRepo = await runReviewCli(outside, "merge");
    assert.equal(notRepo.code, 1);
    assert.match(notRepo.stderr, /Not a Git repository/i);
  });
});
