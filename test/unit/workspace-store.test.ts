import assert from "node:assert/strict";
import { mkdir, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";

import {
  assertWorkspaceError,
  loadWorkspaceModules,
  makeTempDir,
  type GitPortLike,
} from "../helpers/workspace.ts";

test("FsWorkspaceStore writes atomically, reads, deletes, and lists evidence files", async (t) => {
  const modules = await loadWorkspaceModules();
  const baseDir = await makeTempDir(t);
  const root = join(baseDir, "worktree");
  const store = new modules.fsWorkspace.FsWorkspaceStore({ root });
  assert.equal(store.root, root);

  const written = await store.writeFile(".loom/tasks/task-003/task.md", "# Task\n");
  const realRoot = await realpath(root);
  assert.equal(written, join(realRoot, ".loom/tasks/task-003/task.md"));
  assert.equal(await store.readFile(".loom/tasks/task-003/task.md"), "# Task\n");
  assert.equal(await store.exists(".loom/tasks/task-003/task.md"), true);
  assert.equal(await store.exists(".loom/tasks/task-003/missing.md"), false);
  assert.equal(await store.resolvePath(".loom/tasks/task-003/task.md"), written);
  assert.deepEqual(await readdir(dirname(written)), ["task.md"]);

  await store.writeFile(".loom/tasks/task-003/task.md", new TextEncoder().encode("Updated\n"));
  assert.equal(await store.readFile(".loom/tasks/task-003/task.md"), "Updated\n");

  const directory = await store.ensureDir(".loom/evidence/nested");
  assert.equal(directory, join(realRoot, ".loom/evidence/nested"));
  assert.deepEqual(await store.listEvidence(), []);
  await store.writeFile(".loom/evidence/tdd/task-003-bootstrap.md", "tdd\n");
  await store.writeFile(".loom/evidence/reviews/pr-6-r1.md", "review\n");
  await store.writeFile(".loom/evidence/zeta.json", "{}\n");
  await store.writeFile(".loom/config.json", "{}\n");
  assert.deepEqual(await store.listEvidence(), [
    ".loom/evidence/reviews/pr-6-r1.md",
    ".loom/evidence/tdd/task-003-bootstrap.md",
    ".loom/evidence/zeta.json",
  ]);

  await store.deleteFile(".loom/evidence/zeta.json");
  assert.equal(await store.exists(".loom/evidence/zeta.json"), false);
  await store.deleteFile(".loom/tasks/task-003/task.md");
  assert.equal(await store.exists(".loom/tasks/task-003/task.md"), false);
  await assert.rejects(
    () => store.readFile(".loom/evidence/missing.json"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_NOT_FOUND"),
  );
  await assert.rejects(
    () => store.deleteFile(".loom/evidence/missing.json"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_NOT_FOUND"),
  );
  await assert.rejects(
    () => store.writeFile(".loom/config.json/child.md", "bad\n"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  const directoryTarget = join(realRoot, ".loom/directory-target");
  await mkdir(directoryTarget, { recursive: true });
  await assert.rejects(
    () => store.writeFile(".loom/directory-target", "cannot replace directory\n"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_IO"),
  );
  const directoryEntries = await readdir(dirname(directoryTarget));
  assert.equal(directoryEntries.includes("directory-target"), true);
  assert.deepEqual(
    directoryEntries.filter((entry) => entry.includes(".tmp-")),
    [],
  );
});

test("FsWorkspaceStore rejects traversal, absolute paths, disallowed prefixes, and invalid options", async (t) => {
  const modules = await loadWorkspaceModules();
  const baseDir = await makeTempDir(t);
  const root = join(baseDir, "worktree");
  const store = new modules.fsWorkspace.FsWorkspaceStore({
    root,
    allowedPrefixes: [".loom/", "src/"],
  });
  await store.writeFile("src/allowed.ts", "export {};\n");
  assert.equal(await store.exists("src/allowed.ts"), true);
  assert.deepEqual(await store.listEvidence(), []);
  assert.equal((await store.listEvidence()).length, 0);
  await store.writeFile(".loom/config.json", "{}\n");
  assert.equal(await store.readFile(".loom/config.json"), "{}\n");

  for (const badPath of [
    "",
    ".",
    "..",
    "../escape.txt",
    ".loom/../escape.txt",
    "/tmp/escape.txt",
    ".loom\\escape.txt",
    ".loom//double.txt",
    ".loom/trailing/",
    ".loom",
    "README.md",
    "other/file.txt",
    ":.loom/config.json",
  ]) {
    await assert.rejects(
      () => store.readFile(badPath),
      (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
      badPath,
    );
  }
  await assert.rejects(
    () => store.resolvePath(".loom/./config.json"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );

  assert.throws(
    () => new modules.fsWorkspace.FsWorkspaceStore({ root: "" }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  assert.throws(
    () =>
      new modules.fsWorkspace.FsWorkspaceStore({
        root: 123 as unknown as string,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  assert.throws(
    () =>
      new modules.fsWorkspace.FsWorkspaceStore({
        root,
        allowedPrefixes: [],
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  for (const prefix of ["", "/abs/", "../escape/", ".loom/../bad/"]) {
    assert.throws(
      () =>
        new modules.fsWorkspace.FsWorkspaceStore({
          root,
          allowedPrefixes: [prefix],
        }),
      (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
      prefix,
    );
  }
});

test("FsWorkspaceStore rejects symlink escapes for files, parents, listing, and staging", async (t) => {
  const modules = await loadWorkspaceModules();
  const baseDir = await makeTempDir(t);
  const root = join(baseDir, "worktree");
  const outside = join(baseDir, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.txt"), "secret\n");
  const store = new modules.fsWorkspace.FsWorkspaceStore({ root });
  await store.writeFile(".loom/config.json", "{}\n");

  await symlink(join(outside, "secret.txt"), join(root, ".loom/link-file.md"));
  await symlink(outside, join(root, ".loom/link-dir"));
  await assert.rejects(
    () => store.readFile(".loom/link-file.md"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  await assert.rejects(
    () => store.writeFile(".loom/link-file.md", "overwrite\n"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  await assert.rejects(
    () => store.deleteFile(".loom/link-file.md"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  await assert.rejects(
    () => store.exists(".loom/link-file.md"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  await assert.rejects(
    () => store.writeFile(".loom/link-dir/escaped.txt", "escape\n"),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );

  const evidenceDir = await store.ensureDir(".loom/evidence");
  await store.writeFile(".loom/evidence/ok.md", "ok\n");
  await symlink(join(outside, "secret.txt"), join(evidenceDir, "bad.md"));
  await assert.rejects(
    () => store.listEvidence(),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );

  let addCalls = 0;
  const fakeGit = {
    async add(): Promise<void> {
      addCalls += 1;
    },
  } as unknown as GitPortLike;
  await assert.rejects(
    () => store.stage(fakeGit, [".loom/link-file.md"]),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  assert.equal(addCalls, 0);
});

test("FsWorkspaceStore stages validated paths through GitPort", async (t) => {
  const modules = await loadWorkspaceModules();
  const baseDir = await makeTempDir(t);
  const root = join(baseDir, "worktree");
  const store = new modules.fsWorkspace.FsWorkspaceStore({
    root,
    allowedPrefixes: [".loom/", "src/"],
  });
  await store.writeFile(".loom/config.json", "{}\n");
  await store.writeFile("src/index.ts", "export {};\n");
  const calls: Array<{ repoDir: string; paths: string[] }> = [];
  const fakeGit = {
    async add(repoDir: string, paths: string[]): Promise<void> {
      calls.push({ repoDir, paths });
    },
  } as unknown as GitPortLike;
  await store.stage(fakeGit, [".loom/config.json", "src/index.ts"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].repoDir, await realpath(root));
  assert.deepEqual(calls[0].paths, [".loom/config.json", "src/index.ts"]);
  await assert.rejects(
    () => store.stage(fakeGit, []),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  await assert.rejects(
    () => store.stage(fakeGit, ["README.md"]),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  assert.equal(calls.length, 1);
});
