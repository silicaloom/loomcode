import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { chmod, mkdir, rm, symlink, writeFile } from "node:fs/promises";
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

  it("reports working tree changes with exact paths and kinds", async () => {
    const dir = await makeCommittedRepo();
    await writeFile(join(dir, "tracked.txt"), "tracked\n");
    await writeFile(join(dir, "deleted.txt"), "deleted\n");
    await writeFile(join(dir, "space name.txt"), "space\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "extra files"], dir)).code, 0);

    await writeFile(join(dir, "tracked.txt"), "modified\n");
    await writeFile(join(dir, "staged.txt"), "staged\n");
    assert.equal((await runGit(["add", "staged.txt"], dir)).code, 0);
    await writeFile(join(dir, "staged-deleted.txt"), "gone\n");
    assert.equal((await runGit(["add", "staged-deleted.txt"], dir)).code, 0);
    await rm(join(dir, "staged-deleted.txt"));
    await rm(join(dir, "deleted.txt"));
    await writeFile(join(dir, "untracked.txt"), "untracked\n");
    await writeFile(join(dir, "a b.txt"), "spaced\n");

    const git = new GitCli();
    const changes = await git.getWorkingTreeChanges(dir);
    const byPath = new Map(changes.map((change) => [change.path, change.kind]));
    assert.equal(byPath.get("tracked.txt"), "modified");
    assert.equal(byPath.get("staged.txt"), "added");
    assert.equal(byPath.get("staged-deleted.txt"), "added");
    assert.equal(byPath.get("deleted.txt"), "deleted");
    assert.equal(byPath.get("untracked.txt"), "untracked");
    assert.equal(byPath.get("a b.txt"), "untracked");
    assert.equal(
      changes.some((change) => change.path === "file.txt"),
      false,
    );

    await assert.rejects(new GitCli().getWorkingTreeChanges(join(dir, "missing")));
  });

  it("reports conflicted working tree changes", async () => {
    const dir = await makeCommittedRepo();
    await writeFile(join(dir, "conflict.txt"), "base\n");
    assert.equal((await runGit(["add", "conflict.txt"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "base"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "-b", "other"], dir)).code, 0);
    await writeFile(join(dir, "conflict.txt"), "other\n");
    assert.equal((await runGit(["add", "conflict.txt"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "other"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    await writeFile(join(dir, "conflict.txt"), "main\n");
    assert.equal((await runGit(["add", "conflict.txt"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "main"], dir)).code, 0);
    const merge = await runGit(["merge", "other"], dir);
    assert.notEqual(merge.code, 0);

    const changes = await new GitCli().getWorkingTreeChanges(dir);
    assert.deepEqual(changes, [{ path: "conflict.txt", kind: "conflicted" }]);
  });

  it("commits multiple requested paths including untracked and deleted files", async () => {
    const dir = await makeCommittedRepo();
    await writeFile(join(dir, "deleted.txt"), "deleted\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "extra"], dir)).code, 0);

    await writeFile(join(dir, "file.txt"), "changed\n");
    await runGit(["rm", "-q", "deleted.txt"], dir);
    await writeFile(join(dir, "new file.txt"), "new\n");
    await writeFile(join(dir, "untouched.txt"), "leave me\n");
    assert.equal((await runGit(["add", "untouched.txt"], dir)).code, 0);
    await writeFile(join(dir, "outside.txt"), "leave me too\n");

    const git = new GitCli();
    await git.commitPaths(dir, ["file.txt", "deleted.txt", "new file.txt"], "chore: commit bundle");
    const committed = await runGit(["show", "--name-only", "--format=%s", "HEAD"], dir);
    assert.match(committed.stdout, /chore: commit bundle/);
    assert.match(committed.stdout, /file\.txt/);
    assert.match(committed.stdout, /deleted\.txt/);
    assert.match(committed.stdout, /new file\.txt/);
    assert.doesNotMatch(committed.stdout, /untouched\.txt/);
    assert.doesNotMatch(committed.stdout, /outside\.txt/);
    const status = (await runGit(["status", "--porcelain"], dir)).stdout;
    assert.match(status, /^A {2}untouched\.txt$/m);
    assert.match(status, /^\?\? outside\.txt$/m);
  });

  it("force switches branches and reports force switch failures", async () => {
    const dir = await makeCommittedRepo();
    const git = new GitCli();
    assert.equal((await runGit(["switch", "-q", "-c", "other"], dir)).code, 0);
    await writeFile(join(dir, "file.txt"), "dirty\n");
    await git.forceSwitchBranch(dir, "main");
    assert.equal(await git.getCurrentBranch(dir), "main");
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
    assert.equal((await runGit(["show", "HEAD:file.txt"], dir)).stdout, "initial\n");
    await assert.rejects(git.forceSwitchBranch(dir, "missing"));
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
    await assert.rejects(git.getCurrentBranch(dir));
    await assert.rejects(git.getBranchNames(dir));
    await assert.rejects(git.fetchRemote(dir, "origin"));
    await assert.rejects(git.isWorkingTreeClean(dir));
    await assert.rejects(git.getWorkingTreeChanges(dir));
    await assert.rejects(git.forceSwitchBranch(dir, "main"));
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

  it("lists lightweight and annotated remote tags by their peeled commits", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    const first = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["tag", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["tag", "not-a-version"], dir)).code, 0);
    await writeFile(join(dir, "file.txt"), "second\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "second"], dir)).code, 0);
    const second = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["tag", "-a", "-m", "v0.2.0", "v0.2.0"], dir)).code, 0);
    assert.equal((await runGit(["branch", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "--all", "origin"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "--tags", "origin"], dir)).code, 0);
    assert.equal((await runGit(["tag", "local-only"], dir)).code, 0);

    const git = new GitCli();
    const tags = (await git.getRemoteTags(dir, "origin")).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    assert.deepEqual(tags, [
      { name: "not-a-version", commit: first },
      { name: "v0.1.0", commit: first },
      { name: "v0.2.0", commit: second },
    ]);
    await assert.rejects(git.getRemoteTags(dir, "missing"));
  });

  it("queries the remote branch tip with ls-remote", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    const main = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "-b", "feature"], dir)).code, 0);
    await writeFile(join(dir, "feature.txt"), "feature\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "feature work"], dir)).code, 0);
    const feature = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["push", "-q", "origin", "feature"], dir)).code, 0);

    const git = new GitCli();
    assert.equal(await git.getRemoteBranchSha(dir, "origin", "main"), main);
    assert.equal(await git.getRemoteBranchSha(dir, "origin", "feature"), feature);
    assert.equal(await git.getRemoteBranchSha(dir, "origin", "missing"), null);
    await assert.rejects(
      git.getRemoteBranchSha(dir, "missing", "main"),
      /git ls-remote --heads missing failed/,
    );
  });

  it("resolves refs, tests ancestry, and reads first-parent history", async () => {
    const dir = await makeCommittedRepo();
    const base = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["tag", "-a", "-m", "v0.1.0", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "-b", "feature"], dir)).code, 0);
    await writeFile(join(dir, "feature.txt"), "feature\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "feature work"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    assert.equal(
      (
        await runGit(
          ["merge", "--no-ff", "-q", "-m", "Merge feature\n\nLoomCode-Story: 2", "feature"],
          dir,
        )
      ).code,
      0,
    );
    const merge = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    await writeFile(join(dir, "file.txt"), "later\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "later"], dir)).code, 0);
    const later = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["checkout", "-q", "-b", "sibling", base], dir)).code, 0);
    await writeFile(join(dir, "sibling.txt"), "sibling\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "sibling"], dir)).code, 0);
    const sibling = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

    const git = new GitCli();
    assert.equal(await git.resolveRef(dir, "refs/heads/main"), later);
    assert.equal(await git.resolveRef(dir, "v0.1.0"), base);
    assert.equal(await git.resolveRef(dir, "refs/heads/missing"), null);
    assert.equal(await git.isAncestor(dir, base, later), true);
    assert.equal(await git.isAncestor(dir, later, base), false);
    assert.equal(await git.isAncestor(dir, sibling, later), false);
    await assert.rejects(git.isAncestor(dir, "not-a-ref", later));

    const recent = await git.getFirstParentCommits(dir, "main", "v0.1.0");
    assert.deepEqual(
      recent.map((commit) => commit.sha),
      [later, merge],
    );
    assert.deepEqual(recent.find((commit) => commit.sha === merge)?.parents.length, 2);
    assert.match(recent.find((commit) => commit.sha === merge)?.message ?? "", /LoomCode-Story: 2/);
    const all = await git.getFirstParentCommits(dir, "main");
    assert.equal(all.at(-1)?.sha, base);
    assert.equal(
      all.some((commit) => commit.sha === sibling),
      false,
    );
  });

  it("returns the zero-context diff between a base and a branch head", async () => {
    const dir = await makeCommittedRepo();
    const base = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["checkout", "-q", "-b", "feature"], dir)).code, 0);
    await writeFile(join(dir, "with space.txt"), "one\n");
    await writeFile(join(dir, "file.txt"), "changed\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "feature"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    await writeFile(join(dir, "main-only.txt"), "main\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "main advance"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "feature"], dir)).code, 0);

    const git = new GitCli();
    const diff = await git.getDiff(dir, base, "feature");
    assert.match(diff, /diff --git a\/file\.txt b\/file\.txt/);
    assert.match(diff, /@@ -1 \+1 @@/);
    assert.doesNotMatch(diff, /^ initial$/m);
    assert.match(diff, /\+changed/);
    assert.match(diff, /\+one/);
    assert.doesNotMatch(diff, /main-only/);
    assert.match(diff, /diff --git a\/with space\.txt b\/with space\.txt/);
    assert.deepEqual(await git.getDiff(dir, base, base), "");
    await assert.rejects(git.getDiff(dir, "missing-ref", "feature"), /git diff/);
  });

  it("returns exact changed paths with whitespace and submodule changes", async () => {
    const dir = await makeCommittedRepo();
    const base = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    const sub = await makeCommittedRepo();
    const subSha = (await runGit(["rev-parse", "HEAD"], sub)).stdout.trim();
    assert.equal((await runGit(["checkout", "-q", "-b", "feature"], dir)).code, 0);
    await writeFile(join(dir, "loomcode.approvals.json"), "{}\n");
    await writeFile(join(dir, "loomcode.approvals.json "), "trailing space\n");
    await writeFile(join(dir, " leading.txt"), "leading space\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    const gitlink = await runGit(
      ["update-index", "--add", "--cacheinfo", `160000,${subSha},vendor/sub`],
      dir,
    );
    assert.equal(gitlink.code, 0, gitlink.stderr);
    assert.equal((await runGit(["commit", "-q", "-m", "approval"], dir)).code, 0);
    const feature = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["config", "diff.ignoreSubmodules", "all"], dir)).code, 0);

    const git = new GitCli();
    const changed = await git.getChangedPaths(dir, base, feature);
    assert.deepEqual(changed.sort(), [
      " leading.txt",
      "loomcode.approvals.json",
      "loomcode.approvals.json ",
      "vendor/sub",
    ]);
  });

  it("lists paths changed on a branch relative to its merge base", async () => {
    const dir = await makeCommittedRepo();
    const base = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["checkout", "-q", "-b", "feature"], dir)).code, 0);
    await writeFile(join(dir, "loomcode.approvals.json"), "{}\n");
    await writeFile(join(dir, "evil.txt"), "unexpected\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "approval"], dir)).code, 0);
    const feature = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    await writeFile(join(dir, "file.txt"), "later\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "later"], dir)).code, 0);
    const later = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

    const git = new GitCli();
    const changed = await git.getChangedPaths(dir, later, feature);
    assert.deepEqual(changed.sort(), ["evil.txt", "loomcode.approvals.json"]);
    assert.equal(changed.includes("file.txt"), false);
    assert.deepEqual(await git.getChangedPaths(dir, base, base), []);
    await assert.rejects(git.getChangedPaths(dir, "missing-ref", later), /git diff/);
  });

  it("reads first-parent history larger than the default execFile buffer", async () => {
    const dir = await makeCommittedRepo();
    const messagePath = join(dir, "message.txt");
    await writeFile(messagePath, `large message\n\n${"x".repeat(1_200_000)}\n`);
    const committed = await runGit(["commit", "-q", "--allow-empty", "-F", messagePath], dir);
    assert.equal(committed.code, 0, committed.stderr);

    const git = new GitCli();
    const commits = await git.getFirstParentCommits(dir, "main");
    assert.equal(commits.length, 2);
    assert.ok((commits[0]?.message.length ?? 0) > 1_100_000);
  });

  it("fetches remote tags without pruning local-only tags", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
    assert.equal((await runGit(["tag", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "v0.1.0"], dir)).code, 0);
    assert.equal((await runGit(["tag", "local-only"], dir)).code, 0);
    assert.equal((await runGit(["tag", "-d", "v0.1.0"], dir)).code, 0);

    const git = new GitCli();
    await git.fetchRemote(dir, "origin");
    const localTags = await runGit(["for-each-ref", "--format=%(refname)", "refs/tags"], dir);
    assert.match(localTags.stdout, /refs\/tags\/local-only/);
    assert.match(localTags.stdout, /refs\/tags\/v0\.1\.0/);
    const remoteTags = (await git.getRemoteTags(dir, "origin")).map((tag) => tag.name).sort();
    assert.deepEqual(remoteTags, ["v0.1.0"]);
  });

  it("creates, switches, deletes, and syncs branches from a remote", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
    const git = new GitCli();

    await git.createLocalBranch(dir, "release/v0.1.0", "main");
    assert.equal(await git.getCurrentBranch(dir), "main");
    await git.createAndSwitchBranch(dir, "task/1-work", "release/v0.1.0");
    assert.equal(await git.getCurrentBranch(dir), "task/1-work");
    await git.switchBranch(dir, "main");
    await git.deleteLocalBranch(dir, "task/1-work");
    const branches = (await runGit(["branch", "--format=%(refname:short)"], dir)).stdout
      .split(/\r?\n/)
      .filter(Boolean)
      .sort();
    assert.deepEqual(branches, ["main", "release/v0.1.0"]);

    await git.fetchRemote(dir, "origin");
    await assert.rejects(git.syncBranchFromRemote(dir, "origin", "release/v0.1.0"), /not found/i);

    const pushed = await runGit(["push", "-q", "origin", "release/v0.1.0"], dir);
    assert.equal(pushed.code, 0, pushed.stderr);
    const pushedMain = await runGit(["push", "-q", "origin", "main"], dir);
    assert.equal(pushedMain.code, 0, pushedMain.stderr);
    await git.fetchRemote(dir, "origin");

    // Remote branch missing locally is created.
    await git.deleteLocalBranch(dir, "release/v0.1.0");
    await git.syncBranchFromRemote(dir, "origin", "release/v0.1.0");
    assert.equal(
      await git.resolveRef(dir, "refs/heads/release/v0.1.0"),
      await git.resolveRef(dir, "refs/remotes/origin/release/v0.1.0"),
    );

    // Advance the remote from a second clone, then sync while another branch is checked out.
    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", origin, clone], cloneParent)).code, 0);
    for (const [key, value] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test Developer"],
      ["commit.gpgsign", "false"],
    ] as const) {
      assert.equal((await runGit(["config", key, value], clone)).code, 0);
    }
    assert.equal((await runGit(["checkout", "-q", "release/v0.1.0"], clone)).code, 0);
    await writeFile(join(clone, "remote.txt"), "remote\n");
    assert.equal((await runGit(["add", "."], clone)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "remote advance"], clone)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "release/v0.1.0"], clone)).code, 0);
    const remoteHead = (await runGit(["rev-parse", "HEAD"], clone)).stdout.trim();

    await git.fetchRemote(dir, "origin");
    await git.syncBranchFromRemote(dir, "origin", "release/v0.1.0");
    assert.equal(await git.resolveRef(dir, "refs/heads/release/v0.1.0"), remoteHead);

    // Sync while checked out on the branch fast-forwards it.
    assert.equal((await runGit(["checkout", "-q", "release/v0.1.0"], clone)).code, 0);
    await writeFile(join(clone, "remote2.txt"), "remote2\n");
    assert.equal((await runGit(["add", "."], clone)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "remote advance 2"], clone)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "release/v0.1.0"], clone)).code, 0);
    const remoteHead2 = (await runGit(["rev-parse", "HEAD"], clone)).stdout.trim();
    await git.fetchRemote(dir, "origin");
    await git.switchBranch(dir, "release/v0.1.0");
    await git.syncBranchFromRemote(dir, "origin", "release/v0.1.0");
    assert.equal(await git.resolveRef(dir, "refs/heads/release/v0.1.0"), remoteHead2);

    // Local ahead is refused.
    await writeFile(join(dir, "local.txt"), "local\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "local ahead"], dir)).code, 0);
    await assert.rejects(
      git.syncBranchFromRemote(dir, "origin", "release/v0.1.0"),
      /ahead.*refusing/i,
    );
  });

  it("deletes a remote branch and rejects missing branches", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main:release/v0.1.0"], dir)).code, 0);
    const git = new GitCli();
    await git.deleteRemoteBranch(dir, "origin", "release/v0.1.0");
    const refs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(refs.stdout, /release\/v0\.1\.0/);
    await assert.rejects(git.deleteRemoteBranch(dir, "origin", "release/v0.1.0"));
  });

  it("refuses to sync diverged branches and rejects sync outside a repository", async () => {
    const origin = await makeTempDir();
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    const dir = await makeCommittedRepo();
    assert.equal((await runGit(["remote", "add", "origin", origin], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", "-b", "main", origin, clone], cloneParent)).code, 0);
    for (const [key, value] of [
      ["user.email", "test@example.com"],
      ["user.name", "Test Developer"],
      ["commit.gpgsign", "false"],
    ] as const) {
      assert.equal((await runGit(["config", key, value], clone)).code, 0);
    }
    await writeFile(join(dir, "local.txt"), "local\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "local"], dir)).code, 0);

    await writeFile(join(clone, "remote.txt"), "remote\n");
    assert.equal((await runGit(["add", "."], clone)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "remote"], clone)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], clone)).code, 0);

    const git = new GitCli();
    await git.fetchRemote(dir, "origin");
    await assert.rejects(git.syncBranchFromRemote(dir, "origin", "main"), /diverged.*refusing/i);

    const outside = await makeTempDir();
    dirs.push(outside);
    await assert.rejects(git.syncBranchFromRemote(outside, "origin", "main"));
  });

  it("reads regular committed files at a ref and returns null for missing or non-file entries", async () => {
    const dir = await makeCommittedRepo();
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs", "note.md"), "# Note\n");
    if (process.platform !== "win32") {
      await symlink("file.txt", join(dir, "link.txt"));
    }
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "add entries"], dir)).code, 0);

    const git = new GitCli();
    assert.equal(await git.readFileAtRef(dir, "HEAD", "docs/note.md"), "# Note\n");
    assert.equal(await git.readFileAtRef(dir, "HEAD", "missing.txt"), null);
    assert.equal(await git.readFileAtRef(dir, "HEAD", "docs"), null);
    if (process.platform !== "win32") {
      assert.equal(await git.readFileAtRef(dir, "HEAD", "link.txt"), null);
    }
    await assert.rejects(git.readFileAtRef(dir, "refs/heads/no-such-branch", "file.txt"));

    const outside = await makeTempDir();
    dirs.push(outside);
    await assert.rejects(git.readFileAtRef(outside, "HEAD", "file.txt"));
  });
});
