import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { createGitCliAdapter } from "../../src/adapters/git-cli.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initRepo(): string {
  const dir = makeTempDir("loomcode-git-cli-");
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("git-cli adapter", () => {
  const git = createGitCliAdapter();

  it("resolves repository root from root and nested dirs, and returns undefined outside git", async () => {
    const repo = initRepo();
    const nested = path.join(repo, "a", "b");
    fs.mkdirSync(nested, { recursive: true });
    const outside = makeTempDir("loomcode-no-git-");

    const realRepo = fs.realpathSync(repo);
    assert.equal(await git.findRepositoryRoot(repo), realRepo);
    assert.equal(await git.findRepositoryRoot(nested), realRepo);
    assert.equal(await git.findRepositoryRoot(outside), undefined);
  });

  it("returns deduplicated remote URLs including paths containing spaces", async () => {
    const repo = initRepo();
    assert.deepEqual(await git.getRemoteUrls(repo), []);

    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/example/repo.git"],
      { cwd: repo },
    );
    execFileSync(
      "git",
      ["remote", "add", "backup", "/tmp/my local repo/backup.git"],
      { cwd: repo },
    );
    execFileSync(
      "git",
      ["remote", "set-url", "--push", "origin", "git@github.com:example/repo"],
      { cwd: repo },
    );

    const urls = await git.getRemoteUrls(repo);
    assert.deepEqual(
      urls?.sort(),
      [
        "/tmp/my local repo/backup.git",
        "git@github.com:example/repo",
        "https://github.com/example/repo.git",
      ].sort(),
    );
  });

  it("returns undefined from getRemoteUrls outside a git repository", async () => {
    const outside = makeTempDir("loomcode-no-git-remotes-");
    assert.equal(await git.getRemoteUrls(outside), undefined);
  });
});
