import assert from "node:assert/strict";
import { chmod, mkdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import {
  assertWorkspaceError,
  loadWorkspaceModules,
  makeTempDir,
  type GitPortLike,
} from "../helpers/workspace.ts";

function makeFakeGit(options: { createWorktree?: boolean } = {}): {
  git: GitPortLike;
  addCalls: Array<Record<string, unknown>>;
  removeCalls: Array<Record<string, unknown>>;
  revParseCalls: string[];
} {
  const addCalls: Array<Record<string, unknown>> = [];
  const removeCalls: Array<Record<string, unknown>> = [];
  const revParseCalls: string[] = [];
  const git = {
    async worktreeAdd(
      repoDir: string,
      worktreePath: string,
      worktreeOptions?: Record<string, unknown>,
    ): Promise<void> {
      addCalls.push({ repoDir, worktreePath, options: worktreeOptions });
      if (options.createWorktree ?? true) {
        await mkdir(worktreePath, { recursive: true });
        await writeFile(join(worktreePath, "README.md"), "hello\n", "utf8");
        await writeFile(join(worktreePath, "run.sh"), "#!/bin/sh\nexit 0\n", "utf8");
        await chmod(join(worktreePath, "run.sh"), 0o755);
      }
    },
    async worktreeList(): Promise<
      Array<{
        path: string;
        head: string;
        detached: boolean;
        bare: boolean;
        locked: boolean;
        prunable: boolean;
      }>
    > {
      return addCalls.map((call) => ({
        path: String(call.worktreePath),
        head: "a".repeat(40),
        detached: Boolean((call.options as Record<string, unknown> | undefined)?.detach),
        bare: false,
        locked: false,
        prunable: false,
      }));
    },
    async worktreeRemove(
      repoDir: string,
      worktreePath: string,
      removeOptions?: Record<string, unknown>,
    ): Promise<void> {
      removeCalls.push({ repoDir, worktreePath, options: removeOptions });
      await rm(worktreePath, { recursive: true, force: true });
    },
    async revParse(_repoDir: string, ref: string): Promise<string> {
      revParseCalls.push(ref);
      return "a".repeat(40);
    },
  } as unknown as GitPortLike;
  return { git, addCalls, removeCalls, revParseCalls };
}

async function setupDirectories(t: Parameters<typeof makeTempDir>[0]): Promise<{
  baseDir: string;
  repoDir: string;
  worktreeRoot: string;
}> {
  const baseDir = await makeTempDir(t);
  const repoDir = join(baseDir, "repo");
  const worktreeRoot = join(baseDir, "worktrees");
  await mkdir(repoDir, { recursive: true });
  await mkdir(worktreeRoot, { recursive: true });
  return { baseDir, repoDir, worktreeRoot };
}

test("WorkspaceWorktrees prepares document/author task branches from the release branch", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, worktreeRoot } = await setupDirectories(t);
  const { git, addCalls, revParseCalls } = makeFakeGit();
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(git);
  const prepared = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "document",
    releaseBranch: "release/v0.1.0",
  });
  assert.equal(prepared.path, join(await realpath(worktreeRoot), "task-003"));
  assert.equal(prepared.branch, "task/task-003-git-workspace");
  assert.equal(prepared.headSha, "a".repeat(40));
  assert.equal(prepared.readOnly, false);
  assert.equal(prepared.detached, false);
  assert.equal(prepared.role, "document");
  assert.deepEqual(addCalls, [
    {
      repoDir,
      worktreePath: prepared.path,
      options: {
        branch: "task/task-003-git-workspace",
        createBranch: true,
        startPoint: "release/v0.1.0",
      },
    },
  ]);
  assert.deepEqual(revParseCalls, ["HEAD"]);

  const author = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "author",
    releaseBranch: "release/v0.1.0",
    name: "task-003-author",
  });
  assert.equal(author.branch, "task/task-003-git-workspace");
  assert.equal(author.path, join(await realpath(worktreeRoot), "task-003-author"));
  assert.equal(author.readOnly, false);
});

test("WorkspaceWorktrees prepares read-only detached reviewer worktrees and cleans them up", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, worktreeRoot } = await setupDirectories(t);
  const { git, addCalls, removeCalls } = makeFakeGit();
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(git);
  const prepared = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "reviewer",
    commit: "b".repeat(40),
  });
  assert.equal(prepared.path, join(await realpath(worktreeRoot), "task-003-review"));
  assert.equal(prepared.branch, undefined);
  assert.equal(prepared.readOnly, true);
  assert.equal(prepared.detached, true);
  assert.equal(prepared.role, "reviewer");
  assert.deepEqual(addCalls, [
    {
      repoDir,
      worktreePath: prepared.path,
      options: { detach: true, startPoint: "b".repeat(40) },
    },
  ]);
  const fileInfo = await stat(join(prepared.path, "README.md"));
  assert.equal(fileInfo.mode & 0o222, 0);
  const scriptInfo = await stat(join(prepared.path, "run.sh"));
  assert.equal(scriptInfo.mode & 0o111, 0o111);
  assert.equal(scriptInfo.mode & 0o222, 0);
  const dirInfo = await stat(prepared.path);
  assert.equal(dirInfo.mode & 0o222, 0);
  await assert.rejects(() => writeFile(join(prepared.path, "README.md"), "changed\n"), {
    code: "EACCES",
  });

  const customName = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "reviewer",
    commit: "b".repeat(40),
    name: "task-003-review-r2",
  });
  assert.equal(customName.path, join(await realpath(worktreeRoot), "task-003-review-r2"));
  await worktrees.cleanup({
    repoRoot: repoDir,
    worktreeRoot,
    worktreePath: prepared.path,
  });
  await worktrees.cleanup({
    repoRoot: repoDir,
    worktreeRoot,
    worktreePath: customName.path,
    force: true,
  });
  assert.deepEqual(removeCalls, [
    {
      repoDir,
      worktreePath: prepared.path,
      options: { force: false },
    },
    {
      repoDir,
      worktreePath: customName.path,
      options: { force: true },
    },
  ]);
});

