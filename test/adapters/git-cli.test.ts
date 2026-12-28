import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GitCli } from "../../src/adapters/git-cli.ts";
import { initGitRepo, makeTempDir, removeTempDir, runGit } from "../helpers/temp.ts";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

async function makeCommittedRepo(branch = "main"): Promise<string> {
  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", branch], dir)).code, 0);
  assert.equal((await runGit(["config", "user.email", "test@example.com"], dir)).code, 0);
  assert.equal((await runGit(["config", "user.name", "Test Developer"], dir)).code, 0);
  assert.equal((await runGit(["config", "commit.gpgsign", "false"], dir)).code, 0);
  await writeFile(join(dir, "file.txt"), "initial\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  return dir;
}

describe("adapters/git-cli", () => {
  it("reports the current branch, branches, and detached HEAD", async () => {
    const dir = await makeCommittedRepo();
    const git = new GitCli();
    assert.equal(await git.getCurrentBranch(dir), "main");
    assert.deepEqual(await git.getBranchNames(dir), ["main"]);

    const detached = await runGit(["checkout", "-q", "--detach", "HEAD"], dir);
    assert.equal(detached.code, 0, detached.stderr);
    assert.equal(await git.getCurrentBranch(dir), null);

    const branch = await runGit(["checkout", "-q", "-b", "release/v0.1.0"], dir);
    assert.equal(branch.code, 0, branch.stderr);
    assert.deepEqual(await git.getBranchNames(dir), ["main", "release/v0.1.0"]);
    assert.equal(await git.getCurrentBranch(dir), "release/v0.1.0");
  });

  it("includes remote branch names without origin/HEAD", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "-u", "origin", "main"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "-b", "release/v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "-u", "origin", "release/v0.1.0"], dir)).code, 0);
    const git = new GitCli();
    const names = await git.getBranchNames(dir);
    assert.deepEqual(names, ["main", "release/v0.1.0"]);

    const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    const extra = await runGit(["update-ref", "refs/remotes/upstream/release/v9.0.0", head], dir);
    assert.equal(extra.code, 0, extra.stderr);
    assert.deepEqual(await git.getBranchNames(dir), ["main", "release/v0.1.0", "release/v9.0.0"]);
    assert.deepEqual(await git.getBranchNames(dir, "origin"), ["main", "release/v0.1.0"]);
  });

  it("fetches and prunes remote-tracking branches", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "-u", "origin", "main"], dir)).code, 0);
    assert.equal((await runGit(["branch", "release/v0.1.0", "main"], origin)).code, 0);

    const git = new GitCli();
    await git.fetchRemote(dir, "origin");
    const refs = await runGit(["for-each-ref", "--format=%(refname)", "refs/remotes/origin"], dir);
    assert.match(refs.stdout, /refs\/remotes\/origin\/release\/v0\.1\.0/);

    assert.equal((await runGit(["branch", "-D", "release/v0.1.0"], origin)).code, 0);
    await git.fetchRemote(dir, "origin");
    const pruned = await runGit(
      ["for-each-ref", "--format=%(refname)", "refs/remotes/origin"],
      dir,
    );
    assert.doesNotMatch(pruned.stdout, /release\/v0\.1\.0/);
    await assert.rejects(git.fetchRemote(dir, "missing"));
  });

  it("fetches all remote branches in a single-branch clone", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const source = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], source)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], source)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main:release/v0.1.0"], source)).code, 0);
    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal(
      (
        await runGit(
          ["clone", "-q", "--single-branch", "--branch", "main", origin, clone],
          cloneParent,
        )
      ).code,
      0,
    );

    const git = new GitCli();
    assert.deepEqual(await git.getBranchNames(clone, "origin"), ["main"]);
    await git.fetchRemote(clone, "origin");
    assert.deepEqual(await git.getBranchNames(clone, "origin"), ["main", "release/v0.1.0"]);
  });

  it("resolves branch names for remotes whose names contain slashes", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "team/origin", origin], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "team/origin", "main"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "team/origin", "main:release/v0.1.0"], dir)).code, 0);

    const git = new GitCli();
    await git.fetchRemote(dir, "team/origin");
    assert.deepEqual(await git.getBranchNames(dir, "team/origin"), ["main", "release/v0.1.0"]);
  });

  it("detects dirty and clean working trees", async () => {
    const dir = await makeCommittedRepo();
    const git = new GitCli();
    assert.equal(await git.isWorkingTreeClean(dir), true);
    await writeFile(join(dir, "untracked.txt"), "dirty\n");
    assert.equal(await git.isWorkingTreeClean(dir), false);
    assert.equal((await runGit(["config", "status.showUntrackedFiles", "no"], dir)).code, 0);
    assert.equal(await git.isWorkingTreeClean(dir), false);
  });

  it("checks whether a tracked file matches HEAD", async () => {
    const dir = await makeCommittedRepo();
    const git = new GitCli();
    assert.equal(await git.isFileCommittedClean(dir, "missing.json"), false);

    await writeFile(join(dir, "loomcode.approvals.json"), "{}\n");
    await git.commitFile(dir, "loomcode.approvals.json", "chore: add record");
    assert.equal(await git.isFileCommittedClean(dir, "loomcode.approvals.json"), true);

    assert.equal((await runGit(["config", "core.autocrlf", "true"], dir)).code, 0);
    await writeFile(join(dir, "loomcode.approvals.json"), "{}\r\n");
    assert.equal(await git.isFileCommittedClean(dir, "loomcode.approvals.json"), true);
    assert.equal((await runGit(["config", "core.autocrlf", "false"], dir)).code, 0);

    await writeFile(join(dir, "loomcode.approvals.json"), '{"changed":true}\n');
    assert.equal(await git.isFileCommittedClean(dir, "loomcode.approvals.json"), false);
    assert.equal(
      (await runGit(["update-index", "--assume-unchanged", "loomcode.approvals.json"], dir)).code,
      0,
    );
    assert.equal(await git.isFileCommittedClean(dir, "loomcode.approvals.json"), false);
  });

  it("commits only the requested path and fails without leaving it staged", async () => {
    const dir = await makeCommittedRepo();
    const git = new GitCli();
    await writeFile(join(dir, "loomcode.approvals.json"), "{}\n");
    await writeFile(join(dir, "unrelated.txt"), "keep me uncommitted\n");
    assert.equal(await git.isFileTracked(dir, "loomcode.approvals.json"), false);
    await git.commitFile(dir, "loomcode.approvals.json", "chore: record approval");
    assert.equal(await git.isFileTracked(dir, "loomcode.approvals.json"), true);
    const log = await runGit(["log", "-1", "--name-only", "--format=%s"], dir);
    assert.match(log.stdout, /chore: record approval/);
    assert.match(log.stdout, /loomcode\.approvals\.json/);
    assert.doesNotMatch(log.stdout, /unrelated\.txt/);
    assert.equal(await git.isWorkingTreeClean(dir), false);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout.trim(), "?? unrelated.txt");

    const hook = join(dir, ".git", "hooks", "pre-commit");
    await writeFile(hook, "#!/bin/sh\nexit 1\n");
    await chmod(hook, 0o755);
    await writeFile(join(dir, "loomcode.approvals.json"), '{"changed":true}\n');
    await assert.rejects(git.commitFile(dir, "loomcode.approvals.json", "chore: fail"));
    const status = (await runGit(["status", "--porcelain"], dir)).stdout;
    assert.doesNotMatch(status, /^A |^M /m);
    assert.match(status, /loomcode\.approvals\.json/);
  });

  it("pushes a branch to a remote and rejects failures", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    const git = new GitCli();
    await git.pushBranch(dir, "origin", "main");
    const refs = await runGit(["branch", "--list"], origin);
    assert.match(refs.stdout, /main/);
    await assert.rejects(git.pushBranch(dir, "missing", "main"));
  });

  it("rejects branch and status queries outside a repository", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const git = new GitCli();
    assert.equal(await git.getCurrentBranch(dir), null);
    await assert.rejects(git.getBranchNames(dir));
    await assert.rejects(git.fetchRemote(dir, "origin"));
    await assert.rejects(git.isWorkingTreeClean(dir));
    await assert.rejects(git.getRemotes(dir));
    await assert.rejects(git.isFileTracked(dir, "file.txt"));
    await assert.rejects(git.commitFile(dir, "file.txt", "message"));
    await assert.rejects(git.pushBranch(dir, "origin", "main"));
  });
  it("returns null repository root outside a Git repository", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const git = new GitCli();
    assert.equal(await git.getRepositoryRoot(dir), null);
  });

  it("rejects repository root lookup when repository metadata is broken", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const brokenRoot = join(dir, "repo");
    const sub = join(brokenRoot, "sub");
    await mkdir(sub, { recursive: true });
    await writeFile(join(brokenRoot, ".git"), "gitdir: /nonexistent/gitdir\n");
    await assert.rejects(new GitCli().getRepositoryRoot(sub));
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

  it("lists configured remotes with separate push URLs", async () => {
    const dir = await makeCommittedRepo();
    const git = new GitCli();
    assert.deepEqual(await git.getRemotes(dir), []);

    assert.equal(
      (await runGit(["remote", "add", "origin", "https://github.com/acme/demo.git"], dir)).code,
      0,
    );
    assert.equal(
      (await runGit(["remote", "set-url", "--push", "origin", "git@github.com:acme/demo.git"], dir))
        .code,
      0,
    );
    assert.equal((await runGit(["remote", "add", "upstream", "/tmp/local.git"], dir)).code, 0);
    assert.deepEqual(await git.getRemotes(dir), [
      {
        name: "origin",
        fetchUrls: ["https://github.com/acme/demo.git"],
        pushUrls: ["git@github.com:acme/demo.git"],
      },
      {
        name: "upstream",
        fetchUrls: ["/tmp/local.git"],
        pushUrls: ["/tmp/local.git"],
      },
    ]);

    assert.equal(
      (
        await runGit(
          ["remote", "set-url", "--add", "origin", "https://github.com/acme/fetch.git"],
          dir,
        )
      ).code,
      0,
    );
    assert.equal(
      (
        await runGit(
          ["remote", "set-url", "--add", "--push", "origin", "git@github.com:acme/other.git"],
          dir,
        )
      ).code,
      0,
    );
    const all = await git.getRemotes(dir);
    assert.deepEqual(all[0], {
      name: "origin",
      fetchUrls: ["https://github.com/acme/demo.git", "https://github.com/acme/fetch.git"],
      pushUrls: ["git@github.com:acme/demo.git", "git@github.com:acme/other.git"],
    });
  });

  it("reads remote URLs from included and global config", async () => {
    const dir = await makeCommittedRepo();
    const git = new GitCli();
    assert.equal(
      (await runGit(["remote", "add", "origin", "https://github.com/acme/demo.git"], dir)).code,
      0,
    );
    const included = join(dir, "included.gitconfig");
    await writeFile(included, '[remote "origin"]\n\tpushurl = /tmp/from-include.git\n');
    assert.equal((await runGit(["config", "--local", "include.path", included], dir)).code, 0);
    const globalConfig = join(dir, "global.gitconfig");
    await writeFile(globalConfig, '[remote "upstream"]\n\turl = /tmp/from-global.git\n');

    const previous = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    try {
      const remotes = (await git.getRemotes(dir)).sort((a, b) => a.name.localeCompare(b.name));
      assert.deepEqual(remotes, [
        {
          name: "origin",
          fetchUrls: ["https://github.com/acme/demo.git"],
          pushUrls: ["/tmp/from-include.git"],
        },
        {
          name: "upstream",
          fetchUrls: ["/tmp/from-global.git"],
          pushUrls: ["/tmp/from-global.git"],
        },
      ]);
    } finally {
      if (previous === undefined) {
        delete process.env.GIT_CONFIG_GLOBAL;
      } else {
        process.env.GIT_CONFIG_GLOBAL = previous;
      }
    }
  });
});
