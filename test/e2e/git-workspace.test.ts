import assert from "node:assert/strict";
import { chmod, mkdir, readFile, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import {
  assertGitError,
  assertWorkspaceError,
  createInitialCommit,
  loadWorkspaceModules,
  setUpRepo,
  writeRepoFile,
} from "../helpers/workspace.ts";

test("workspace store staging helper commits atomically inside a real task worktree without touching canonical checkout", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  const releaseSha = await createInitialCommit(adapter, repoDir, {
    "README.md": "canonical\n",
    ".loom/config.json": "{}\n",
  });
  await adapter.branch(repoDir, "release/v0.1.0", { startPoint: "main" });
  await adapter.checkout(repoDir, "release/v0.1.0");
  const worktreeRoot = join(baseDir, "worktrees");
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(adapter);
  const prepared = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "author",
    releaseBranch: "release/v0.1.0",
  });
  assert.equal(prepared.branch, "task/task-003-git-workspace");
  assert.equal(prepared.headSha, releaseSha);
  assert.equal(prepared.readOnly, false);
  assert.equal(prepared.detached, false);

  const canonicalHead = await adapter.revParse(repoDir, "HEAD");
  const canonicalStatus = await adapter.status(repoDir);
  const store = new modules.fsWorkspace.FsWorkspaceStore({ root: prepared.path });
  const notesPath = await store.writeFile(
    ".loom/tasks/task-003/implementation-notes.md",
    "# Notes\n",
  );
  assert.equal(await stat(notesPath).then((info) => info.isFile()), true);
  await store.stage(adapter, [".loom/tasks/task-003/implementation-notes.md"]);
  const taskCommit = await adapter.commit(prepared.path, "docs: add task-003 notes");
  assert.match(taskCommit, /^[0-9a-f]{40}$/);
  assert.equal(await adapter.status(prepared.path), "");
  assert.equal(await store.readFile(".loom/tasks/task-003/implementation-notes.md"), "# Notes\n");

  assert.equal(await adapter.revParse(repoDir, "HEAD"), canonicalHead);
  assert.equal(await adapter.status(repoDir), canonicalStatus);
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical\n");
  await assert.rejects(() => stat(join(repoDir, ".loom/tasks/task-003/implementation-notes.md")), {
    code: "ENOENT",
  });
  assert.equal(await adapter.revParse(prepared.path, "HEAD"), taskCommit);
  assert.equal(await adapter.revParse(repoDir, "task/task-003-git-workspace"), taskCommit);
  assert.equal(
    (await adapter.worktreeList(repoDir)).some((entry) => entry.path === prepared.path),
    true,
  );
});

