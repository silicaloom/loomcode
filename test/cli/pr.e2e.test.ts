import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { installFakeGh } from "../helpers/fake-gh-install.ts";
import {
  makeTempDir,
  removeTempDir,
  runGit,
  runProcess,
  runProcessWithInput,
} from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const cliPath = join(repoRoot, "src/cli.ts");
const GITHUB_REMOTE = "https://github.com/acme/loomcode.git";
const BRANCH = "task/9-idempotent-story-pr-open-update";
const RELEASE = "release/v0.1.0";
const STORY_ID = 9;

const dirs: string[] = [];
let fakeGhBinDir: string | null = null;
before(async () => {
  const fakeGh = await installFakeGh();
  fakeGhBinDir = fakeGh.binDir;
  process.env.PATH = fakeGh.env.PATH;
});
afterEach(async () => {
  delete process.env.FAKE_GH_FAIL;
  delete process.env.FAKE_GH_FAIL_MODE;
  await Promise.all(dirs.splice(0).map(removeTempDir));
});
after(async () => {
  if (fakeGhBinDir !== null) {
    await removeTempDir(fakeGhBinDir);
  }
});

const NOTES = [
  "## Implementation notes",
  "",
  "Adds idempotent story PR handling.",
  "",
  "## Acceptance criteria mapping",
  "",
  "- AC1: opens one PR and updates it on re-run",
].join("\n");

function configJson(checks = defaultChecks()): string {
  return `${JSON.stringify(
    {
      checks,
      coverageTarget: 90,
      secretScan: true,
      versionFiles: [],
      initialVersion: "v0.1.0",
    },
    null,
    2,
  )}\n`;
}

function defaultChecks() {
  return [
    { name: "test", kind: "test", command: "test -f fixed.txt" },
    { name: "lint", kind: "lint", command: "printf 'lint ok\\n'" },
  ];
}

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

interface SetupOptions {
  storyType?: "behavior" | "refactor" | "docs";
  checks?: Array<{ name: string; kind: string; command: string }>;
}

