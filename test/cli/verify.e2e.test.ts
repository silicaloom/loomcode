import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  parseRedTestEvidence,
  parseVerificationEvidence,
  serializeVerificationEvidence,
  type VerificationEvidence,
} from "../../src/core/evidence.ts";
import { hashConfig } from "../../src/core/config.ts";
import { makeTempDir, removeTempDir, runGit, runProcess } from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const cliPath = join(repoRoot, "src/cli.ts");

const BRANCH = "task/6-plugin-verification";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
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

function configText(checks: Array<{ name: string; kind: string; command: string }>): string {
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

async function setupRepo(
  options: {
    checks?: Array<{ name: string; kind: string; command: string }>;
    activeStory?: boolean;
    storyType?: string;
  } = {},
): Promise<{ dir: string; config: string }> {
  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", BRANCH], dir)).code, 0);
  await configureIdentity(dir);
  const config = configText(
    options.checks ?? [
      { name: "test", kind: "test", command: "printf 'test ok\\n'" },
      { name: "lint", kind: "lint", command: "printf 'lint ok\\n' >&2" },
    ],
  );
  await writeFile(join(dir, "loomcode.config.json"), config);
  await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
  await mkdir(join(dir, ".loomcode"), { recursive: true });
  if (options.activeStory !== false) {
    await writeFile(
      join(dir, ".loomcode/state.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          releaseBranch: "release/v0.1.0",
          activeStory: {
            id: 6,
            title: "Plugin verification",
            type: options.storyType ?? "refactor",
            branch: BRANCH,
          },
          releaseRun: null,
        },
        null,
        2,
      )}\n`,
    );
  }
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "base"], dir)).code, 0);
  return { dir, config };
}

function runCli(cwd: string, ...args: string[]) {
  return runProcess(process.execPath, [cliPath, ...args], cwd);
}

function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

async function readEvidence(dir: string): Promise<VerificationEvidence> {
  const parsed = parseVerificationEvidence(
    await readFile(join(dir, ".loomcode/evidence/6/verification.json"), "utf8"),
  );
  assert.ok(parsed.ok, parsed.ok ? undefined : parsed.error);
  return parsed.evidence;
}

describe("cli verify e2e", () => {
  it("runs configured checks and writes SHA/config-hash bound evidence", async () => {
    const { dir, config } = await setupRepo();
    const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

    const result = await runCli(dir, "verify");

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Verified story 6/);
    assert.match(result.stdout, new RegExp(head));
    assert.match(result.stdout, /check test \(test\): exit 0/);
    assert.match(result.stdout, /check lint \(lint\): exit 0/);
    assert.match(result.stdout, /\.loomcode\/evidence\/6\/verification\.json/);

    const evidence = await readEvidence(dir);
    assert.deepEqual(evidence, {
      schemaVersion: 1,
      storyId: 6,
      commit: head,
      configHash: hashConfig(config),
      recordedAt: evidence.recordedAt,
      checks: [
        {
          name: "test",
          kind: "test",
          command: "printf 'test ok\\n'",
          exitCode: 0,
          stdoutDigest: sha256("test ok\n"),
          stderrDigest: sha256(""),
        },
        {
          name: "lint",
          kind: "lint",
          command: "printf 'lint ok\\n' >&2",
          exitCode: 0,
          stdoutDigest: sha256(""),
          stderrDigest: sha256("lint ok\n"),
        },
      ],
    });
    assert.equal(
      await readFile(join(dir, ".loomcode/evidence/6/verification.json"), "utf8"),
      serializeVerificationEvidence(evidence),
    );
  });

  it("fails closed on a failing check and records the failing evidence", async () => {
    const { dir } = await setupRepo({
      checks: [
        { name: "test", kind: "test", command: "printf 'boom\\n' >&2; exit 4" },
        { name: "lint", kind: "lint", command: "printf 'lint ok\\n'" },
      ],
    });
    const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

    const result = await runCli(dir, "verify");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Error:.*test/);
    assert.match(result.stderr, /exit 4/);

    const evidence = await readEvidence(dir);
    assert.equal(evidence.commit, head);
    assert.equal(evidence.checks[0]?.exitCode, 4);
    assert.equal(evidence.checks[0]?.stderrDigest, sha256("boom\n"));
    assert.equal(evidence.checks[1]?.exitCode, 0);
  });

  it("refuses dirty trees, wrong branches, missing active stories, empty checks, and invalid options", async () => {
    const { dir } = await setupRepo();
    await writeFile(join(dir, "untracked.txt"), "dirty\n");
    const dirty = await runCli(dir, "verify");
    assert.equal(dirty.code, 1);
    assert.match(dirty.stderr, /Error:.*uncommitted changes/i);

    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "dirty"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "-b", "other"], dir)).code, 0);
    const wrongBranch = await runCli(dir, "verify");
    assert.equal(wrongBranch.code, 1);
    assert.match(wrongBranch.stderr, /Error:/);
    assert.equal((await runGit(["checkout", "-q", BRANCH], dir)).code, 0);

    const noStory = await setupRepo({ activeStory: false });
    const missing = await runCli(noStory.dir, "verify");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Error:.*active story/i);

    const emptyChecks = await setupRepo({ checks: [] });
    const empty = await runCli(emptyChecks.dir, "verify");
    assert.equal(empty.code, 1);
    assert.match(empty.stderr, /Error:.*check/i);

    const unknown = await runCli(dir, "verify", "--force");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Error: Unknown option/);
  });

  it("rejects a check that modifies the working tree while running", async () => {
    const { dir } = await setupRepo({
      checks: [{ name: "test", kind: "test", command: "printf 'changed\\n' > changed.txt" }],
    });
    const result = await runCli(dir, "verify");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Error:/);
    await assert.rejects(readEvidence(dir));
  });
});

describe("cli verify --red e2e", () => {
  it("runs only test checks, records red-test evidence, and exits zero when a test check fails", async () => {
    const { dir, config } = await setupRepo({
      checks: [
        { name: "test", kind: "test", command: "printf 'red\\n' >&2; exit 1" },
        { name: "lint", kind: "lint", command: "printf 'lint ok\\n'" },
      ],
    });
    const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

    const result = await runCli(dir, "verify", "--red");

    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Recorded red-test evidence for story 6/);
    assert.match(result.stdout, new RegExp(head));
    assert.match(result.stdout, /\.loomcode\/evidence\/6\/red\.json/);

    const parsed = parseRedTestEvidence(
      await readFile(join(dir, ".loomcode/evidence/6/red.json"), "utf8"),
    );
    assert.ok(parsed.ok, parsed.ok ? undefined : parsed.error);
    assert.deepEqual(parsed.evidence, {
      schemaVersion: 1,
      storyId: 6,
      commit: head,
      configHash: hashConfig(config),
      recordedAt: parsed.evidence.recordedAt,
      failedChecks: [
        {
          name: "test",
          kind: "test",
          command: "printf 'red\\n' >&2; exit 1",
          exitCode: 1,
          stdoutDigest: sha256(""),
          stderrDigest: sha256("red\n"),
        },
      ],
    });
    await assert.rejects(readFile(join(dir, ".loomcode/evidence/6/verification.json"), "utf8"));
  });

  it("fails closed when every test check passes and records no red-test evidence", async () => {
    const { dir } = await setupRepo();
    const result = await runCli(dir, "verify", "--red");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Error:.*red/i);
    await assert.rejects(readFile(join(dir, ".loomcode/evidence/6/red.json"), "utf8"));
  });

  it("requires red-test evidence for normal behavior verification", async () => {
    const { dir } = await setupRepo({
      storyType: "behavior",
      checks: [
        { name: "test", kind: "test", command: "test -f fixed.txt" },
        { name: "lint", kind: "lint", command: "printf 'lint ok\\n'" },
      ],
    });
    const missing = await runCli(dir, "verify");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /Error:.*red/i);

    const red = await runCli(dir, "verify", "--red");
    assert.equal(red.code, 0, red.stderr);

    await writeFile(join(dir, "fixed.txt"), "implemented\n");
    assert.equal((await runGit(["add", "fixed.txt"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "implement"], dir)).code, 0);
    const verified = await runCli(dir, "verify");
    assert.equal(verified.code, 0, verified.stderr);
    assert.match(verified.stdout, /Verified story 6/);

    await writeFile(
      join(dir, "loomcode.config.json"),
      configText([
        { name: "test", kind: "test", command: "printf 'test ok\\n'" },
        { name: "lint", kind: "lint", command: "printf 'lint ok\\n'" },
      ]),
    );
    assert.equal((await runGit(["add", "loomcode.config.json"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "change config"], dir)).code, 0);
    const changed = await runCli(dir, "verify");
    assert.equal(changed.code, 1);
    assert.match(changed.stderr, /Error:.*config|red/i);
  });

  it("rejects unknown options, duplicate --red, and missing config checks", async () => {
    const { dir } = await setupRepo();
    const unknown = await runCli(dir, "verify", "--red", "--force");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Error: Unknown option/);

    const duplicate = await runCli(dir, "verify", "--red", "--red");
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.stderr, /Error: Duplicate option: --red/);
    await assert.rejects(readFile(join(dir, ".loomcode/evidence/6/red.json"), "utf8"));

    const noTest = await setupRepo({
      checks: [{ name: "lint", kind: "lint", command: "printf 'lint ok\\n'" }],
    });
    const lintOnly = await runCli(noTest.dir, "verify", "--red");
    assert.equal(lintOnly.code, 1);
    assert.match(lintOnly.stderr, /Error:.*test check/i);

    const empty = await setupRepo({ checks: [] });
    const emptyResult = await runCli(empty.dir, "verify", "--red");
    assert.equal(emptyResult.code, 1);
    assert.match(emptyResult.stderr, /Error:.*no checks are configured/i);
  });

  it(
    "prints signal-terminated red checks with the same formatting as verification",
    { skip: process.platform === "win32" },
    async () => {
      const { dir } = await setupRepo({
        storyType: "behavior",
        checks: [{ name: "test", kind: "test", command: "kill -TERM $$" }],
      });
      const result = await runCli(dir, "verify", "--red");
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /check test \(test\): terminated by signal/);
      const parsed = parseRedTestEvidence(
        await readFile(join(dir, ".loomcode/evidence/6/red.json"), "utf8"),
      );
      assert.ok(parsed.ok, parsed.ok ? undefined : parsed.error);
      assert.equal(parsed.evidence.failedChecks[0]?.exitCode, null);
    },
  );
});