test("real worktrees, remote push/fetch, base-advance merge, and cleanup preserve ancestry and canonical checkout", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, remoteDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter);
  assert.ok(remoteDir);
  const initialSha = await createInitialCommit(adapter, repoDir, {
    "README.md": "canonical baseline\n",
    "src/app.txt": "app\n",
    ".loom/config.json": "{}\n",
    ".loom/evidence/tdd/task-002-bootstrap.md": "baseline evidence\n",
  });
  await adapter.branch(repoDir, "release/v0.1.0", { startPoint: "main" });
  await adapter.checkout(repoDir, "release/v0.1.0");
  await adapter.push(repoDir, "release/v0.1.0");
  assert.equal((await adapter.lsRemote(repoDir, "refs/heads/release/v0.1.0"))[0]?.sha, initialSha);

  const worktreeRoot = join(baseDir, "worktrees");
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(adapter);
  const prepared = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "document",
    releaseBranch: "release/v0.1.0",
  });
  assert.equal(prepared.branch, "task/task-003-git-workspace");
  assert.equal(prepared.headSha, initialSha);
  const entry = (await adapter.worktreeList(repoDir)).find(
    (candidate) => candidate.path === prepared.path,
  );
  assert.ok(entry);
  assert.equal(entry.branch, "task/task-003-git-workspace");
  assert.equal(entry.head, initialSha);
  assert.equal(entry.detached, false);

  await writeRepoFile(prepared.path, "src/task.txt", "task work\n");
  await adapter.add(prepared.path, ["src/task.txt"]);
  const testCommit = await adapter.commit(prepared.path, "test: add task change");
  const pushedTask = await adapter.push(prepared.path, "task/task-003-git-workspace");
  assert.equal(pushedTask.sha, testCommit);
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/task/task-003-git-workspace"))[0]?.sha,
    testCommit,
  );

  assert.equal(await adapter.revParse(repoDir, "HEAD"), initialSha);
  assert.equal(await adapter.status(repoDir), "");
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical baseline\n");
  await assert.rejects(() => stat(join(repoDir, "src/task.txt")), { code: "ENOENT" });

  await writeRepoFile(repoDir, "base-advance.txt", "advanced\n");
  await adapter.add(repoDir, ["base-advance.txt"]);
  const baseAdvanceSha = await adapter.commit(repoDir, "chore: advance release base");
  await adapter.push(repoDir, "release/v0.1.0");
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/release/v0.1.0"))[0]?.sha,
    baseAdvanceSha,
  );

  await adapter.fetch(prepared.path, {
    refspecs: ["refs/heads/release/v0.1.0:refs/remotes/origin/release/v0.1.0"],
  });
  const mergeCommit = await adapter.merge(prepared.path, "release/v0.1.0", {
    message: "merge release base into task branch",
  });
  assert.notEqual(mergeCommit, testCommit);
  assert.equal(await adapter.isAncestor(prepared.path, testCommit, mergeCommit), true);
  assert.equal(await adapter.isAncestor(prepared.path, baseAdvanceSha, mergeCommit), true);
  assert.equal(await adapter.mergeBase(prepared.path, "HEAD", "release/v0.1.0"), baseAdvanceSha);
  assert.equal(await readFile(join(prepared.path, "base-advance.txt"), "utf8"), "advanced\n");
  assert.equal(await readFile(join(prepared.path, "src/task.txt"), "utf8"), "task work\n");
  const pushedMerged = await adapter.push(prepared.path, "task/task-003-git-workspace");
  assert.equal(pushedMerged.sha, mergeCommit);
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/task/task-003-git-workspace"))[0]?.sha,
    mergeCommit,
  );

  assert.equal(await adapter.revParse(repoDir, "HEAD"), baseAdvanceSha);
  assert.equal(await adapter.status(repoDir), "");
  assert.equal(await adapter.revParse(repoDir, "task/task-003-git-workspace"), mergeCommit);
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical baseline\n");
  await assert.rejects(() => stat(join(repoDir, "src/task.txt")), { code: "ENOENT" });

  const baseBeforeCleanup = await adapter.revParse(repoDir, "HEAD");
  await worktrees.cleanup({
    repoRoot: repoDir,
    worktreeRoot,
    worktreePath: prepared.path,
  });
  await assert.rejects(() => stat(prepared.path), { code: "ENOENT" });
  assert.equal(
    (await adapter.worktreeList(repoDir)).some((candidate) => candidate.path === prepared.path),
    false,
  );
  assert.equal(await adapter.revParse(repoDir, "HEAD"), baseBeforeCleanup);
  assert.equal(await adapter.status(repoDir), "");
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical baseline\n");
  assert.equal(await adapter.revParse(repoDir, "task/task-003-git-workspace"), mergeCommit);
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/task/task-003-git-workspace"))[0]?.sha,
    mergeCommit,
  );

  assert.equal(await adapter.remoteBranchDelete(repoDir, "task/task-003-git-workspace"), true);
  assert.equal(
    await adapter.branchDelete(repoDir, "task/task-003-git-workspace", { force: true }),
    true,
  );
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/task/task-003-git-workspace", { headsOnly: true }),
    [],
  );
  await assert.rejects(
    () => adapter.revParse(repoDir, "refs/heads/task/task-003-git-workspace"),
    (error: unknown) => assertGitError(error),
  );
  assert.equal(await adapter.revParse(repoDir, "HEAD"), baseBeforeCleanup);
  assert.equal(await adapter.status(repoDir), "");
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical baseline\n");
});