test("WorkspaceWorktrees validates task identifiers, roles, refs, commits, and names", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, worktreeRoot } = await setupDirectories(t);
  const { git, addCalls } = makeFakeGit();
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(git);
  const base = {
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "document" as const,
    releaseBranch: "release/v0.1.0",
  };
  for (const taskId of ["", "Task-003", "-task", "../task", "task/003", "a".repeat(65)]) {
    await assert.rejects(
      () => worktrees.prepare({ ...base, taskId }),
      (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
      taskId,
    );
  }
  for (const slug of ["", "Slug", "-slug", "../slug", "slug/extra", "a".repeat(65)]) {
    await assert.rejects(
      () => worktrees.prepare({ ...base, slug }),
      (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
      slug,
    );
  }
  for (const name of ["", "Bad Name", "../escape", "-name", "name/extra"]) {
    await assert.rejects(
      () => worktrees.prepare({ ...base, name }),
      (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
      name,
    );
  }
  await assert.rejects(
    () =>
      worktrees.prepare({
        ...base,
        role: "other" as unknown as "document",
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  for (const releaseBranch of [undefined, "", "-bad", "release bad", "release/../bad"]) {
    await assert.rejects(
      () => worktrees.prepare({ ...base, releaseBranch }),
      (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
      String(releaseBranch),
    );
  }
  for (const commit of [undefined, "", "-bad", "bad ref"]) {
    await assert.rejects(
      () =>
        worktrees.prepare({
          ...base,
          role: "reviewer",
          releaseBranch: undefined,
          commit,
        }),
      (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
      String(commit),
    );
  }
  await assert.rejects(
    () => worktrees.prepare({ ...base, repoRoot: "" }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  await assert.rejects(
    () => worktrees.prepare({ ...base, worktreeRoot: "" }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  assert.equal(addCalls.length, 0);
  assert.throws(
    () => new modules.fsWorkspace.WorkspaceWorktrees({} as unknown as GitPortLike),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
});

test("WorkspaceWorktrees rejects symlink escapes, canonical checkout overlap, and existing targets", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, worktreeRoot } = await setupDirectories(t);
  const { git, addCalls } = makeFakeGit();
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(git);
  const base = {
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "document" as const,
    releaseBranch: "release/v0.1.0",
  };

  const insideRepoRoot = join(repoDir, "worktrees");
  await assert.rejects(
    () => worktrees.prepare({ ...base, worktreeRoot: insideRepoRoot }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  await assert.rejects(
    () => worktrees.prepare({ ...base, worktreeRoot: join(repoDir, "..worktrees") }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  await assert.rejects(
    () => worktrees.prepare({ ...base, worktreeRoot: repoDir }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );

  const rootLink = join(baseDir, "root-link");
  await symlink(worktreeRoot, rootLink);
  await assert.rejects(
    () => worktrees.prepare({ ...base, worktreeRoot: rootLink }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );

  const existingTarget = join(worktreeRoot, "task-003");
  await mkdir(existingTarget, { recursive: true });
  await assert.rejects(
    () => worktrees.prepare(base),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID", /exists/i),
  );
  await rm(existingTarget, { recursive: true, force: true });
  await symlink(baseDir, existingTarget);
  await assert.rejects(
    () => worktrees.prepare(base),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  assert.equal(addCalls.length, 0);
});

test("WorkspaceWorktrees cleanup validates containment, symlinks, missing paths, and canonical repo", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, worktreeRoot } = await setupDirectories(t);
  const { git, removeCalls } = makeFakeGit();
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(git);
  const target = join(await realpath(worktreeRoot), "cleanup-target");
  await mkdir(target, { recursive: true });
  const outside = join(baseDir, "outside");
  await mkdir(outside, { recursive: true });

  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: "",
        worktreeRoot,
        worktreePath: target,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot: "",
        worktreePath: target,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: "",
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: outside,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: worktreeRoot,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: join(worktreeRoot, "missing"),
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_NOT_FOUND"),
  );
  const symlinkTarget = join(worktreeRoot, "symlink-target");
  await symlink(outside, symlinkTarget);
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: symlinkTarget,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot: baseDir,
        worktreePath: repoDir,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  const ancestorLayoutRoot = await makeTempDir(t);
  const nestedRepo = join(ancestorLayoutRoot, "sub", "repo");
  await mkdir(nestedRepo, { recursive: true });
  const ancestorCandidate = join(ancestorLayoutRoot, "sub");
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: nestedRepo,
        worktreeRoot: ancestorLayoutRoot,
        worktreePath: ancestorCandidate,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  assert.equal(removeCalls.length, 0);
});

test("WorkspaceWorktrees cleanup rejects unregistered directories without changing permissions", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, worktreeRoot } = await setupDirectories(t);
  const { git, removeCalls } = makeFakeGit();
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(git);
  const target = join(await realpath(worktreeRoot), "not-registered");
  await mkdir(target, { recursive: true });
  const secretFile = join(target, "secret.txt");
  await writeFile(secretFile, "secret\n", "utf8");
  await chmod(secretFile, 0o600);

  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: target,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  assert.equal((await stat(secretFile)).mode & 0o777, 0o600);
  assert.equal(removeCalls.length, 0);
});
