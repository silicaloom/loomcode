import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  APPROVAL_FILE,
  createApprovalRecord,
  serializeApprovalRecord,
  type ApprovalTarget,
} from "../../src/core/approval.ts";
import { createDefaultConfig, serializeConfig } from "../../src/core/config.ts";
import { installFakeGh } from "../helpers/fake-gh-install.ts";
import { makeTempDir, removeTempDir, runGit, runProcess } from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const cliPath = join(repoRoot, "src/cli.ts");
const fakeGhScript = join(repoRoot, "test/helpers/fake-gh.ts");
const GITHUB_REMOTE = "https://github.com/acme/loomcode.git";

const DEFAULT_BACKLOG = `# Backlog

| # | Story | Type | Scope |
| --- | --- | --- | --- |
| 1 | Walking skeleton | behavior | core |
| 2 | Story lifecycle | refactor | app |
| 3 | Release notes | docs | docs |
`;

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
  delete process.env.FAKE_GH_LIST_STDOUT;
  delete process.env.FAKE_GH_VIEW_STDOUT;
  delete process.env.FAKE_GH_CREATE_STDOUT;
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

after(async () => {
  delete process.env.FAKE_GH_FAIL;
  delete process.env.FAKE_GH_FAIL_MODE;
  delete process.env.FAKE_GH_FAIL_MESSAGE;
  delete process.env.FAKE_GH_LIST_STDOUT;
  delete process.env.FAKE_GH_VIEW_STDOUT;
  delete process.env.FAKE_GH_CREATE_STDOUT;
  if (originalPath === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = originalPath;
  }
  if (fakeGhBinDir !== null) {
    await removeTempDir(fakeGhBinDir);
  }
});

async function configureIdentity(dir: string): Promise<void> {
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test Developer"],
    ["commit.gpgsign", "false"],
  ] as const) {
    const result = await runGit(["config", key, value], dir);
    assert.equal(result.code, 0, result.stderr);
  }
}

function approvalContents(): Record<ApprovalTarget, string> {
  return {
    "docs/requirements.md": "# Requirements\n",
    "docs/architecture.md": "# Architecture\n",
    "loomcode.config.json": serializeConfig(createDefaultConfig()),
  };
}

async function setupRepo(
  options: { backlog?: string; branch?: string } = {},
): Promise<{ dir: string; origin: string; backlog: string }> {
  const backlog = options.backlog ?? DEFAULT_BACKLOG;
  const branch = options.branch ?? "main";
  const origin = await makeTempDir("loomcode-origin-");
  dirs.push(origin);
  assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
  assert.equal((await runGit(["symbolic-ref", "HEAD", `refs/heads/${branch}`], origin)).code, 0);

  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", branch], dir)).code, 0);
  await configureIdentity(dir);
  assert.equal((await runGit(["remote", "add", "origin", GITHUB_REMOTE], dir)).code, 0);
  assert.equal((await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir)).code, 0);
  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(join(dir, "docs/backlog.md"), backlog);
  const contents = approvalContents();
  for (const target of Object.keys(contents) as ApprovalTarget[]) {
    await writeFile(join(dir, target), contents[target]);
  }
  await writeFile(
    join(dir, APPROVAL_FILE),
    serializeApprovalRecord(createApprovalRecord(contents)),
  );
  await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "-u", "origin", branch], dir)).code, 0);
  return { dir, origin, backlog };
}

async function pushReleaseBranch(dir: string, branch = "release/v0.1.0"): Promise<void> {
  assert.equal((await runGit(["branch", branch, "main"], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "origin", branch], dir)).code, 0);
}