async function setupRepo(options: SetupOptions = {}): Promise<{ dir: string; origin: string }> {
  const origin = await makeTempDir("loomcode-pr-origin-");
  dirs.push(origin);
  assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
  assert.equal((await runGit(["symbolic-ref", "HEAD", `refs/heads/${RELEASE}`], origin)).code, 0);

  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", "main"], dir)).code, 0);
  await configureIdentity(dir);
  assert.equal((await runGit(["remote", "add", "origin", GITHUB_REMOTE], dir)).code, 0);
  assert.equal((await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir)).code, 0);
  await writeFile(join(dir, "loomcode.config.json"), configJson(options.checks));
  await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
  await writeFile(join(dir, "README.md"), "# demo\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  assert.equal((await runGit(["branch", RELEASE], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "origin", "main", RELEASE], dir)).code, 0);
  assert.equal((await runGit(["checkout", "-q", "-b", BRANCH, RELEASE], dir)).code, 0);

  await mkdir(join(dir, ".loomcode"), { recursive: true });
  await writeFile(
    join(dir, ".loomcode/state.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        releaseBranch: RELEASE,
        activeStory: {
          id: STORY_ID,
          title: "Idempotent story PR open/update",
          type: options.storyType ?? "behavior",
          branch: BRANCH,
        },
        releaseRun: null,
      },
      null,
      2,
    )}\n`,
  );
  return { dir, origin };
}

async function commitFile(dir: string, path: string, content: string): Promise<void> {
  await mkdir(join(dir, path, ".."), { recursive: true });
  await writeFile(join(dir, path), content);
  assert.equal((await runGit(["add", path], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", `add ${path}`], dir)).code, 0);
}

function runCli(cwd: string, ...args: string[]) {
  return runProcess(process.execPath, [cliPath, ...args], cwd);
}

function runCliWithNotes(cwd: string, notes: string, env?: NodeJS.ProcessEnv) {
  return runProcessWithInput(
    process.execPath,
    [cliPath, "pr", "--notes-file", "-"],
    cwd,
    notes,
    env,
  );
}

async function prepareVerifiedAndPushed(
  options: SetupOptions = {},
): Promise<{ dir: string; origin: string }> {
  const repo = await setupRepo(options);
  const { dir } = repo;
  if ((options.storyType ?? "behavior") === "behavior") {
    const red = await runCli(dir, "verify", "--red");
    assert.equal(red.code, 0, red.stderr);
  }
  await commitFile(dir, "fixed.txt", "implemented\n");
  const verified = await runCli(dir, "verify");
  assert.equal(verified.code, 0, verified.stderr);
  const pushed = await runCli(dir, "push");
  assert.equal(pushed.code, 0, pushed.stderr);
  return repo;
}

interface FakeState {
  nextNumber: number;
  pullRequests: Array<{
    number: number;
    url: string;
    head: string;
    base: string;
    headOid: string;
    title: string;
    body: string;
  }>;
}

async function readFakeState(dir: string): Promise<FakeState> {
  return JSON.parse(await readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8")) as FakeState;
}

describe("cli pr e2e", () => {
  it("creates one pull request and updates it on re-run without duplicating", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    const created = await runCliWithNotes(dir, NOTES);
    assert.equal(created.code, 0, created.stderr);
    assert.match(created.stdout, /Created pull request #1/);
    assert.match(created.stdout, /https:\/\/github\.com\/acme\/loomcode\/pull\/1/);
    assert.match(created.stdout, new RegExp(`repository acme/loomcode|acme\\/loomcode`));
    assert.match(created.stdout, new RegExp(BRANCH.replaceAll("/", "\\/")));

    let state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
    assert.equal(state.pullRequests[0]?.number, 1);
    assert.equal(state.pullRequests[0]?.head, BRANCH);
    assert.equal(state.pullRequests[0]?.base, RELEASE);
    assert.equal(state.pullRequests[0]?.title, "Story 9: Idempotent story PR open/update");
    const body = state.pullRequests[0]?.body ?? "";
    assert.ok(body.includes("Adds idempotent story PR handling."));
    assert.ok(body.includes("- \u200bAC1: opens one PR and updates it on re-run"));
    assert.ok(body.includes("## Verification evidence"));
    assert.ok(body.includes(head));
    assert.match(body, /[0-9a-f]{64}/);
    assert.ok(body.includes("- \u200btest (test): exit 0"));
    assert.ok(body.includes("- \u200blint (lint): exit 0"));

    const updatedNotes = `${NOTES}\n- AC2: updates the existing pull request`;
    const updated = await runCliWithNotes(dir, updatedNotes);
    assert.equal(updated.code, 0, updated.stderr);
    assert.match(updated.stdout, /Updated pull request #1/);
    state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
    const updatedBody = state.pullRequests[0]?.body ?? "";
    assert.ok(updatedBody.includes("Adds idempotent story PR handling."));
    assert.ok(updatedBody.includes("- \u200bAC1: opens one PR and updates it on re-run"));
    assert.ok(updatedBody.includes("- \u200bAC2: updates the existing pull request"));

    const status = await runGit(["status", "--porcelain"], dir);
    assert.equal(status.stdout, "");
  });

  it("reads notes from a file path and reports the same result", async () => {
    const { dir } = await prepareVerifiedAndPushed({ storyType: "refactor" });
    const notesDir = await makeTempDir("loomcode-notes-");
    dirs.push(notesDir);
    const notesPath = join(notesDir, "notes.md");
    await writeFile(notesPath, NOTES);
    const result = await runCli(dir, "pr", "--notes-file", notesPath);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Created pull request #1/);
    const state = await readFakeState(dir);
    assert.ok(
      (state.pullRequests[0]?.body ?? "").includes(
        "- \u200bAC1: opens one PR and updates it on re-run",
      ),
    );
  });

  it("rejects missing, unknown, duplicate, and empty --notes-file options", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    const missing = await runCli(dir, "pr");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /--notes-file/);

    const unknown = await runCli(dir, "pr", "--docs");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Unknown option: --docs/);

    const duplicate = await runCli(dir, "pr", "--notes-file", "a", "--notes-file", "b");
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.stderr, /Duplicate option: --notes-file/);

    const noValue = await runCli(dir, "pr", "--notes-file");
    assert.equal(noValue.code, 1);
    assert.match(noValue.stderr, /Missing value for --notes-file/);

    const missingFile = await runCli(dir, "pr", "--notes-file", "missing.md");
    assert.equal(missingFile.code, 1);
    assert.match(missingFile.stderr, /notes/i);
  });

  it("rejects notes that miss the required sections before calling GitHub", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    const result = await runCliWithNotes(dir, "## Implementation notes\n\nonly notes\n");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Acceptance criteria mapping/);
    await assert.rejects(readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8"));
  });

  it("refuses to open a PR before the branch is pushed or verification is valid", async () => {
    const unpushed = await setupRepo();
    const red = await runCli(unpushed.dir, "verify", "--red");
    assert.equal(red.code, 0, red.stderr);
    await commitFile(unpushed.dir, "fixed.txt", "implemented\n");
    const verified = await runCli(unpushed.dir, "verify");
    assert.equal(verified.code, 0, verified.stderr);
    const beforePush = await runCliWithNotes(unpushed.dir, NOTES);
    assert.equal(beforePush.code, 1);
    assert.match(beforePush.stderr, /push/i);

    const unverified = await setupRepo();
    await runCli(unverified.dir, "verify", "--red");
    await commitFile(unverified.dir, "fixed.txt", "implemented\n");
    const noEvidence = await runCliWithNotes(unverified.dir, NOTES);
    assert.equal(noEvidence.code, 1);
    assert.match(noEvidence.stderr, /verification evidence/i);
  });

  it("refuses corrupted or mismatched verification evidence", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    const evidencePath = join(dir, ".loomcode/evidence/9/verification.json");
    const original = await readFile(evidencePath, "utf8");

    await writeFile(evidencePath, "{not json");
    const corrupted = await runCliWithNotes(dir, NOTES);
    assert.equal(corrupted.code, 1);
    assert.match(corrupted.stderr, /corrupted/i);

    await writeFile(
      evidencePath,
      original.replace(/"configHash": "[0-9a-f]{64}"/, `"configHash": "${"0".repeat(64)}"`),
    );
    const wrongConfig = await runCliWithNotes(dir, NOTES);
    assert.equal(wrongConfig.code, 1);
    assert.match(wrongConfig.stderr, /config hash/i);

    await writeFile(evidencePath, original);
    await commitFile(dir, "extra.txt", "post-verification commit\n");
    const staleCommit = await runCliWithNotes(dir, NOTES);
    assert.equal(staleCommit.code, 1);
    assert.match(staleCommit.stderr, /bound to commit/i);
  });

  it("refuses when the remote branch tip is not the verified commit", async () => {
    const { dir, origin } = await prepareVerifiedAndPushed();
    const releaseSha = (await runGit(["rev-parse", `refs/heads/${RELEASE}`], origin)).stdout.trim();
    const reset = await runGit(["update-ref", `refs/heads/${BRANCH}`, releaseSha], origin);
    assert.equal(reset.code, 0, reset.stderr);
    const result = await runCliWithNotes(dir, NOTES);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /not the verified commit/i);
  });

  it("requires valid red-test evidence for behavior stories", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    await writeFile(join(dir, ".loomcode/evidence/9/red.json"), "{not json");
    const result = await runCliWithNotes(dir, NOTES);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /corrupted/i);
    await assert.rejects(readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8"));
  });

  it("fails closed when gh reports errors", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    process.env.FAKE_GH_FAIL = "create";
    const createFailure = await runCliWithNotes(dir, NOTES);
    delete process.env.FAKE_GH_FAIL;
    assert.equal(createFailure.code, 1);
    assert.match(createFailure.stderr, /create failed/i);

    const retry = await runCliWithNotes(dir, NOTES);
    assert.equal(retry.code, 0, retry.stderr);
    assert.match(retry.stdout, /Created pull request #1/);

    process.env.FAKE_GH_FAIL = "edit";
    const editFailure = await runCliWithNotes(dir, NOTES);
    delete process.env.FAKE_GH_FAIL;
    assert.equal(editFailure.code, 1);
    assert.match(editFailure.stderr, /edit 1 failed/i);

    process.env.FAKE_GH_FAIL = "list";
    const listFailure = await runCliWithNotes(dir, NOTES);
    delete process.env.FAKE_GH_FAIL;
    assert.equal(listFailure.code, 1);
    assert.match(listFailure.stderr, /list failed/i);

    const state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
  });

  it("does not modify the working tree or state when refusing", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    await writeFile(join(dir, ".loomcode/evidence/9/verification.json"), "{not json");
    const stateBefore = await readFile(join(dir, ".loomcode/state.json"), "utf8");
    const result = await runCliWithNotes(dir, NOTES);
    assert.equal(result.code, 1);
    assert.equal(await readFile(join(dir, ".loomcode/state.json"), "utf8"), stateBefore);
    const status = await runGit(["status", "--porcelain"], dir);
    assert.equal(status.stdout, "");
  });
});
