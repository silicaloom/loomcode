import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GhCli } from "../../src/adapters/gh-cli.ts";
import { installFakeGh } from "../helpers/fake-gh-install.ts";
import { makeTempDir, removeTempDir, runGit } from "../helpers/temp.ts";

const REPOSITORY = "acme/loomcode";
const DUMMY_SHA = "0000000000000000000000000000000000000000";

const dirs: string[] = [];
const originalPath = process.env.PATH;
let fakeGhBinDir: string | null = null;

before(async () => {
  const fakeGh = await installFakeGh();
  fakeGhBinDir = fakeGh.binDir;
  process.env.PATH = fakeGh.env.PATH;
});

afterEach(async () => {
  delete process.env.FAKE_GH_FAIL;
  delete process.env.FAKE_GH_FAIL_MODE;
  delete process.env.FAKE_GH_FAIL_MESSAGE;
  delete process.env.FAKE_GH_LIST_STDOUT;
  delete process.env.FAKE_GH_CREATE_STDOUT;
  delete process.env.FAKE_GH_VIEW_STDOUT;
  delete process.env.FAKE_GH_LOG;
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

after(async () => {
  process.env.PATH = originalPath;
  if (fakeGhBinDir !== null) {
    await removeTempDir(fakeGhBinDir);
  }
});

async function setupRepo(): Promise<{ dir: string; origin: string; headSha: string }> {
  const origin = await makeTempDir("loomcode-gh-origin-");
  dirs.push(origin);
  assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
  assert.equal((await runGit(["symbolic-ref", "HEAD", "refs/heads/main"], origin)).code, 0);
  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", "main"], dir)).code, 0);
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test Developer"],
    ["commit.gpgsign", "false"],
  ] as const) {
    assert.equal((await runGit(["config", key, value], dir)).code, 0);
  }
  await writeFile(join(dir, "file.txt"), "initial\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "-u", "origin", "main"], dir)).code, 0);
  assert.equal((await runGit(["switch", "-q", "-c", "loomcode/approval"], dir)).code, 0);
  await writeFile(join(dir, "approval.json"), "{}\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "approval"], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "origin", "loomcode/approval"], dir)).code, 0);
  const headSha = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
  assert.equal((await runGit(["switch", "-q", "main"], dir)).code, 0);
  return { dir, origin, headSha };
}

async function readLog(path: string): Promise<Array<{ cwd: string; args: string[] }>> {
  const content = await readFile(path, "utf8");
  return content
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as { cwd: string; args: string[] });
}

function listArgs(head: string, base: string): string[] {
  return [
    "pr",
    "list",
    "--repo",
    REPOSITORY,
    "--head",
    head,
    "--base",
    base,
    "--state",
    "open",
    "--json",
    "number,url,headRefName,baseRefName,isCrossRepository",
    "--limit",
    "1000",
  ];
}

describe("adapters/gh-cli", () => {
  it("finds, creates, and merges pull requests with exact head matching", async () => {
    const { dir, headSha } = await setupRepo();
    const logPath = join(dir, "gh.log");
    process.env.FAKE_GH_LOG = logPath;
    const gh = new GhCli();

    assert.equal(
      await gh.findOpenPullRequest(dir, {
        repository: REPOSITORY,
        head: "loomcode/approval",
        base: "main",
      }),
      null,
    );
    const created = await gh.createPullRequest(dir, {
      repository: REPOSITORY,
      head: "loomcode/approval",
      base: "main",
      title: "chore: record LoomCode approval",
      body: "Approval body\nLine 2\n",
    });
    assert.deepEqual(created, {
      number: 1,
      url: "https://github.com/acme/loomcode/pull/1",
    });
    const createdState = JSON.parse(
      await readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8"),
    ) as {
      pullRequests: Array<{ number: number; title: string; body: string }>;
    };
    assert.deepEqual(
      createdState.pullRequests.map((pr) => ({
        number: pr.number,
        title: pr.title,
        body: pr.body,
      })),
      [{ number: 1, title: "chore: record LoomCode approval", body: "Approval body\nLine 2\n" }],
    );
    assert.deepEqual(
      await gh.findOpenPullRequest(dir, {
        repository: REPOSITORY,
        head: "loomcode/approval",
        base: "main",
      }),
      created,
    );
    assert.deepEqual(
      await gh.findOpenPullRequest(dir, {
        repository: REPOSITORY,
        head: "other",
        base: "main",
      }),
      null,
    );

    await assert.rejects(
      () =>
        gh.mergePullRequest(dir, {
          repository: REPOSITORY,
          number: 1,
          expectedHeadOid: DUMMY_SHA,
        }),
      /gh pr merge 1 failed: fake gh pr merge: head commit/,
    );
    await gh.mergePullRequest(dir, {
      repository: REPOSITORY,
      number: 1,
      expectedHeadOid: headSha,
    });
    assert.equal(
      await gh.findOpenPullRequest(dir, {
        repository: REPOSITORY,
        head: "loomcode/approval",
        base: "main",
      }),
      null,
    );

    const calls = await readLog(logPath);
    assert.deepEqual(
      calls.map((call) => call.args),
      [
        listArgs("loomcode/approval", "main"),
        [
          "pr",
          "create",
          "--repo",
          REPOSITORY,
          "--base",
          "main",
          "--head",
          "loomcode/approval",
          "--title",
          "chore: record LoomCode approval",
          "--body-file",
          "-",
        ],
        listArgs("loomcode/approval", "main"),
        listArgs("other", "main"),
        ["pr", "merge", "1", "--repo", REPOSITORY, "--merge", "--match-head-commit", DUMMY_SHA],
        ["pr", "merge", "1", "--repo", REPOSITORY, "--merge", "--match-head-commit", headSha],
        listArgs("loomcode/approval", "main"),
      ],
    );
  });

  it("updates pull requests with gh pr edit and fails closed on errors", async () => {
    const { dir } = await setupRepo();
    const logPath = join(dir, "gh.log");
    process.env.FAKE_GH_LOG = logPath;
    const gh = new GhCli();
    const created = await gh.createPullRequest(dir, {
      repository: REPOSITORY,
      head: "loomcode/approval",
      base: "main",
      title: "old title",
      body: "old body\n",
    });

    await gh.updatePullRequest(dir, {
      repository: REPOSITORY,
      number: created.number,
      title: "new title",
      body: "new body\n",
    });
    const state = JSON.parse(await readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8")) as {
      pullRequests: Array<{ number: number; title: string; body: string }>;
    };
    assert.deepEqual(
      state.pullRequests.map((pr) => ({ number: pr.number, title: pr.title, body: pr.body })),
      [{ number: created.number, title: "new title", body: "new body\n" }],
    );

    process.env.FAKE_GH_FAIL = "edit";
    await assert.rejects(
      () =>
        gh.updatePullRequest(dir, {
          repository: REPOSITORY,
          number: created.number,
          title: "again",
          body: "again\n",
        }),
      /gh pr edit 1 failed: fake gh simulated edit failure/,
    );
    delete process.env.FAKE_GH_FAIL;

    const calls = await readLog(logPath);
    assert.deepEqual(calls.at(-2)?.args, [
      "pr",
      "edit",
      "1",
      "--repo",
      REPOSITORY,
      "--title",
      "new title",
      "--body-file",
      "-",
    ]);
    assert.deepEqual(calls.at(-1)?.args, [
      "pr",
      "edit",
      "1",
      "--repo",
      REPOSITORY,
      "--title",
      "again",
      "--body-file",
      "-",
    ]);
  });

  it("adds pull request comments with the body on stdin and fails closed", async () => {
    const { dir } = await setupRepo();
    const logPath = join(dir, "gh.log");
    process.env.FAKE_GH_LOG = logPath;
    const gh = new GhCli();
    const created = await gh.createPullRequest(dir, {
      repository: REPOSITORY,
      head: "loomcode/approval",
      base: "main",
      title: "chore: record LoomCode approval",
      body: "body\n",
    });
    const body = "## LoomCode review — round 1\n\nVerdict: PASS\n";
    await gh.addPullRequestComment(dir, {
      repository: REPOSITORY,
      number: created.number,
      body,
    });
    const state = JSON.parse(await readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8")) as {
      comments: Array<{ number: number; repository: string; body: string }>;
    };
    assert.deepEqual(state.comments, [{ number: created.number, repository: REPOSITORY, body }]);

    process.env.FAKE_GH_FAIL = "comment";
    await assert.rejects(
      () => gh.addPullRequestComment(dir, { repository: REPOSITORY, number: created.number, body }),
      /gh pr comment 1 failed: fake gh simulated comment failure/,
    );
    delete process.env.FAKE_GH_FAIL;

    const calls = await readLog(logPath);
    assert.deepEqual(calls.at(-2)?.args, [
      "pr",
      "comment",
      "1",
      "--repo",
      REPOSITORY,
      "--body-file",
      "-",
    ]);
    assert.deepEqual(calls.at(-1)?.args, [
      "pr",
      "comment",
      "1",
      "--repo",
      REPOSITORY,
      "--body-file",
      "-",
    ]);
  });

  it("validates and filters gh pr list output", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const gh = new GhCli();
    const input = { repository: REPOSITORY, head: "loomcode/approval", base: "main" };

    process.env.FAKE_GH_LIST_STDOUT = "not json";
    await assert.rejects(() => gh.findOpenPullRequest(dir, input), /invalid JSON/);

    process.env.FAKE_GH_LIST_STDOUT = "{}";
    await assert.rejects(() => gh.findOpenPullRequest(dir, input), /unexpected payload/);

    process.env.FAKE_GH_LIST_STDOUT = '["bad"]';
    await assert.rejects(() => gh.findOpenPullRequest(dir, input), /unexpected pull request shape/);

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":1,"url":"https://github.com/acme/loomcode/pull/1","headRefName":"other","baseRefName":"main","isCrossRepository":false}]';
    assert.equal(await gh.findOpenPullRequest(dir, input), null);

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":1,"url":"https://github.com/acme/loomcode/pull/1","headRefName":"loomcode/approval","baseRefName":"main"}]';
    await assert.rejects(() => gh.findOpenPullRequest(dir, input), /unexpected pull request shape/);

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":1,"url":"https://github.com/alice/loomcode/pull/1","headRefName":"loomcode/approval","baseRefName":"main","isCrossRepository":true}]';
    assert.equal(await gh.findOpenPullRequest(dir, input), null);

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":1,"url":"https://github.com/other/repo/pull/1","headRefName":"loomcode/approval","baseRefName":"main","isCrossRepository":false}]';
    await assert.rejects(() => gh.findOpenPullRequest(dir, input), /outside acme\/loomcode/);

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":1,"url":"https://github.com/acme/loomcode/pull/2","headRefName":"loomcode/approval","baseRefName":"main","isCrossRepository":false}]';
    await assert.rejects(
      () => gh.findOpenPullRequest(dir, input),
      /does not match acme\/loomcode#1/,
    );

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":0,"url":"https://github.com/acme/loomcode/pull/0","headRefName":"loomcode/approval","baseRefName":"main","isCrossRepository":false}]';
    await assert.rejects(() => gh.findOpenPullRequest(dir, input), /unexpected pull request shape/);

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":1,"url":"https://github.com/acme/loomcode/pull/1","headRefName":"loomcode/approval","baseRefName":"main","isCrossRepository":false},' +
      '{"number":2,"url":"https://github.com/acme/loomcode/pull/2","headRefName":"loomcode/approval","baseRefName":"main","isCrossRepository":false}]';
    await assert.rejects(() => gh.findOpenPullRequest(dir, input), /Multiple open pull requests/);

    process.env.FAKE_GH_LIST_STDOUT =
      '[{"number":3,"url":"https://github.com/acme/loomcode/pull/3","headRefName":"loomcode/approval","baseRefName":"main","isCrossRepository":false}]';
    assert.deepEqual(await gh.findOpenPullRequest(dir, input), {
      number: 3,
      url: "https://github.com/acme/loomcode/pull/3",
    });
  });

  it("reports gh failures and validates created pull request URLs", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const gh = new GhCli();
    const input = { repository: REPOSITORY, head: "loomcode/approval", base: "main" };

    process.env.FAKE_GH_FAIL = "list";
    await assert.rejects(
      () => gh.findOpenPullRequest(dir, input),
      /gh pr list failed: fake gh simulated list failure/,
    );
    process.env.FAKE_GH_FAIL_MODE = "stdout";
    await assert.rejects(
      () => gh.findOpenPullRequest(dir, input),
      /gh pr list failed: fake gh simulated list failure/,
    );
    process.env.FAKE_GH_FAIL_MODE = "silent";
    await assert.rejects(
      () => gh.findOpenPullRequest(dir, input),
      /gh pr list failed: gh exited with code 1/,
    );
    delete process.env.FAKE_GH_FAIL;
    delete process.env.FAKE_GH_FAIL_MODE;

    process.env.FAKE_GH_FAIL = "create";
    await assert.rejects(
      () =>
        gh.createPullRequest(dir, {
          ...input,
          title: "title",
          body: "body",
        }),
      /gh pr create failed: fake gh simulated create failure/,
    );
    delete process.env.FAKE_GH_FAIL;

    process.env.FAKE_GH_CREATE_STDOUT = "no pull request URL here";
    await assert.rejects(
      () => gh.createPullRequest(dir, { ...input, title: "title", body: "body" }),
      /unexpected URL/,
    );
    process.env.FAKE_GH_CREATE_STDOUT = "https://github.com/acme/loomcode/pull/0";
    await assert.rejects(
      () => gh.createPullRequest(dir, { ...input, title: "title", body: "body" }),
      /unexpected pull request number/,
    );
    process.env.FAKE_GH_CREATE_STDOUT = "https://github.com/other/repo/pull/7\n";
    await assert.rejects(
      () => gh.createPullRequest(dir, { ...input, title: "title", body: "body" }),
      /outside acme\/loomcode/,
    );
    process.env.FAKE_GH_CREATE_STDOUT = "https://github.com/acme/loomcode/pull/7\n";
    assert.deepEqual(await gh.createPullRequest(dir, { ...input, title: "title", body: "body" }), {
      number: 7,
      url: "https://github.com/acme/loomcode/pull/7",
    });

    process.env.FAKE_GH_FAIL = "merge";
    await assert.rejects(
      () =>
        gh.mergePullRequest(dir, {
          repository: REPOSITORY,
          number: 4,
          expectedHeadOid: "abc",
        }),
      /gh pr merge 4 failed: fake gh simulated merge failure/,
    );
  });

  it("views pull request details and rejects invalid or mismatched responses", async () => {
    const { dir, headSha } = await setupRepo();
    const logPath = join(dir, "gh.log");
    process.env.FAKE_GH_LOG = logPath;
    const gh = new GhCli();
    const created = await gh.createPullRequest(dir, {
      repository: REPOSITORY,
      head: "loomcode/approval",
      base: "main",
      title: "chore: record LoomCode approval",
      body: "body\n",
    });
    assert.deepEqual(
      await gh.getPullRequest(dir, { repository: REPOSITORY, number: created.number }),
      {
        number: created.number,
        url: created.url,
        state: "OPEN",
        headRefName: "loomcode/approval",
        baseRefName: "main",
        headRefOid: headSha,
        isCrossRepository: false,
        mergeCommitOid: null,
      },
    );

    await gh.mergePullRequest(dir, {
      repository: REPOSITORY,
      number: created.number,
      expectedHeadOid: headSha,
    });
    const merged = await gh.getPullRequest(dir, { repository: REPOSITORY, number: 1 });
    assert.equal(merged.state, "MERGED");
    assert.equal(merged.headRefOid, headSha);
    assert.match(merged.mergeCommitOid ?? "", /^[0-9a-f]{40}$/);

    process.env.FAKE_GH_VIEW_STDOUT = "not json";
    await assert.rejects(
      () => gh.getPullRequest(dir, { repository: REPOSITORY, number: 1 }),
      /gh pr view 1 returned invalid JSON/,
    );
    process.env.FAKE_GH_VIEW_STDOUT = "[]";
    await assert.rejects(
      () => gh.getPullRequest(dir, { repository: REPOSITORY, number: 1 }),
      /gh pr view 1 returned an unexpected payload/,
    );
    process.env.FAKE_GH_VIEW_STDOUT = "{}";
    await assert.rejects(
      () => gh.getPullRequest(dir, { repository: REPOSITORY, number: 1 }),
      /unexpected pull request shape/,
    );
    const baseDetails = {
      number: 1,
      url: "https://github.com/acme/loomcode/pull/1",
      state: "OPEN",
      headRefName: "loomcode/approval",
      baseRefName: "main",
      headRefOid: headSha,
      mergeCommit: null,
      isCrossRepository: false,
    };
    for (const [override, expected] of [
      [{ ...baseDetails, state: "BOGUS" }, /unexpected pull request shape/],
      [{ ...baseDetails, headRefName: "" }, /unexpected pull request shape/],
      [{ ...baseDetails, baseRefName: "" }, /unexpected pull request shape/],
      [{ ...baseDetails, headRefOid: "abc" }, /unexpected pull request shape/],
      [{ ...baseDetails, isCrossRepository: true }, /unexpected pull request shape/],
      [{ ...baseDetails, isCrossRepository: "false" }, /unexpected pull request shape/],
      [{ ...baseDetails, mergeCommit: { oid: "abc" } }, /merge commit/i],
      [{ ...baseDetails, mergeCommit: "abc" }, /merge commit/i],
      [{ ...baseDetails, number: 2 }, /does not match/],
    ] as Array<[Record<string, unknown>, RegExp]>) {
      process.env.FAKE_GH_VIEW_STDOUT = JSON.stringify(override);
      await assert.rejects(
        () => gh.getPullRequest(dir, { repository: REPOSITORY, number: 1 }),
        expected,
      );
    }
    process.env.FAKE_GH_VIEW_STDOUT = JSON.stringify({ ...baseDetails, number: 4 });
    await assert.rejects(
      () => gh.getPullRequest(dir, { repository: REPOSITORY, number: 1 }),
      /number/,
    );
    delete process.env.FAKE_GH_VIEW_STDOUT;
    process.env.FAKE_GH_FAIL = "view";
    await assert.rejects(
      () => gh.getPullRequest(dir, { repository: REPOSITORY, number: 1 }),
      /gh pr view 1 failed: fake gh simulated view failure/,
    );
    delete process.env.FAKE_GH_FAIL;

    const calls = await readLog(logPath);
    assert.deepEqual(
      calls.filter((call) => call.args[1] === "view").map((call) => call.args),
      [
        [
          "pr",
          "view",
          "1",
          "--repo",
          REPOSITORY,
          "--json",
          "number,url,state,headRefName,baseRefName,headRefOid,mergeCommit,isCrossRepository",
        ],
        [
          "pr",
          "view",
          "1",
          "--repo",
          REPOSITORY,
          "--json",
          "number,url,state,headRefName,baseRefName,headRefOid,mergeCommit,isCrossRepository",
        ],
        [
          "pr",
          "view",
          "1",
          "--repo",
          REPOSITORY,
          "--json",
          "number,url,state,headRefName,baseRefName,headRefOid,mergeCommit,isCrossRepository",
        ],
      ],
    );
  });

  it("lists merged pull requests for a base branch and fails closed", async () => {
    const { dir, headSha } = await setupRepo();
    const logPath = join(dir, "gh.log");
    process.env.FAKE_GH_LOG = logPath;
    const gh = new GhCli();
    const created = await gh.createPullRequest(dir, {
      repository: REPOSITORY,
      head: "loomcode/approval",
      base: "main",
      title: "chore: record LoomCode approval",
      body: "body\n",
    });
    assert.deepEqual(
      await gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
      [],
    );
    await gh.mergePullRequest(dir, {
      repository: REPOSITORY,
      number: created.number,
      expectedHeadOid: headSha,
    });
    const merged = await gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" });
    assert.equal(merged.length, 1);
    assert.equal(merged[0]?.number, created.number);
    assert.equal(merged[0]?.url, created.url);
    assert.equal(merged[0]?.headRefName, "loomcode/approval");
    assert.equal(merged[0]?.baseRefName, "main");
    assert.equal(merged[0]?.isCrossRepository, false);
    assert.match(merged[0]?.mergeCommitOid ?? "", /^[0-9a-f]{40}$/);
    assert.deepEqual(
      await gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "release/v0.1.0" }),
      [],
    );

    const mergedEntry = {
      number: 7,
      url: "https://github.com/acme/loomcode/pull/7",
      state: "MERGED",
      headRefName: "task/1-example",
      baseRefName: "main",
      isCrossRepository: false,
      mergeCommit: { oid: "1234567890123456789012345678901234567890" },
    };
    process.env.FAKE_GH_LIST_STDOUT = "not json";
    await assert.rejects(
      () => gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
      /gh pr list returned invalid JSON/,
    );
    process.env.FAKE_GH_LIST_STDOUT = "{}";
    await assert.rejects(
      () => gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
      /unexpected payload/,
    );
    process.env.FAKE_GH_LIST_STDOUT = '["bad"]';
    await assert.rejects(
      () => gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
      /unexpected pull request shape/,
    );
    for (const [override, expected] of [
      [{ ...mergedEntry, state: "OPEN" }, /merged/i],
      [{ ...mergedEntry, state: undefined }, /unexpected pull request shape|merged/i],
      [{ ...mergedEntry, baseRefName: "release/v0.1.0" }, /base branch/i],
      [{ ...mergedEntry, isCrossRepository: true }, /cross-repository/i],
      [
        { ...mergedEntry, isCrossRepository: undefined },
        /unexpected pull request shape|cross-repository/i,
      ],
      [{ ...mergedEntry, mergeCommit: null }, /merge commit/i],
      [{ ...mergedEntry, mergeCommit: { oid: "abc" } }, /merge commit/i],
      [{ ...mergedEntry, mergeCommit: { oid: "ABC" } }, /merge commit/i],
      [{ ...mergedEntry, mergeCommit: {} }, /merge commit/i],
      [{ ...mergedEntry, headRefName: "" }, /unexpected pull request shape|head branch/i],
      [{ ...mergedEntry, url: "https://github.com/other/repo/pull/7" }, /outside acme\/loomcode/],
      [
        { ...mergedEntry, number: 8, url: "https://github.com/acme/loomcode/pull/7" },
        /does not match/,
      ],
    ] as Array<[Record<string, unknown>, RegExp]>) {
      process.env.FAKE_GH_LIST_STDOUT = JSON.stringify([override]);
      await assert.rejects(
        () => gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
        expected,
      );
    }
    process.env.FAKE_GH_LIST_STDOUT = JSON.stringify([mergedEntry]);
    assert.deepEqual(
      await gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
      [
        {
          number: 7,
          url: "https://github.com/acme/loomcode/pull/7",
          headRefName: "task/1-example",
          baseRefName: "main",
          isCrossRepository: false,
          mergeCommitOid: "1234567890123456789012345678901234567890",
        },
      ],
    );

    const truncated = Array.from({ length: 1000 }, (_, index) => ({
      ...mergedEntry,
      number: index + 1,
      url: `https://github.com/acme/loomcode/pull/${index + 1}`,
    }));
    process.env.FAKE_GH_LIST_STDOUT = JSON.stringify(truncated);
    await assert.rejects(
      () => gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
      /limit|truncated|incomplete/i,
    );
    delete process.env.FAKE_GH_LIST_STDOUT;
    process.env.FAKE_GH_FAIL = "list";
    await assert.rejects(
      () => gh.listMergedPullRequests(dir, { repository: REPOSITORY, base: "main" }),
      /gh pr list failed: fake gh simulated list failure/,
    );
    delete process.env.FAKE_GH_FAIL;

    const listCalls = (await readLog(logPath))
      .filter((call) => call.args[1] === "list")
      .map((call) => call.args);
    assert.deepEqual(listCalls[0], [
      "pr",
      "list",
      "--repo",
      REPOSITORY,
      "--base",
      "main",
      "--state",
      "merged",
      "--json",
      "number,url,state,headRefName,baseRefName,isCrossRepository,mergeCommit",
      "--limit",
      "1000",
    ]);
  });

  it("rejects when the gh executable cannot be started", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const emptyBin = await makeTempDir("loomcode-empty-bin-");
    dirs.push(emptyBin);
    process.env.PATH = emptyBin;
    const gh = new GhCli();
    await assert.rejects(
      () =>
        gh.findOpenPullRequest(dir, {
          repository: REPOSITORY,
          head: "loomcode/approval",
          base: "main",
        }),
      /ENOENT|spawn gh/,
    );
    process.env.PATH = `${fakeGhBinDir ?? ""}:${originalPath ?? ""}`;
  });
});