async function mergeStoryPullRequest(
  dir: string,
  storyId: number,
  baseBranch: string,
  options: { message?: string } = {},
): Promise<void> {
  const branch = `task/${storyId}-story-${storyId}`;
  assert.equal((await runGit(["checkout", "-q", baseBranch], dir)).code, 0);
  assert.equal((await runGit(["checkout", "-q", "-b", branch], dir)).code, 0);
  await writeFile(join(dir, `story-${storyId}.txt`), `story ${storyId}\n`);
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal(
    (await runGit(["commit", "-q", "-m", options.message ?? `story ${storyId} work`], dir)).code,
    0,
  );
  const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
  assert.equal((await runGit(["push", "-q", "-u", "origin", branch], dir)).code, 0);

  const created = await runProcess(
    process.execPath,
    [
      fakeGhScript,
      "pr",
      "create",
      "--repo",
      "acme/loomcode",
      "--base",
      baseBranch,
      "--head",
      branch,
      "--title",
      `Story ${storyId}`,
      "--body",
      `Story ${storyId} PR body\n`,
    ],
    dir,
  );
  assert.equal(created.code, 0, created.stderr);
  const url = created.stdout
    .trim()
    .split(/\s+/)
    .find((token) => token.includes("/pull/"));
  assert.ok(url !== undefined, `created PR URL in stdout: ${created.stdout}`);
  const number = /\/(\d+)$/.exec(url)?.[1];
  assert.ok(number !== undefined, `PR number in URL: ${url}`);

  const merged = await runProcess(
    process.execPath,
    [
      fakeGhScript,
      "pr",
      "merge",
      number,
      "--repo",
      "acme/loomcode",
      "--merge",
      "--match-head-commit",
      head,
    ],
    dir,
  );
  assert.equal(merged.code, 0, merged.stderr);

  assert.equal((await runGit(["checkout", "-q", baseBranch], dir)).code, 0);
  assert.equal((await runGit(["fetch", "-q", "origin"], dir)).code, 0);
  assert.equal((await runGit(["merge", "-q", "--ff-only", `origin/${baseBranch}`], dir)).code, 0);
  assert.equal((await runGit(["branch", "-D", branch], dir)).code, 0);
}

async function cloneOrigin(origin: string, branch: string): Promise<string> {
  const parent = await makeTempDir();
  dirs.push(parent);
  const clone = join(parent, "clone");
  const cloned = await runGit(["clone", "-q", "-b", branch, origin, clone], parent);
  assert.equal(cloned.code, 0, cloned.stderr);
  await configureIdentity(clone);
  return clone;
}

function runCli(cwd: string, ...args: string[]) {
  return runProcess(process.execPath, [cliPath, ...args], cwd);
}

