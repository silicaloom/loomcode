import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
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

async function commitProtectedFile(dir: string, path: string, content: string): Promise<void> {
  const full = join(dir, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
  const added = await runGit(["add", "-f", "--", path], dir);
  assert.equal(added.code, 0, `${path}: ${added.stderr}`);
  const committed = await runGit(["commit", "-q", "-m", `add ${path}`], dir);
  assert.equal(committed.code, 0, `${path}: ${committed.stderr}`);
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
    assert.ok(body.includes("- AC1: opens one PR and updates it on re-run"));
    assert.ok(body.includes("## Verification evidence"));
    assert.ok(body.includes(head));
    assert.match(body, /[0-9a-f]{64}/);
    assert.ok(body.includes("- test (test): exit 0"));
    assert.ok(body.includes("- lint (lint): exit 0"));

    const updatedNotes = `${NOTES}\n- AC2: updates the existing pull request`;
    const updated = await runCliWithNotes(dir, updatedNotes);
    assert.equal(updated.code, 0, updated.stderr);
    assert.match(updated.stdout, /Updated pull request #1/);
    state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
    const updatedBody = state.pullRequests[0]?.body ?? "";
    assert.ok(updatedBody.includes("Adds idempotent story PR handling."));
    assert.ok(updatedBody.includes("- AC1: opens one PR and updates it on re-run"));
    assert.ok(updatedBody.includes("- AC2: updates the existing pull request"));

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
      (state.pullRequests[0]?.body ?? "").includes("- AC1: opens one PR and updates it on re-run"),
    );
  });

  it("rejects missing, unknown, duplicate, and empty --notes-file options", async () => {
    const { dir } = await prepareVerifiedAndPushed();
    const missing = await runCli(dir, "pr");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /--notes-file/);

    const unknown = await runCli(dir, "pr", "--force");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Unknown option: --force/);

    const duplicateDocs = await runCli(dir, "pr", "--docs", "--docs");
    assert.equal(duplicateDocs.code, 1);
    assert.match(duplicateDocs.stderr, /Duplicate option: --docs/);

    const combined = await runCli(dir, "pr", "--docs", "--notes-file", "notes.md");
    assert.equal(combined.code, 1);
    assert.match(combined.stderr, /Cannot combine --docs with --notes-file/);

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

  it("fails closed without calling GitHub when the task branch modifies protected paths", async () => {
    const protectedPaths = [
      "docs/backlog.md",
      "docs/requirements.md",
      "docs/architecture.md",
      "loomcode.approvals.json",
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".loomcode/leak.txt",
      "Docs/Backlog.MD",
    ];
    for (const path of protectedPaths) {
      const { dir } = await setupRepo({ storyType: "refactor" });
      await commitFile(dir, "fixed.txt", "implemented\n");
      await commitProtectedFile(dir, path, "protected change\n");
      const verified = await runCli(dir, "verify");
      assert.equal(verified.code, 0, `${path}: ${verified.stderr}`);
      const pushed = await runCli(dir, "push");
      assert.equal(pushed.code, 0, `${path}: ${pushed.stderr}`);
      const result = await runCliWithNotes(dir, NOTES);
      assert.equal(result.code, 1, path);
      assert.match(result.stderr, /protected path/i, path);
      assert.ok(result.stderr.includes(path), `${path}: ${result.stderr}`);
      await assert.rejects(readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8"));
    }
  });

  it("permits only the greenfield loomcode.config.json checks transition", async () => {
    const allowed = await setupRepo({ storyType: "refactor", checks: [] });
    await commitFile(allowed.dir, "fixed.txt", "implemented\n");
    await commitFile(allowed.dir, "loomcode.config.json", configJson());
    const allowedVerify = await runCli(allowed.dir, "verify");
    assert.equal(allowedVerify.code, 0, allowedVerify.stderr);
    const allowedPush = await runCli(allowed.dir, "push");
    assert.equal(allowedPush.code, 0, allowedPush.stderr);
    const created = await runCliWithNotes(allowed.dir, NOTES);
    assert.equal(created.code, 0, created.stderr);
    assert.match(created.stdout, /Created pull request #1/);

    const changedField = await setupRepo({ storyType: "refactor", checks: [] });
    await commitFile(changedField.dir, "fixed.txt", "implemented\n");
    const changedConfig = `${JSON.stringify(
      {
        checks: defaultChecks(),
        coverageTarget: 80,
        secretScan: true,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;
    await commitFile(changedField.dir, "loomcode.config.json", changedConfig);
    assert.equal((await runCli(changedField.dir, "verify")).code, 0);
    assert.equal((await runCli(changedField.dir, "push")).code, 0);
    const rejectedField = await runCliWithNotes(changedField.dir, NOTES);
    assert.equal(rejectedField.code, 1);
    assert.match(rejectedField.stderr, /coverageTarget/);
    await assert.rejects(readFile(join(changedField.dir, ".git/loomcode-fake-gh.json"), "utf8"));

    const nonGreenfield = await setupRepo({ storyType: "refactor" });
    await commitFile(nonGreenfield.dir, "fixed.txt", "implemented\n");
    const editedConfig = `${JSON.stringify(
      {
        checks: defaultChecks(),
        coverageTarget: 80,
        secretScan: true,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;
    await commitFile(nonGreenfield.dir, "loomcode.config.json", editedConfig);
    assert.equal((await runCli(nonGreenfield.dir, "verify")).code, 0);
    assert.equal((await runCli(nonGreenfield.dir, "push")).code, 0);
    const rejectedNonGreenfield = await runCliWithNotes(nonGreenfield.dir, NOTES);
    assert.equal(rejectedNonGreenfield.code, 1);
    assert.match(rejectedNonGreenfield.stderr, /checks/i);
    await assert.rejects(readFile(join(nonGreenfield.dir, ".git/loomcode-fake-gh.json"), "utf8"));
  });
});

const DOCS_BRANCH = "docs/update-docs";

function docsConfigJson(): string {
  return `${JSON.stringify(
    {
      checks: [],
      coverageTarget: 90,
      secretScan: true,
      versionFiles: [],
      initialVersion: "v0.1.0",
    },
    null,
    2,
  )}\n`;
}

interface DocsSetupOptions {
  releaseBranch?: boolean;
}

async function setupDocsRepo(
  options: DocsSetupOptions = {},
): Promise<{ dir: string; origin: string }> {
  const origin = await makeTempDir("loomcode-docs-pr-origin-");
  dirs.push(origin);
  assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
  assert.equal((await runGit(["symbolic-ref", "HEAD", "refs/heads/main"], origin)).code, 0);

  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", "main"], dir)).code, 0);
  await configureIdentity(dir);
  assert.equal((await runGit(["remote", "add", "origin", GITHUB_REMOTE], dir)).code, 0);
  assert.equal((await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir)).code, 0);
  await writeFile(join(dir, "loomcode.config.json"), docsConfigJson());
  await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
  await writeFile(join(dir, "README.md"), "# demo\n");
  await mkdir(join(dir, "docs/design"), { recursive: true });
  await writeFile(join(dir, "docs/design/guide.md"), "# Guide\n");
  await writeFile(join(dir, "docs/requirements.md"), "# Requirements\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  if (options.releaseBranch === true) {
    assert.equal((await runGit(["branch", RELEASE], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main", RELEASE], dir)).code, 0);
  } else {
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
  }
  const start = options.releaseBranch === true ? RELEASE : "main";
  assert.equal((await runGit(["checkout", "-q", "-b", DOCS_BRANCH, start], dir)).code, 0);

  await mkdir(join(dir, ".loomcode"), { recursive: true });
  await writeFile(
    join(dir, ".loomcode/state.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        releaseBranch: null,
        activeStory: null,
        releaseRun: null,
      },
      null,
      2,
    )}\n`,
  );
  return { dir, origin };
}

describe("cli pr docs e2e", () => {
  it("creates and updates one docs-only pull request targeting main without a story or evidence", async () => {
    const { dir, origin } = await setupDocsRepo();
    await commitFile(dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");
    const pushed = await runCli(dir, "push");
    assert.equal(pushed.code, 0, pushed.stderr);
    const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

    const created = await runCli(dir, "pr", "--docs");
    assert.equal(created.code, 0, created.stderr);
    assert.match(created.stdout, /Created pull request #1/);
    assert.match(created.stdout, /https:\/\/github\.com\/acme\/loomcode\/pull\/1/);
    assert.match(created.stdout, /repository acme\/loomcode \(origin\)/);
    assert.match(created.stdout, /docs\/update-docs -> main/);
    assert.ok(created.stdout.includes(`commit ${head}`));

    let state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
    assert.equal(state.pullRequests[0]?.number, 1);
    assert.equal(state.pullRequests[0]?.head, DOCS_BRANCH);
    assert.equal(state.pullRequests[0]?.base, "main");
    assert.equal(state.pullRequests[0]?.headOid, head);
    assert.equal(state.pullRequests[0]?.title, "Docs: update docs");
    const body = state.pullRequests[0]?.body ?? "";
    assert.ok(body.includes("## Summary"));
    assert.match(body, /developer merges this pull request/i);
    assert.ok(body.includes("## Changed files"));
    assert.ok(body.includes("- `docs/design/guide.md`"));
    assert.equal(body.includes("## Approval impact"), false);
    assert.equal(await remoteBranchExists(origin, DOCS_BRANCH), true);

    await commitFile(dir, "docs/design/other.md", "# Other\n");
    assert.equal((await runCli(dir, "push")).code, 0);
    const updated = await runCli(dir, "pr", "--docs");
    assert.equal(updated.code, 0, updated.stderr);
    assert.match(updated.stdout, /Updated pull request #1/);
    state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
    const updatedBody = state.pullRequests[0]?.body ?? "";
    assert.ok(updatedBody.includes("- `docs/design/guide.md`"));
    assert.ok(updatedBody.includes("- `docs/design/other.md`"));
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
  });

  it("targets the active release branch when one is active", async () => {
    const { dir } = await setupDocsRepo({ releaseBranch: true });
    await commitFile(dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");
    assert.equal((await runCli(dir, "push")).code, 0);

    const result = await runCli(dir, "pr", "--docs");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /docs\/update-docs -> release\/v0\.1\.0/);
    const state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
    assert.equal(state.pullRequests[0]?.base, RELEASE);
  });

  it("warns when a docs pull request touches approval-locked planning docs", async () => {
    const { dir } = await setupDocsRepo();
    await commitFile(dir, "docs/requirements.md", "# Requirements\n\nUpdated.\n");
    await commitFile(dir, "docs/architecture.md", "# Architecture\n\nUpdated.\n");
    await commitFile(dir, "docs/backlog.md", "# Backlog\n\nUpdated.\n");
    assert.equal((await runCli(dir, "push")).code, 0);

    const result = await runCli(dir, "pr", "--docs");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /warning:/i);
    assert.match(result.stdout, /approval-locked planning document/i);
    assert.match(result.stdout, /docs\/requirements\.md/);
    assert.match(result.stdout, /docs\/architecture\.md/);
    assert.equal(result.stdout.includes("docs/backlog.md"), false);
    assert.match(result.stdout, /stale/i);
    assert.match(result.stdout, /\/loomcode:approve/);
    const state = await readFakeState(dir);
    const body = state.pullRequests[0]?.body ?? "";
    assert.ok(body.includes("## Approval impact"));
    const impact = body.slice(body.indexOf("## Approval impact"));
    assert.ok(impact.includes("- `docs/requirements.md`"));
    assert.ok(impact.includes("- `docs/architecture.md`"));
    assert.equal(impact.includes("docs/backlog.md"), false);
    assert.ok(impact.includes("/loomcode:approve"));
  });

  it("does not warn when a docs pull request touches only docs/backlog.md", async () => {
    const { dir } = await setupDocsRepo();
    await commitFile(dir, "docs/backlog.md", "# Backlog\n\nUpdated.\n");
    assert.equal((await runCli(dir, "push")).code, 0);

    const result = await runCli(dir, "pr", "--docs");
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /warning:/i);
    const state = await readFakeState(dir);
    const body = state.pullRequests[0]?.body ?? "";
    assert.ok(body.includes("- `docs/backlog.md`"));
    assert.equal(body.includes("## Approval impact"), false);
    assert.equal(body.includes("/loomcode:approve"), false);
  });

  it("rejects non-doc paths and executable Markdown before calling GitHub", async () => {
    const executable = await setupDocsRepo();
    await commitFile(executable.dir, "commands/review.md", "# Not docs\n");
    assert.equal((await runCli(executable.dir, "push")).code, 0);
    const executableResult = await runCli(executable.dir, "pr", "--docs");
    assert.equal(executableResult.code, 1);
    assert.match(executableResult.stderr, /executable or prompt Markdown/i);
    assert.match(executableResult.stderr, /commands\/review\.md/);
    await assert.rejects(readFile(join(executable.dir, ".git/loomcode-fake-gh.json"), "utf8"));

    const nonDoc = await setupDocsRepo();
    await commitFile(nonDoc.dir, "src/app.ts", "export const ok = true;\n");
    assert.equal((await runCli(nonDoc.dir, "push")).code, 0);
    const nonDocResult = await runCli(nonDoc.dir, "pr", "--docs");
    assert.equal(nonDocResult.code, 1);
    assert.match(nonDocResult.stderr, /outside the docs-only allowlist|docs-only/i);
    assert.match(nonDocResult.stderr, /src\/app\.ts/);
    await assert.rejects(readFile(join(nonDoc.dir, ".git/loomcode-fake-gh.json"), "utf8"));
  });

  it("requires the docs branch to be pushed and the remote tip to match HEAD", async () => {
    const { dir } = await setupDocsRepo();
    await commitFile(dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");
    const beforePush = await runCli(dir, "pr", "--docs");
    assert.equal(beforePush.code, 1);
    assert.match(beforePush.stderr, /does not exist/i);
    assert.match(beforePush.stderr, /loomcode push/);
    await assert.rejects(readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8"));

    assert.equal((await runCli(dir, "push")).code, 0);
    await commitFile(dir, "docs/design/guide.md", "# Guide\n\nUpdated again.\n");
    const stale = await runCli(dir, "pr", "--docs");
    assert.equal(stale.code, 1);
    assert.match(stale.stderr, /not the current commit/i);
    assert.match(stale.stderr, /loomcode push/);
    await assert.rejects(readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8"));
  });

  it("fails closed when gh reports errors for docs pull requests", async () => {
    const { dir } = await setupDocsRepo();
    await commitFile(dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");
    assert.equal((await runCli(dir, "push")).code, 0);

    process.env.FAKE_GH_FAIL = "create";
    const createFailure = await runCli(dir, "pr", "--docs");
    delete process.env.FAKE_GH_FAIL;
    assert.equal(createFailure.code, 1);
    assert.match(createFailure.stderr, /create failed/i);

    const retry = await runCli(dir, "pr", "--docs");
    assert.equal(retry.code, 0, retry.stderr);
    assert.match(retry.stdout, /Created pull request #1/);

    process.env.FAKE_GH_FAIL = "edit";
    const editFailure = await runCli(dir, "pr", "--docs");
    delete process.env.FAKE_GH_FAIL;
    assert.equal(editFailure.code, 1);
    assert.match(editFailure.stderr, /edit 1 failed/i);

    process.env.FAKE_GH_FAIL = "list";
    const listFailure = await runCli(dir, "pr", "--docs");
    delete process.env.FAKE_GH_FAIL;
    assert.equal(listFailure.code, 1);
    assert.match(listFailure.stderr, /list failed/i);

    const state = await readFakeState(dir);
    assert.equal(state.pullRequests.length, 1);
  });
});

async function remoteBranchExists(origin: string, branch: string): Promise<boolean> {
  const result = await runGit(["branch", "--list", branch], origin);
  return result.stdout.includes(branch);
}
