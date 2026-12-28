import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { GitCli } from "../../src/adapters/git-cli.ts";
import { initGitRepo, makeTempDir, removeTempDir, runGit } from "../helpers/temp.ts";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

describe("adapters/git-cli", () => {
  it("returns null repository root outside a Git repository", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const git = new GitCli();
    assert.equal(await git.getRepositoryRoot(dir), null);
  });

  it("returns the repository root from a subdirectory", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const nested = join(dir, "nested", "dir");
    await mkdir(nested, { recursive: true });
    const root = await new GitCli().getRepositoryRoot(nested);
    assert.equal(root, dir);
  });

  it("lists remote URLs from the repository", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const git = new GitCli();
    assert.deepEqual(await git.getRemoteUrls(dir), []);

    const first = "https://github.com/acme/demo.git";
    const second = "git@github.com:acme/other.git";
    assert.equal((await runGit(["remote", "add", "origin", first], dir)).code, 0);
    assert.equal((await runGit(["remote", "add", "upstream", second], dir)).code, 0);
    assert.deepEqual((await git.getRemoteUrls(dir)).sort(), [first, second].sort());
  });

  it("rejects when git cannot list remotes outside a repository", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await assert.rejects(new GitCli().getRemoteUrls(dir));
  });
});
