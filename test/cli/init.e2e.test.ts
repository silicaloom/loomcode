import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { initGitRepo, makeTempDir, removeTempDir, runGit, runProcess } from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const cliPath = join(repoRoot, "src/cli.ts");
const GITHUB_URL = "https://github.com/acme/demo.git";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

async function makeRepo(remotes: Record<string, string> = { origin: GITHUB_URL }): Promise<string> {
  const dir = await makeTempDir();
  dirs.push(dir);
  await initGitRepo(dir, remotes);
  return dir;
}

function runInit(cwd: string): Promise<Awaited<ReturnType<typeof runProcess>>> {
  return runProcess(process.execPath, [cliPath, "init"], cwd);
}

describe("cli init e2e", () => {
  it("initializes a GitHub-backed repository and leaves config tracked", async () => {
    const dir = await makeRepo();
    const result = await runInit(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Initialized LoomCode/);
    assert.match(result.stdout, /loomcode\.config\.json/);

    const config = JSON.parse(await readFile(join(dir, "loomcode.config.json"), "utf8"));
    assert.deepEqual(config, {
      checks: [],
      coverageTarget: 90,
      secretScan: true,
      versionFiles: [],
      initialVersion: "v0.1.0",
    });

    const evidenceDir = await stat(join(dir, ".loomcode", "evidence"));
    assert.equal(evidenceDir.isDirectory(), true);
    assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), ".loomcode/\n");

    assert.equal((await runGit(["check-ignore", "-q", ".loomcode/evidence/x"], dir)).code, 0);
    assert.equal((await runGit(["check-ignore", "-q", "loomcode.config.json"], dir)).code, 1);
  });

  it("resolves the layout root when invoked from a subdirectory", async () => {
    const dir = await makeRepo();
    const nested = join(dir, "packages", "app");
    await mkdir(nested, { recursive: true });
    const result = await runInit(nested);
    assert.equal(result.code, 0, result.stderr);
    assert.equal((await stat(join(dir, "loomcode.config.json"))).isFile(), true);
    assert.equal((await stat(join(dir, ".loomcode", "evidence"))).isDirectory(), true);
  });

  it("is idempotent across re-runs", async () => {
    const dir = await makeRepo();
    assert.equal((await runInit(dir)).code, 0);

    const custom = { ...JSON.parse(await readFile(join(dir, "loomcode.config.json"), "utf8")) };
    custom.coverageTarget = 80;
    const configText = JSON.stringify(custom, null, 2) + "\n";
    await writeFile(join(dir, "loomcode.config.json"), configText);
    const evidenceFile = join(dir, ".loomcode", "evidence", "story-1", "note.txt");
    await mkdir(join(dir, ".loomcode", "evidence", "story-1"), { recursive: true });
    await writeFile(evidenceFile, "kept\n");

    const result = await runInit(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(await readFile(join(dir, "loomcode.config.json"), "utf8"), configText);
    assert.equal(await readFile(evidenceFile, "utf8"), "kept\n");
    const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
    assert.equal(gitignore.split("\n").filter((line) => line === ".loomcode/").length, 1);
  });

  it("fails clearly outside a Git repository without creating files", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const result = await runInit(dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /not a git repository/i);
    await assert.rejects(stat(join(dir, "loomcode.config.json")));
  });

  it("fails clearly without a GitHub remote", async () => {
    for (const remotes of [{}, { origin: "https://gitlab.com/acme/demo.git" }]) {
      const dir = await makeRepo(remotes);
      const result = await runInit(dir);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /github remote/i);
      await assert.rejects(stat(join(dir, "loomcode.config.json")));
      await assert.rejects(stat(join(dir, ".loomcode")));
    }
  });

  it("rejects unknown or missing commands with usage", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    for (const args of [[], ["bogus"]]) {
      const result = await runProcess(process.execPath, [cliPath, ...args], dir);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /usage/i);
    }
  });
});