describe("cli story e2e", () => {
  it("creates the first release branch from synced main and starts story 1", async () => {
    const { dir, origin } = await setupRepo();
    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 1: Walking skeleton/);
    assert.match(result.stdout, /branch task\/1-walking-skeleton/);
    assert.match(result.stdout, /base release\/v0\.1\.0 \(created from synced main\)/);
    assert.match(result.stdout, /remote origin/);

    const branch = await runGit(["branch", "--show-current"], dir);
    assert.equal(branch.stdout.trim(), "task/1-walking-skeleton");
    const remoteRefs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.match(remoteRefs.stdout, /refs\/heads\/release\/v0\.1\.0/);
    const status = await runGit(["status", "--porcelain"], dir);
    assert.equal(status.stdout, "");

    const state = JSON.parse(await readFile(join(dir, ".loomcode/state.json"), "utf8"));
    assert.deepEqual(state, {
      schemaVersion: 1,
      releaseBranch: "release/v0.1.0",
      activeStory: {
        id: 1,
        title: "Walking skeleton",
        type: "behavior",
        branch: "task/1-walking-skeleton",
      },
      releaseRun: null,
      reviewRound: null,
    });

    const second = await runCli(dir, "story");
    assert.equal(second.code, 1);
    assert.match(second.stderr, /story 1 is already in progress/i);
  });

  it("allows editing docs/backlog.md without invalidating approval", async () => {
    const { dir } = await setupRepo();
    await writeFile(
      join(dir, "docs/backlog.md"),
      DEFAULT_BACKLOG.replace("Walking skeleton", "Walking skeleton refined"),
    );
    assert.equal((await runGit(["add", "docs/backlog.md"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "docs: refine backlog"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 1: Walking skeleton refined/);
  });

  it("derives completion from merged story pull requests and clears a completed release run", async () => {
    const { dir } = await setupRepo();
    await pushReleaseBranch(dir);
    await mergeStoryPullRequest(dir, 1, "release/v0.1.0");
    await mergeStoryPullRequest(dir, 2, "release/v0.1.0");
    const stateDir = join(dir, ".loomcode");
    await mkdir(stateDir, { recursive: true });
    await writeFile(
      join(stateDir, "state.json"),
      JSON.stringify(
        {
          schemaVersion: 1,
          releaseBranch: "release/v0.1.0",
          activeStory: null,
          releaseRun: { status: "completed" },
        },
        null,
        2,
      ),
    );

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 3: Release notes/);
    assert.match(result.stdout, /branch task\/3-release-notes/);
    assert.match(result.stdout, /base release\/v0\.1\.0 \(synced from remote\)/);
    assert.match(result.stdout, /cleared completed release run record/);
    const state = JSON.parse(await readFile(join(dir, ".loomcode/state.json"), "utf8"));
    assert.equal(state.releaseRun, null);
    assert.equal(state.activeStory.id, 3);
  });

  it("ignores commit message trailers and reports all-complete", async () => {
    const { dir } = await setupRepo();
    await pushReleaseBranch(dir);
    assert.equal((await runGit(["checkout", "-q", "release/v0.1.0"], dir)).code, 0);
    await writeFile(join(dir, "direct.txt"), "direct\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal(
      (await runGit(["commit", "-q", "-m", "direct commit\n\nLoomCode-Story: 1"], dir)).code,
      0,
    );
    await mergeStoryPullRequest(dir, 1, "release/v0.1.0");
    await mergeStoryPullRequest(dir, 2, "release/v0.1.0");
    await mergeStoryPullRequest(dir, 3, "release/v0.1.0");

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      /All backlog stories are complete on release\/v0\.1\.0\. Run \/loomcode:release\./,
    );
    const branch = await runGit(["branch", "--show-current"], dir);
    assert.equal(branch.stdout.trim(), "release/v0.1.0");
  });

  it("ignores commit-message trailers when no merged pull requests exist", async () => {
    const { dir } = await setupRepo();
    await pushReleaseBranch(dir);
    assert.equal((await runGit(["checkout", "-q", "release/v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "-b", "feature-trailer"], dir)).code, 0);
    await writeFile(join(dir, "feature.txt"), "feature\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "feature work"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "release/v0.1.0"], dir)).code, 0);
    assert.equal(
      (
        await runGit(
          ["merge", "--no-ff", "-q", "-m", "Merge feature\n\nLoomCode-Story: 1", "feature-trailer"],
          dir,
        )
      ).code,
      0,
    );
    assert.equal((await runGit(["push", "-q", "origin", "release/v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["branch", "-D", "feature-trailer"], dir)).code, 0);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 1: Walking skeleton/);
    assert.match(result.stdout, /branch task\/1-walking-skeleton/);
  });

  it("fails closed when merged pull request listing fails or returns malformed records", async () => {
    const githubDown = await setupRepo();
    await pushReleaseBranch(githubDown.dir);
    process.env.FAKE_GH_FAIL = "list";
    const downResult = await runCli(githubDown.dir, "story");
    assert.equal(downResult.code, 1);
    assert.match(
      downResult.stderr,
      /cannot derive story progress.*fake gh simulated list failure/i,
    );
    assert.equal((await runGit(["branch", "--list", "task/*"], githubDown.dir)).stdout.trim(), "");
    delete process.env.FAKE_GH_FAIL;

    const nullMergeCommit = await setupRepo();
    await pushReleaseBranch(nullMergeCommit.dir);
    process.env.FAKE_GH_LIST_STDOUT = JSON.stringify([
      {
        number: 1,
        url: "https://github.com/acme/loomcode/pull/1",
        state: "MERGED",
        headRefName: "task/1-walking-skeleton",
        baseRefName: "release/v0.1.0",
        isCrossRepository: false,
        mergeCommit: null,
      },
    ]);
    const nullResult = await runCli(nullMergeCommit.dir, "story");
    assert.equal(nullResult.code, 1);
    assert.match(nullResult.stderr, /merge commit/i);
    assert.equal(
      (await runGit(["branch", "--list", "task/*"], nullMergeCommit.dir)).stdout.trim(),
      "",
    );
  });

  it("fails closed on cross-repository completion data", async () => {
    const { dir } = await setupRepo();
    await pushReleaseBranch(dir);
    process.env.FAKE_GH_LIST_STDOUT = JSON.stringify([
      {
        number: 1,
        url: "https://github.com/acme/loomcode/pull/1",
        state: "MERGED",
        headRefName: "task/1-walking-skeleton",
        baseRefName: "release/v0.1.0",
        isCrossRepository: true,
        mergeCommit: { oid: "a".repeat(40) },
      },
    ]);
    const result = await runCli(dir, "story");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /cross-repository/i);
    assert.equal((await runGit(["branch", "--list", "task/*"], dir)).stdout.trim(), "");
  });

  it("ignores merged pull requests whose merge commit is not reachable from the release head", async () => {
    const { dir } = await setupRepo();
    await pushReleaseBranch(dir);
    assert.equal((await runGit(["checkout", "-q", "-b", "side", "main"], dir)).code, 0);
    await writeFile(join(dir, "side.txt"), "side\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "side work"], dir)).code, 0);
    const sideSha = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    assert.equal((await runGit(["branch", "-D", "side"], dir)).code, 0);
    process.env.FAKE_GH_LIST_STDOUT = JSON.stringify([
      {
        number: 1,
        url: "https://github.com/acme/loomcode/pull/1",
        state: "MERGED",
        headRefName: "task/1-walking-skeleton",
        baseRefName: "release/v0.1.0",
        isCrossRepository: false,
        mergeCommit: { oid: sideSha },
      },
    ]);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 1: Walking skeleton/);
    assert.match(result.stdout, /branch task\/1-walking-skeleton/);
  });

  it("requires and validates the next version for a later release cycle", async () => {
    const { dir, origin } = await setupRepo();
    assert.equal((await runGit(["tag", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "v0.1.0"], dir)).code, 0);

    const missing = await runCli(dir, "story");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /provide the next release version with --version vX\.Y\.Z/i);

    const notGreater = await runCli(dir, "story", "--version", "v0.1.0");
    assert.equal(notGreater.code, 1);
    assert.match(notGreater.stderr, /greater than the highest existing tag v0\.1\.0/i);

    const bad = await runCli(dir, "story", "--version", "v0.2");
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Invalid release version 'v0\.2'/i);

    const result = await runCli(dir, "story", "--version", "v0.2.0");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 1: Walking skeleton/);
    assert.match(result.stdout, /base release\/v0\.2\.0 \(created from synced main\)/);
    const remoteRefs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.match(remoteRefs.stdout, /refs\/heads\/release\/v0\.2\.0/);

    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    await writeFile(
      join(dir, ".loomcode/state.json"),
      JSON.stringify({
        schemaVersion: 1,
        releaseBranch: "release/v0.2.0",
        activeStory: null,
        releaseRun: null,
      }),
    );
    const mismatchedRetry = await runCli(dir, "story", "--version", "v0.3.0");
    assert.equal(mismatchedRetry.code, 1);
    assert.match(mismatchedRetry.stderr, /active release branch is release\/v0\.2\.0/i);
  });

  it("excludes prior release history before the highest reachable remote tag", async () => {
    const { dir, origin } = await setupRepo();
    await pushReleaseBranch(dir);
    await mergeStoryPullRequest(dir, 1, "release/v0.1.0");
    assert.equal((await runGit(["tag", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "v0.1.0"], dir)).code, 0);
    const remoteTags = await runGit(["ls-remote", "--tags", origin], dir);
    assert.match(remoteTags.stdout, /refs\/tags\/v0\.1\.0/);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 1: Walking skeleton/);
    assert.match(result.stdout, /branch task\/1-walking-skeleton/);
  });

  it("ignores local-only version tags for first-cycle version selection", async () => {
    const { dir, origin } = await setupRepo();
    assert.equal((await runGit(["checkout", "-q", "-b", "side", "main"], dir)).code, 0);
    await writeFile(join(dir, "side.txt"), "side\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "side work"], dir)).code, 0);
    assert.equal((await runGit(["tag", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 1: Walking skeleton/);
    assert.match(result.stdout, /release\/v0\.1\.0 \(created from synced main\)/);
    const remoteTags = await runGit(["ls-remote", "--tags", origin], dir);
    assert.equal(remoteTags.stdout.trim(), "");
  });

  it("does not use local-only version tags as a progress base", async () => {
    const { dir } = await setupRepo();
    await pushReleaseBranch(dir);
    await mergeStoryPullRequest(dir, 1, "release/v0.1.0");
    assert.equal((await runGit(["tag", "v0.2.0"], dir)).code, 0);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Started story 2: Story lifecycle/);
    assert.match(result.stdout, /branch task\/2-story-lifecycle/);
  });

  it("fails closed when a version tag exists but is not reachable from the release branch", async () => {
    const { dir } = await setupRepo();
    await pushReleaseBranch(dir);
    assert.equal((await runGit(["checkout", "-q", "-b", "other", "main"], dir)).code, 0);
    await writeFile(join(dir, "other.txt"), "other\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "other"], dir)).code, 0);
    assert.equal((await runGit(["tag", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /none is reachable from the release branch/i);
  });

  it("refuses dirty trees, stale approval, invalid backlog, and incomplete release runs", async () => {
    const dirty = await setupRepo();
    await writeFile(join(dirty.dir, "untracked.txt"), "dirty\n");
    const dirtyResult = await runCli(dirty.dir, "story");
    assert.equal(dirtyResult.code, 1);
    assert.match(dirtyResult.stderr, /uncommitted changes/i);

    const stale = await setupRepo();
    await writeFile(join(stale.dir, "docs/requirements.md"), "# Changed\n");
    assert.equal((await runGit(["add", "docs/requirements.md"], stale.dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "change requirements"], stale.dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], stale.dir)).code, 0);
    const staleResult = await runCli(stale.dir, "story");
    assert.equal(staleResult.code, 1);
    assert.match(staleResult.stderr, /Approval is stale/);

    const badBacklog = await setupRepo({ backlog: "# Backlog\n\nNo table here.\n" });
    const badBacklogResult = await runCli(badBacklog.dir, "story");
    assert.equal(badBacklogResult.code, 1);
    assert.match(badBacklogResult.stderr, /Cannot parse docs\/backlog\.md/i);

    const incomplete = await setupRepo();
    await mkdir(join(incomplete.dir, ".loomcode"), { recursive: true });
    await writeFile(
      join(incomplete.dir, ".loomcode/state.json"),
      JSON.stringify({
        schemaVersion: 1,
        releaseBranch: "release/v0.1.0",
        activeStory: null,
        releaseRun: { status: "in-progress" },
      }),
    );
    const incompleteResult = await runCli(incomplete.dir, "story");
    assert.equal(incompleteResult.code, 1);
    assert.match(incompleteResult.stderr, /incomplete release run/i);
  });

  it("re-checks approval after syncing the active release branch", async () => {
    const { dir, origin } = await setupRepo();
    await pushReleaseBranch(dir);
    const clone = await cloneOrigin(origin, "release/v0.1.0");
    await writeFile(join(clone, "docs/requirements.md"), "# Unapproved change\n");
    assert.equal((await runGit(["add", "docs/requirements.md"], clone)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "unapproved"], clone)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "release/v0.1.0"], clone)).code, 0);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Approval is stale.*docs\/requirements\.md/);
    assert.equal((await runGit(["branch", "--show-current"], dir)).stdout.trim(), "main");
    assert.equal((await runGit(["branch", "--list", "task/*"], dir)).stdout.trim(), "");
    assert.equal(
      (await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], dir)).stdout.includes(
        "refs/heads/task/",
      ),
      false,
    );
    assert.equal(
      (await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin)).stdout.includes(
        "refs/heads/release/v0.1.0",
      ),
      true,
    );
  });

  it("re-checks approval after syncing main when creating a first release branch", async () => {
    const { dir, origin } = await setupRepo();
    const clone = await cloneOrigin(origin, "main");
    await writeFile(join(clone, "docs/requirements.md"), "# Unapproved main change\n");
    assert.equal((await runGit(["add", "docs/requirements.md"], clone)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "unapproved main"], clone)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], clone)).code, 0);

    const result = await runCli(dir, "story");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Approval is stale.*docs\/requirements\.md/);
    assert.equal((await runGit(["branch", "--show-current"], dir)).stdout.trim(), "main");
    const remoteHeads = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(remoteHeads.stdout, /release\/v0\.1\.0/);
    const localHeads = await runGit(["branch", "--list", "release/*"], dir);
    assert.equal(localHeads.stdout.trim(), "");
  });

  it("leaves no release branch behind when a new cycle fails progress derivation", async () => {
    const { dir, origin } = await setupRepo();
    assert.equal((await runGit(["checkout", "-q", "-b", "other", "main"], dir)).code, 0);
    await writeFile(join(dir, "other.txt"), "other\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "other"], dir)).code, 0);
    assert.equal((await runGit(["tag", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);

    const result = await runCli(dir, "story", "--version", "v0.2.0");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /none is reachable from the release branch/i);
    const localHeads = await runGit(["branch", "--list", "release/*"], dir);
    assert.equal(localHeads.stdout.trim(), "");
    const remoteHeads = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(remoteHeads.stdout, /release\/v0\.2\.0/);
  });

  it("reports all-complete without creating a release branch on a new cycle", async () => {
    const { dir, origin } = await setupRepo();
    await mergeStoryPullRequest(dir, 1, "main");
    await mergeStoryPullRequest(dir, 2, "main");
    await mergeStoryPullRequest(dir, 3, "main");

    const result = await runCli(dir, "story");
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      /All backlog stories are already complete on main; no release branch was created\./,
    );
    assert.equal((await runGit(["branch", "--show-current"], dir)).stdout.trim(), "main");
    const localHeads = await runGit(["branch", "--list", "release/*"], dir);
    assert.equal(localHeads.stdout.trim(), "");
    const remoteHeads = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(remoteHeads.stdout, /release\/v0\.1\.0/);
  });

  it("aborts the active story, cleans branches, clears state, and allows starting again", async () => {
    const { dir, origin } = await setupRepo();
    const started = await runCli(dir, "story");
    assert.equal(started.code, 0, started.stderr);
    await writeFile(join(dir, "work.txt"), "work\n");
    assert.equal((await runGit(["add", "work.txt"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "story work"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "HEAD"], dir)).code, 0);
    await mkdir(join(dir, ".loomcode/evidence/1"), { recursive: true });
    await writeFile(join(dir, ".loomcode/evidence/1/review-1.json"), '{"kept":true}\n');

    const aborted = await runCli(dir, "story", "--abort");
    assert.equal(aborted.code, 0, aborted.stderr);
    assert.match(aborted.stdout, /Aborted story 1: Walking skeleton/);
    assert.match(aborted.stdout, /branch task\/1-walking-skeleton/);
    assert.match(aborted.stdout, /release\/v0\.1\.0/);
    assert.match(aborted.stdout, /remote origin/);
    assert.match(aborted.stdout, /local task branch deleted/);
    assert.match(aborted.stdout, /remote task branch deleted/);

    assert.equal((await runGit(["branch", "--show-current"], dir)).stdout.trim(), "release/v0.1.0");
    assert.equal((await runGit(["branch", "--list", "task/*"], dir)).stdout.trim(), "");
    // Local tracking refs may remain until pruned; check the remote itself.
    const remoteHeads = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.equal(remoteHeads.stdout.includes("refs/heads/task/"), false);

    const state = JSON.parse(await readFile(join(dir, ".loomcode/state.json"), "utf8"));
    assert.equal(state.activeStory, null);
    assert.equal(state.reviewRound, null);
    assert.equal(state.releaseBranch, "release/v0.1.0");
    assert.equal(
      await readFile(join(dir, ".loomcode/evidence/1/review-1.json"), "utf8"),
      '{"kept":true}\n',
    );

    const secondAbort = await runCli(dir, "story", "--abort");
    assert.equal(secondAbort.code, 1);
    assert.match(secondAbort.stderr, /No active story/i);

    const restarted = await runCli(dir, "story");
    assert.equal(restarted.code, 0, restarted.stderr);
    assert.match(restarted.stdout, /Started story 1: Walking skeleton/);
    assert.equal(
      (await runGit(["branch", "--show-current"], dir)).stdout.trim(),
      "task/1-walking-skeleton",
    );
  });

  it("refuses to abort on a dirty tree or without a local remote task branch", async () => {
    const dirty = await setupRepo();
    assert.equal((await runCli(dirty.dir, "story")).code, 0);
    await writeFile(join(dirty.dir, "untracked.txt"), "dirty\n");
    const dirtyAbort = await runCli(dirty.dir, "story", "--abort");
    assert.equal(dirtyAbort.code, 1);
    assert.match(dirtyAbort.stderr, /uncommitted changes/i);
    assert.equal(
      (await runGit(["branch", "--show-current"], dirty.dir)).stdout.trim(),
      "task/1-walking-skeleton",
    );
    const dirtyState = JSON.parse(await readFile(join(dirty.dir, ".loomcode/state.json"), "utf8"));
    assert.equal(dirtyState.activeStory.id, 1);

    const unpushed = await setupRepo();
    assert.equal((await runCli(unpushed.dir, "story")).code, 0);
    const aborted = await runCli(unpushed.dir, "story", "--abort");
    assert.equal(aborted.code, 0, aborted.stderr);
    assert.match(aborted.stdout, /remote task branch not present/);
    assert.equal(
      (await runGit(["branch", "--show-current"], unpushed.dir)).stdout.trim(),
      "release/v0.1.0",
    );
  });

  it("rejects invalid story CLI options and non-repository directories", async () => {
    const unknown = await runCli(repoRoot, "story", "--bogus");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Unknown option: --bogus/);
    assert.match(unknown.stderr, /Usage: loomcode/);

    const missing = await runCli(repoRoot, "story", "--version");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Missing value for --version/);

    const duplicate = await runCli(repoRoot, "story", "--version", "v0.1.0", "--version", "v0.2.0");
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.stderr, /Duplicate option: --version/);

    const duplicateAbort = await runCli(repoRoot, "story", "--abort", "--abort");
    assert.equal(duplicateAbort.code, 1);
    assert.match(duplicateAbort.stderr, /Duplicate option: --abort/);

    const mixed = await runCli(repoRoot, "story", "--abort", "--version", "v0.1.0");
    assert.equal(mixed.code, 1);
    assert.match(mixed.stderr, /--abort.*--version/i);

    const mixedReverse = await runCli(repoRoot, "story", "--version", "v0.1.0", "--abort");
    assert.equal(mixedReverse.code, 1);
    assert.match(mixedReverse.stderr, /--abort.*--version/i);

    const outside = await makeTempDir();
    dirs.push(outside);
    const notRepo = await runCli(outside, "story");
    assert.equal(notRepo.code, 1);
    assert.match(notRepo.stderr, /Not a Git repository/i);

    const notRepoAbort = await runCli(outside, "story", "--abort");
    assert.equal(notRepoAbort.code, 1);
    assert.match(notRepoAbort.stderr, /Not a Git repository/i);
  });
});