test("reviewer worktrees are detached and read-only, and cleanup refuses unsafe or dirty targets", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  await createInitialCommit(adapter, repoDir, {
    "README.md": "canonical baseline\n",
    ".loom/evidence/reviews/pr-6-r1.md": "review\n",
  });
  await writeRepoFile(repoDir, "run.sh", "#!/bin/sh\nexit 0\n");
  await chmod(join(repoDir, "run.sh"), 0o755);
  await adapter.add(repoDir, ["run.sh"]);
  const initialSha = await adapter.commit(repoDir, "chore: add executable script");
  await adapter.branch(repoDir, "release/v0.1.0", { startPoint: "main" });
  await adapter.checkout(repoDir, "release/v0.1.0");
  const worktreeRoot = join(baseDir, "worktrees");
  const realWorktreeRoot = await (async () => {
    await mkdir(worktreeRoot, { recursive: true });
    return realpath(worktreeRoot);
  })();
  const worktrees = new modules.fsWorkspace.WorkspaceWorktrees(adapter);
  const canonicalHead = await adapter.revParse(repoDir, "HEAD");
  const canonicalStatus = await adapter.status(repoDir);

  const reviewer = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-003",
    slug: "git-workspace",
    role: "reviewer",
    commit: initialSha,
  });
  assert.equal(reviewer.path, join(realWorktreeRoot, "task-003-review"));
  assert.equal(reviewer.branch, undefined);
  assert.equal(reviewer.headSha, initialSha);
  assert.equal(reviewer.readOnly, true);
  assert.equal(reviewer.detached, true);
  assert.equal(reviewer.role, "reviewer");
  const reviewerEntry = (await adapter.worktreeList(repoDir)).find(
    (candidate) => candidate.path === reviewer.path,
  );
  assert.ok(reviewerEntry);
  assert.equal(reviewerEntry.detached, true);
  assert.equal(reviewerEntry.branch, undefined);
  assert.equal(reviewerEntry.head, initialSha);
  assert.equal(await adapter.revParse(repoDir, "HEAD"), canonicalHead);
  assert.equal(await adapter.status(repoDir), canonicalStatus);
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical baseline\n");
  assert.equal((await stat(join(reviewer.path, "README.md"))).mode & 0o222, 0);
  const reviewerScript = await stat(join(reviewer.path, "run.sh"));
  assert.equal(reviewerScript.mode & 0o111, 0o111);
  assert.equal(reviewerScript.mode & 0o222, 0);
  assert.equal(await adapter.status(reviewer.path), "");
  await assert.rejects(() => writeFile(join(reviewer.path, "README.md"), "changed\n"), {
    code: "EACCES",
  });
  await assert.rejects(() => writeFile(join(reviewer.path, "new-file.txt"), "new\n"), {
    code: "EACCES",
  });

  const outsideDir = join(baseDir, "outside");
  await mkdir(outsideDir, { recursive: true });
  const escapeLink = join(realWorktreeRoot, "escape-link");
  await symlink(outsideDir, escapeLink);
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: repoDir,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: outsideDir,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_ESCAPE"),
  );
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: escapeLink,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_SYMLINK"),
  );
  assert.equal(await stat(reviewer.path).then((info) => info.isDirectory()), true);

  await worktrees.cleanup({
    repoRoot: repoDir,
    worktreeRoot,
    worktreePath: reviewer.path,
  });
  await assert.rejects(() => stat(reviewer.path), { code: "ENOENT" });
  assert.equal(
    (await adapter.worktreeList(repoDir)).some((candidate) => candidate.path === reviewer.path),
    false,
  );
  assert.equal(await adapter.revParse(repoDir, "HEAD"), canonicalHead);
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical baseline\n");

  const unregistered = join(realWorktreeRoot, "not-registered");
  await mkdir(unregistered, { recursive: true });
  const secretFile = join(unregistered, "secret.txt");
  await writeFile(secretFile, "secret\n", "utf8");
  await chmod(secretFile, 0o600);
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: unregistered,
      }),
    (error: unknown) => assertWorkspaceError(error, "WORKSPACE_INVALID"),
  );
  assert.equal((await stat(secretFile)).mode & 0o777, 0o600);

  const cleanAuthor = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-005",
    slug: "exec-clean",
    role: "author",
    releaseBranch: "release/v0.1.0",
  });
  assert.equal((await stat(join(cleanAuthor.path, "run.sh"))).mode & 0o111, 0o111);
  assert.equal(await adapter.status(cleanAuthor.path), "");
  await worktrees.cleanup({
    repoRoot: repoDir,
    worktreeRoot,
    worktreePath: cleanAuthor.path,
  });
  await assert.rejects(() => stat(cleanAuthor.path), { code: "ENOENT" });
  assert.equal(await adapter.status(repoDir), "");

  const dirty = await worktrees.prepare({
    repoRoot: repoDir,
    worktreeRoot,
    taskId: "task-004",
    slug: "dirty-worktree",
    role: "author",
    releaseBranch: "release/v0.1.0",
  });
  await writeRepoFile(dirty.path, "README.md", "dirty change\n");
  await writeRepoFile(dirty.path, "untracked.txt", "untracked\n");
  await assert.rejects(
    () =>
      worktrees.cleanup({
        repoRoot: repoDir,
        worktreeRoot,
        worktreePath: dirty.path,
      }),
    (error: unknown) => assertGitError(error),
  );
  assert.equal(await stat(dirty.path).then((info) => info.isDirectory()), true);
  await worktrees.cleanup({
    repoRoot: repoDir,
    worktreeRoot,
    worktreePath: dirty.path,
    force: true,
  });
  await assert.rejects(() => stat(dirty.path), { code: "ENOENT" });
  assert.equal(await adapter.status(repoDir), "");
  assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "canonical baseline\n");
});

test("subject and candidate tree hashes stay stable for evidence-only and release-notes-only commits", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  const initialSha = await createInitialCommit(adapter, repoDir, {
    "src/app.txt": "app 1\n",
    ".loom/config.json": "{}\n",
    ".loom/evidence/tdd/task-003-bootstrap.md": "evidence 1\n",
    ".loom/releases/v0.1.0/release-notes.md": "notes 1\n",
    ".loom/releases/v0.2.0/release-notes.md": "future notes\n",
  });
  const subjectInitial = await modules.binding.computeSubjectTreeSha(adapter, repoDir, initialSha);
  const candidateInitial = await modules.binding.computeCandidateTreeSha(
    adapter,
    repoDir,
    initialSha,
    "v0.1.0",
  );
  const fullTree = (
    await adapter.run(["rev-parse", `${initialSha}^{tree}`], { cwd: repoDir })
  ).stdout.trim();
  assert.notEqual(subjectInitial, fullTree);
  assert.notEqual(candidateInitial, subjectInitial);

  await writeRepoFile(repoDir, ".loom/evidence/tdd/task-003-bootstrap.md", "evidence 2\n");
  await adapter.add(repoDir, [".loom/evidence/tdd/task-003-bootstrap.md"]);
  const evidenceSha = await adapter.commit(repoDir, "docs: evidence only");
  assert.equal(
    await modules.binding.computeSubjectTreeSha(adapter, repoDir, evidenceSha),
    subjectInitial,
  );
  assert.equal(
    await modules.binding.computeCandidateTreeSha(adapter, repoDir, evidenceSha, "v0.1.0"),
    candidateInitial,
  );

  await writeRepoFile(repoDir, ".loom/releases/v0.1.0/release-notes.md", "notes 2\n");
  await adapter.add(repoDir, [".loom/releases/v0.1.0/release-notes.md"]);
  const notesSha = await adapter.commit(repoDir, "docs: release notes only");
  const subjectAfterNotes = await modules.binding.computeSubjectTreeSha(adapter, repoDir, notesSha);
  assert.notEqual(subjectAfterNotes, subjectInitial);
  assert.equal(
    await modules.binding.computeCandidateTreeSha(adapter, repoDir, notesSha, "v0.1.0"),
    candidateInitial,
  );
  assert.notEqual(
    await modules.binding.computeCandidateTreeSha(adapter, repoDir, notesSha, "v0.2.0"),
    await modules.binding.computeCandidateTreeSha(adapter, repoDir, evidenceSha, "v0.2.0"),
  );

  await writeRepoFile(repoDir, "src/app.txt", "app 2\n");
  await adapter.add(repoDir, ["src/app.txt"]);
  const codeSha = await adapter.commit(repoDir, "feat: code change");
  assert.notEqual(
    await modules.binding.computeSubjectTreeSha(adapter, repoDir, codeSha),
    subjectAfterNotes,
  );
  assert.notEqual(
    await modules.binding.computeCandidateTreeSha(adapter, repoDir, codeSha, "v0.1.0"),
    candidateInitial,
  );
});
