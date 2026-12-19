import assert from "node:assert/strict";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import {
  assertGitError,
  createInitialCommit,
  execGit,
  initRepo,
  loadWorkspaceModules,
  setUpRepo,
  writeRepoFile,
} from "../helpers/workspace.ts";

async function makeShim(
  baseDir: string,
  name: string,
  scriptBody: string,
): Promise<{ shimPath: string; logPath: string; counterPath: string }> {
  const shimDir = join(baseDir, "shims");
  await mkdir(shimDir, { recursive: true });
  const shimPath = join(shimDir, name);
  const logPath = join(shimDir, `${name}.log`);
  const counterPath = join(shimDir, `${name}.counter`);
  const script = `#!/bin/sh
LOG=${JSON.stringify(logPath)}
COUNTER=${JSON.stringify(counterPath)}
printf '%s\\n' "$*" >> "$LOG"
${scriptBody}
`;
  await writeFile(shimPath, script, "utf8");
  await chmod(shimPath, 0o755);
  return { shimPath, logPath, counterPath };
}

test("GitCliAdapter runs argv-only execFile git commands and reports actionable GitError failures", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter, {
    withRemote: false,
  });

  const version = await adapter.run(["--version"]);
  assert.equal(version.exitCode, 0);
  assert.match(version.stdout, /^git version /);
  const inside = await adapter.run(["rev-parse", "--is-inside-work-tree"], { cwd: repoDir });
  assert.equal(inside.stdout.trim(), "true");

  const hashed = await adapter.run(["hash-object", "--stdin"], {
    cwd: repoDir,
    input: "hello\n",
  });
  assert.equal(hashed.stdout.trim(), "ce013625030ba8dba906f756967f9e9ca394464a");

  const marker = join(repoDir, "shell-injection-marker");
  const message = `fix $(touch ${marker}) \`touch ${marker}\`; touch ${marker}`;
  await writeRepoFile(repoDir, "file.txt", "content\n");
  await adapter.add(repoDir, ["file.txt"]);
  const commitSha = await adapter.commit(repoDir, message);
  assert.match(commitSha, /^[0-9a-f]{40}$/);
  await assert.rejects(() => stat(marker), { code: "ENOENT" });
  assert.equal((await adapter.log(repoDir, { maxCount: 1, format: "%s" }))[0], message);

  const tempA = join(repoDir, "a.txt");
  const tempB = join(repoDir, "b.txt");
  await writeFile(tempA, "a\n");
  await writeFile(tempB, "b\n");
  const allowedFailure = await adapter.run(["diff", "--no-index", "--quiet", "a.txt", "b.txt"], {
    cwd: repoDir,
    allowExitCodes: [1],
  });
  assert.equal(allowedFailure.exitCode, 1);

  await assert.rejects(
    () => adapter.run(["rev-parse", "--verify", "missing-ref"], { cwd: repoDir }),
    (error: unknown) => assertGitError(error),
  );
  await assert.rejects(
    () => adapter.run(["status"], { cwd: join(repoDir, "missing-directory") }),
    (error: unknown) => assertGitError(error),
  );
  const missingBinary = new modules.gitCli.GitCliAdapter({
    gitBinary: join(repoDir, "missing-git-binary"),
  });
  await assert.rejects(
    () => missingBinary.run(["--version"]),
    (error: unknown) => assertGitError(error, /failed|spawn|ENOENT/i),
  );
});

test("GitCliAdapter init, add, commit, status, diff, log, branch, checkout, merge, and ancestry work on real Git", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  const initialSha = await createInitialCommit(adapter, repoDir, {
    "README.md": "baseline\n",
    "src/a.txt": "a\n",
  });
  assert.match(initialSha, /^[0-9a-f]{40}$/);
  assert.equal(await adapter.revParse(repoDir, "HEAD"), initialSha);
  assert.equal(await adapter.status(repoDir), "");
  assert.match(await adapter.status(repoDir, { porcelain: false }), /nothing to commit/i);

  await writeRepoFile(repoDir, "src/b.txt", "b\n");
  assert.match(await adapter.status(repoDir), /\?\? src\/b\.txt/);
  await adapter.add(repoDir, ["src/b.txt"]);
  assert.match(await adapter.status(repoDir), /A {2}src\/b\.txt/);
  const secondSha = await adapter.commit(repoDir, "second commit");
  assert.notEqual(secondSha, initialSha);
  assert.equal(await adapter.status(repoDir), "");

  assert.deepEqual(await adapter.log(repoDir, { format: "%s", maxCount: 1 }), ["second commit"]);
  assert.deepEqual(await adapter.log(repoDir, { format: "%H", range: `${initialSha}..HEAD` }), [
    secondSha,
  ]);
  assert.deepEqual(await adapter.log(repoDir, { format: "%s", paths: ["src/a.txt"] }), [
    "initial commit",
  ]);
  assert.equal(
    (await adapter.diff(repoDir, { from: initialSha, to: secondSha, nameOnly: true })).trim(),
    "src/b.txt",
  );
  await writeRepoFile(repoDir, "src/b.txt", "b changed\n");
  await adapter.add(repoDir, ["src/b.txt"]);
  assert.match(await adapter.diff(repoDir, { cached: true, paths: ["src/b.txt"] }), /b changed/);
  await adapter.commit(repoDir, "third commit");

  await adapter.branch(repoDir, "feature", { startPoint: initialSha });
  await adapter.branch(repoDir, "feature-checkout", {
    startPoint: initialSha,
    checkout: true,
  });
  assert.equal(await adapter.revParse(repoDir, "HEAD"), initialSha);
  assert.equal(await adapter.revParse(repoDir, "refs/heads/feature-checkout"), initialSha);
  await adapter.checkout(repoDir, "feature");
  assert.equal(await adapter.revParse(repoDir, "HEAD"), initialSha);
  await writeRepoFile(repoDir, "feature.txt", "feature\n");
  await adapter.add(repoDir, ["feature.txt"]);
  const featureCommit = await adapter.commit(repoDir, "feature commit");
  await adapter.checkout(repoDir, "main");
  await writeRepoFile(repoDir, "main.txt", "main\n");
  await adapter.add(repoDir, ["main.txt"]);
  const mainCommit = await adapter.commit(repoDir, "main commit");
  await adapter.checkout(repoDir, "feature");
  const mergeCommit = await adapter.merge(repoDir, "main", {
    noFf: true,
    message: "merge main into feature",
  });
  assert.notEqual(mergeCommit, featureCommit);
  assert.equal(await adapter.isAncestor(repoDir, featureCommit, mergeCommit), true);
  assert.equal(await adapter.isAncestor(repoDir, mainCommit, mergeCommit), true);
  assert.equal(await adapter.isAncestor(repoDir, mergeCommit, mainCommit), false);
  assert.equal(await adapter.mergeBase(repoDir, "feature", "main"), mainCommit);
  await adapter.checkout(repoDir, mainCommit, { detach: true });
  assert.equal(await adapter.revParse(repoDir, "HEAD"), mainCommit);
  await adapter.checkout(repoDir, "main");

  const annotatedSha = await adapter.tagCreate(repoDir, "v1.0.0", {
    message: "Release v1.0.0",
    target: "main",
  });
  assert.equal(annotatedSha, mainCommit);
  const annotated = await adapter.tagRead(repoDir, "v1.0.0");
  assert.equal(annotated.name, "v1.0.0");
  assert.equal(annotated.annotated, true);
  assert.equal(annotated.commitSha, mainCommit);
  assert.match(annotated.message ?? "", /Release v1\.0\.0/);
  const lightweightSha = await adapter.tagCreate(repoDir, "v0.9.0", { target: "main" });
  assert.equal(lightweightSha, mainCommit);
  const lightweight = await adapter.tagRead(repoDir, "v0.9.0");
  assert.equal(lightweight.annotated, false);
  assert.equal(lightweight.commitSha, mainCommit);
  assert.equal(lightweight.message, undefined);
  assert.deepEqual((await adapter.tagList(repoDir)).sort(), ["v0.9.0", "v1.0.0"]);

  await assert.rejects(
    () => adapter.commit(repoDir, ""),
    (error: unknown) => assertGitError(error, /message/i),
  );
  await assert.rejects(
    () => adapter.add(repoDir, []),
    (error: unknown) => assertGitError(error, /path/i),
  );
  await assert.rejects(
    () => adapter.branch(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /branch|option/i),
  );
  await assert.rejects(
    () => adapter.checkout(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /checkout|ref|option/i),
  );
  await assert.rejects(
    () => adapter.revParse(repoDir, "missing-ref"),
    (error: unknown) => assertGitError(error),
  );
  await assert.rejects(
    () => adapter.revParse(repoDir, "--help"),
    (error: unknown) => assertGitError(error, /ref|option/i),
  );
  await assert.rejects(
    () => adapter.log(repoDir, { range: "-bad" }),
    (error: unknown) => assertGitError(error, /range|option/i),
  );
  await assert.rejects(
    () => adapter.diff(repoDir, { from: "-bad" }),
    (error: unknown) => assertGitError(error, /diff|ref|option/i),
  );
  await assert.rejects(
    () => adapter.merge(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /merge|ref|option/i),
  );
  await assert.rejects(
    () => adapter.merge(repoDir, "missing-branch"),
    (error: unknown) => assertGitError(error),
  );
  await assert.rejects(
    () => adapter.tagCreate(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /tag|name|option/i),
  );
  await assert.rejects(
    () => adapter.tagCreate(repoDir, "bad tag"),
    (error: unknown) => assertGitError(error, /tag|name/i),
  );
  await assert.rejects(
    () => adapter.tagRead(repoDir, "missing-tag"),
    (error: unknown) => assertGitError(error, /tag|not found/i),
  );
});

test("subjectTreeSha excludes evidence and candidateTreeSha excludes version release notes", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  const initialSha = await createInitialCommit(adapter, repoDir, {
    "src/a.txt": "a\n",
    ".loom/evidence/tdd/task-003-bootstrap.md": "evidence 1\n",
    ".loom/releases/v0.1.0/release-notes.md": "notes 1\n",
    ".loom/releases/v0.2.0/release-notes.md": "future notes\n",
    ".loom/config.json": "{}\n",
  });
  const subjectInitial = await adapter.subjectTreeSha(repoDir, initialSha);
  const candidateInitial = await adapter.candidateTreeSha(repoDir, initialSha, "v0.1.0");
  const fullTree = (
    await adapter.run(["rev-parse", `${initialSha}^{tree}`], { cwd: repoDir })
  ).stdout.trim();
  assert.notEqual(subjectInitial, fullTree);
  assert.notEqual(candidateInitial, subjectInitial);

  await writeRepoFile(repoDir, ".loom/evidence/tdd/task-003-bootstrap.md", "evidence 2\n");
  await adapter.add(repoDir, [".loom/evidence/tdd/task-003-bootstrap.md"]);
  const evidenceSha = await adapter.commit(repoDir, "evidence only");
  assert.equal(await adapter.subjectTreeSha(repoDir, evidenceSha), subjectInitial);
  assert.equal(await adapter.candidateTreeSha(repoDir, evidenceSha, "v0.1.0"), candidateInitial);

  await writeRepoFile(repoDir, ".loom/releases/v0.1.0/release-notes.md", "notes 2\n");
  await adapter.add(repoDir, [".loom/releases/v0.1.0/release-notes.md"]);
  const notesSha = await adapter.commit(repoDir, "release notes only");
  assert.notEqual(await adapter.subjectTreeSha(repoDir, notesSha), subjectInitial);
  assert.equal(await adapter.candidateTreeSha(repoDir, notesSha, "v0.1.0"), candidateInitial);
  assert.notEqual(
    await adapter.candidateTreeSha(repoDir, notesSha, "v0.2.0"),
    await adapter.candidateTreeSha(repoDir, evidenceSha, "v0.2.0"),
  );

  await writeRepoFile(repoDir, "src/a.txt", "a changed\n");
  await adapter.add(repoDir, ["src/a.txt"]);
  const codeSha = await adapter.commit(repoDir, "code change");
  assert.notEqual(await adapter.subjectTreeSha(repoDir, codeSha), subjectInitial);
  assert.notEqual(await adapter.candidateTreeSha(repoDir, codeSha, "v0.1.0"), candidateInitial);

  await assert.rejects(
    () => adapter.candidateTreeSha(repoDir, codeSha, "../v0.1.0"),
    (error: unknown) => assertGitError(error, /version/i),
  );
  await assert.rejects(
    () => adapter.subjectTreeSha(repoDir, "--bad"),
    (error: unknown) => assertGitError(error, /commit|option/i),
  );
  await assert.rejects(
    () => adapter.subjectTreeSha(repoDir, "missing-commit"),
    (error: unknown) => assertGitError(error),
  );
});

test("push, fetch, and lsRemote work with a real bare remote, retry/reconcile pushes, and reject force", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, remoteDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter);
  assert.ok(remoteDir);
  const initialSha = await createInitialCommit(adapter, repoDir);
  const pushed = await adapter.push(repoDir, "main");
  assert.deepEqual(pushed, {
    ref: "main",
    remote: "origin",
    sha: initialSha,
    attempts: 1,
    reconciled: false,
  });
  const remoteMain = await adapter.lsRemote(repoDir, "refs/heads/main", { headsOnly: true });
  assert.deepEqual(remoteMain, [{ sha: initialSha, ref: "refs/heads/main" }]);
  const idempotent = await adapter.push(repoDir, "main");
  assert.equal(idempotent.sha, initialSha);
  assert.equal(idempotent.attempts, 1);

  const tagSha = await adapter.tagCreate(repoDir, "v0.1.0", {
    message: "Release notes",
    target: "main",
  });
  assert.equal(tagSha, initialSha);
  const pushedTag = await adapter.push(repoDir, "refs/tags/v0.1.0");
  assert.equal(pushedTag.sha, tagSha);
  const remoteTags = await adapter.lsRemote(repoDir, undefined, { tagsOnly: true });
  assert.ok(remoteTags.some((entry) => entry.ref === "refs/tags/v0.1.0"));
  assert.ok(remoteTags.some((entry) => entry.ref === "refs/tags/v0.1.0^{}"));

  const otherDir = join(baseDir, "other");
  await mkdir(otherDir);
  await initRepo(adapter, otherDir);
  await adapter.run(["remote", "add", "origin", remoteDir], { cwd: otherDir });
  await adapter.fetch(otherDir, {
    refspecs: ["refs/heads/main:refs/remotes/origin/main"],
  });
  assert.equal(await adapter.revParse(otherDir, "refs/remotes/origin/main"), initialSha);
  await adapter.fetch(otherDir, { tags: true });
  assert.equal((await adapter.tagRead(otherDir, "v0.1.0")).commitSha, tagSha);

  await adapter.branch(repoDir, "temporary", { startPoint: "main" });
  await adapter.push(repoDir, "temporary");
  assert.equal((await adapter.lsRemote(repoDir, "refs/heads/temporary")).length, 1);
  await execGit(remoteDir, ["update-ref", "-d", "refs/heads/temporary"]);
  await adapter.fetch(otherDir, {
    prune: true,
    refspecs: ["refs/heads/*:refs/remotes/origin/*"],
  });
  const missingRemoteBranch = await adapter.run(
    ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/temporary"],
    { cwd: otherDir, allowExitCodes: [1] },
  );
  assert.equal(missingRemoteBranch.exitCode, 1);
  assert.equal(missingRemoteBranch.stdout, "");

  await adapter.branch(repoDir, "force-me", { startPoint: "main" });
  await assert.rejects(
    () => adapter.push(repoDir, "force-me", { force: true as unknown as false }),
    (error: unknown) => assertGitError(error, /force/i),
  );
  assert.deepEqual(await adapter.lsRemote(repoDir, "refs/heads/force-me"), []);

  await adapter.branch(repoDir, "retry-branch", { startPoint: "main" });
  const retryShim = await makeShim(
    baseDir,
    "git-retry",
    `if [ "$1" = "push" ] && [ ! -f "$COUNTER" ]; then
  : > "$COUNTER"
  echo "simulated transient failure" >&2
  exit 1
fi
exec git "$@"`,
  );
  const retryAdapter = new modules.gitCli.GitCliAdapter({
    gitBinary: retryShim.shimPath,
    pushRetryDelayMs: 1,
  });
  const retried = await retryAdapter.push(repoDir, "retry-branch", { maxAttempts: 3 });
  assert.equal(retried.attempts, 2);
  assert.equal(retried.reconciled, false);
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/retry-branch"))[0]?.sha,
    await adapter.revParse(repoDir, "retry-branch"),
  );
  const retryLog = await readFile(retryShim.logPath, "utf8");
  assert.equal((retryLog.match(/^push /gm) ?? []).length, 2);
  assert.match(retryLog, /^ls-remote /m);

  await adapter.branch(repoDir, "reconcile-branch", { startPoint: "main" });
  const reconcileShim = await makeShim(
    baseDir,
    "git-reconcile",
    `if [ "$1" = "push" ] && [ ! -f "$COUNTER" ]; then
  : > "$COUNTER"
  git "$@" >/dev/null 2>&1
  echo "simulated partial push failure" >&2
  exit 1
fi
exec git "$@"`,
  );
  const reconcileAdapter = new modules.gitCli.GitCliAdapter({
    gitBinary: reconcileShim.shimPath,
    pushRetryDelayMs: 1,
  });
  const reconciled = await reconcileAdapter.push(repoDir, "reconcile-branch", {
    maxAttempts: 2,
  });
  assert.equal(reconciled.attempts, 1);
  assert.equal(reconciled.reconciled, true);
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/reconcile-branch"))[0]?.sha,
    reconciled.sha,
  );

  await adapter.branch(repoDir, "fail-branch", { startPoint: "main" });
  const failShim = await makeShim(
    baseDir,
    "git-fail",
    `if [ "$1" = "push" ]; then
  echo "simulated permanent failure" >&2
  exit 1
fi
exec git "$@"`,
  );
  const failAdapter = new modules.gitCli.GitCliAdapter({
    gitBinary: failShim.shimPath,
    pushRetryDelayMs: 1,
  });
  await assert.rejects(
    () => failAdapter.push(repoDir, "fail-branch", { maxAttempts: 2 }),
    (error: unknown) => assertGitError(error, /push|simulated/i),
  );
  assert.deepEqual(await adapter.lsRemote(repoDir, "refs/heads/fail-branch"), []);

  await assert.rejects(
    () => adapter.push(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /push|ref|option/i),
  );
  await assert.rejects(
    () => adapter.push(repoDir, "main", { maxAttempts: 0 }),
    (error: unknown) => assertGitError(error, /attempt/i),
  );
  await assert.rejects(
    () => adapter.lsRemote(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /remote|pattern|option/i),
  );
  await assert.rejects(
    () => adapter.fetch(repoDir, { remote: "-origin" }),
    (error: unknown) => assertGitError(error, /remote|option/i),
  );
});

test("push rejects leading plus force refspecs and preserves remote history", async (t) => {
  const modules = await loadWorkspaceModules();
  const { repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter);
  const initialSha = await createInitialCommit(adapter, repoDir);
  await adapter.push(repoDir, "main");
  await writeRepoFile(repoDir, "second.txt", "second\n");
  await adapter.add(repoDir, ["second.txt"]);
  const secondSha = await adapter.commit(repoDir, "second commit");
  await adapter.push(repoDir, "main");
  await adapter.run(["reset", "--hard", initialSha], { cwd: repoDir });
  await adapter.branch(repoDir, "+main", { startPoint: initialSha });
  assert.equal(await adapter.revParse(repoDir, "main"), initialSha);

  for (const refspec of ["+main:main", "main:+main", "refs/heads/main:+refs/heads/main"]) {
    await assert.rejects(
      () => adapter.push(repoDir, refspec, { maxAttempts: 1 }),
      (error: unknown) => assertGitError(error, /force|refspec|ref|push|option/i),
      refspec,
    );
  }
  await assert.rejects(
    () => adapter.push(repoDir, "main", { maxAttempts: 1 }),
    (error: unknown) => assertGitError(error),
  );
  assert.deepEqual(await adapter.lsRemote(repoDir, "refs/heads/main", { headsOnly: true }), [
    { sha: secondSha, ref: "refs/heads/main" },
  ]);
  await assert.rejects(
    () =>
      adapter.fetch(repoDir, {
        refspecs: ["+refs/heads/main:refs/heads/forced-local"],
      }),
    (error: unknown) => assertGitError(error, /force|refspec|ref|fetch|option/i),
  );
});

test("branchDelete and remoteBranchDelete remove local and remote branches safely and idempotently", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter);
  const initialSha = await createInitialCommit(adapter, repoDir);
  await adapter.push(repoDir, "main");

  await adapter.branch(repoDir, "merged-branch", { startPoint: "main" });
  assert.equal(await adapter.branchDelete(repoDir, "merged-branch"), true);
  await assert.rejects(
    () => adapter.revParse(repoDir, "refs/heads/merged-branch"),
    (error: unknown) => assertGitError(error),
  );
  assert.equal(await adapter.branchDelete(repoDir, "merged-branch", { missingOk: true }), false);
  await assert.rejects(
    () => adapter.branchDelete(repoDir, "merged-branch"),
    (error: unknown) => assertGitError(error),
  );

  await adapter.branch(repoDir, "unmerged-branch", { startPoint: "main" });
  await adapter.checkout(repoDir, "unmerged-branch");
  await writeRepoFile(repoDir, "unmerged.txt", "work\n");
  await adapter.add(repoDir, ["unmerged.txt"]);
  const unmergedCommit = await adapter.commit(repoDir, "unmerged work");
  await adapter.checkout(repoDir, "main");
  assert.notEqual(unmergedCommit, initialSha);
  await assert.rejects(
    () => adapter.branchDelete(repoDir, "unmerged-branch"),
    (error: unknown) => assertGitError(error),
  );
  assert.equal(await adapter.branchDelete(repoDir, "unmerged-branch", { force: true }), true);
  await assert.rejects(
    () => adapter.revParse(repoDir, "refs/heads/unmerged-branch"),
    (error: unknown) => assertGitError(error),
  );

  await adapter.branch(repoDir, "remote-temp", { startPoint: "main" });
  await adapter.push(repoDir, "remote-temp");
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/remote-temp", { headsOnly: true })).length,
    1,
  );
  assert.equal(await adapter.remoteBranchDelete(repoDir, "remote-temp"), true);
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/remote-temp", { headsOnly: true }),
    [],
  );
  assert.equal(await adapter.revParse(repoDir, "refs/heads/remote-temp"), initialSha);
  assert.equal(
    await adapter.remoteBranchDelete(repoDir, "remote-temp", { missingOk: true }),
    false,
  );
  await assert.rejects(
    () => adapter.remoteBranchDelete(repoDir, "remote-temp"),
    (error: unknown) => assertGitError(error),
  );
  await adapter.branch(repoDir, "remote-refspec", { startPoint: "main" });
  await adapter.push(repoDir, "remote-refspec");
  assert.equal(
    await adapter.remoteBranchDelete(repoDir, "refs/heads/remote-refspec", { missingOk: true }),
    true,
  );
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/remote-refspec", { headsOnly: true }),
    [],
  );

  await assert.rejects(
    () => adapter.branchDelete(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /branch|option/i),
  );
  await assert.rejects(
    () => adapter.branchDelete(repoDir, "bad name"),
    (error: unknown) => assertGitError(error, /branch|name|option/i),
  );
  await assert.rejects(
    () => adapter.branchDelete(repoDir, "refs/heads/main"),
    (error: unknown) => assertGitError(error, /branch|name/i),
  );
  await assert.rejects(
    () => adapter.branchDelete(repoDir, "main"),
    (error: unknown) => assertGitError(error),
  );
  await assert.rejects(
    () => adapter.remoteBranchDelete(repoDir, "-bad"),
    (error: unknown) => assertGitError(error, /branch|remote|option/i),
  );
  await assert.rejects(
    () => adapter.remoteBranchDelete(repoDir, "bad name"),
    (error: unknown) => assertGitError(error, /branch|name|option/i),
  );
  await assert.rejects(
    () => adapter.remoteBranchDelete(repoDir, "refs/tags/v0.1.0"),
    (error: unknown) => assertGitError(error, /branch|ref|option/i),
  );
  await assert.rejects(
    () => adapter.remoteBranchDelete(repoDir, "main", { remote: "-origin" }),
    (error: unknown) => assertGitError(error, /remote|option/i),
  );
  const notRepoDir = join(baseDir, "not-a-repo");
  await mkdir(notRepoDir, { recursive: true });
  await assert.rejects(
    () => adapter.branchDelete(notRepoDir, "missing-branch", { missingOk: true }),
    (error: unknown) => assertGitError(error),
  );
});

test("remoteBranchDelete reconciles verified partial deletion and surfaces failures", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter);
  await createInitialCommit(adapter, repoDir);
  await adapter.push(repoDir, "main");

  await adapter.branch(repoDir, "partial-delete", { startPoint: "main" });
  await adapter.push(repoDir, "partial-delete");
  await adapter.branch(repoDir, "partial-delete-missing-ok", { startPoint: "main" });
  await adapter.push(repoDir, "partial-delete-missing-ok");
  const partialShim = await makeShim(
    baseDir,
    "git-partial-delete",
    `if [ "$1" = "push" ] && [ "$3" = "--delete" ]; then
  git "$@" >/dev/null 2>&1
  echo "simulated partial delete failure" >&2
  exit 1
fi
exec git "$@"`,
  );
  const partialAdapter = new modules.gitCli.GitCliAdapter({
    gitBinary: partialShim.shimPath,
    pushRetryDelayMs: 1,
  });
  assert.equal(await partialAdapter.remoteBranchDelete(repoDir, "partial-delete"), true);
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/partial-delete", { headsOnly: true }),
    [],
  );
  assert.equal(
    await partialAdapter.remoteBranchDelete(repoDir, "partial-delete-missing-ok", {
      missingOk: true,
    }),
    true,
  );
  assert.deepEqual(
    await adapter.lsRemote(repoDir, "refs/heads/partial-delete-missing-ok", { headsOnly: true }),
    [],
  );

  await adapter.branch(repoDir, "remote-delete-fail", { startPoint: "main" });
  await adapter.push(repoDir, "remote-delete-fail");
  const failShim = await makeShim(
    baseDir,
    "git-remote-delete-fail",
    `if [ "$1" = "push" ]; then
  echo "simulated delete failure" >&2
  exit 1
fi
exec git "$@"`,
  );
  const failAdapter = new modules.gitCli.GitCliAdapter({
    gitBinary: failShim.shimPath,
    pushRetryDelayMs: 1,
  });
  await assert.rejects(
    () => failAdapter.remoteBranchDelete(repoDir, "remote-delete-fail"),
    (error: unknown) => assertGitError(error, /delete failure/i),
  );
  assert.equal(
    (await adapter.lsRemote(repoDir, "refs/heads/remote-delete-fail", { headsOnly: true })).length,
    1,
  );
});

test("worktree add, list, and remove support branches, detached checkouts, and validation", async (t) => {
  const modules = await loadWorkspaceModules();
  const { baseDir, repoDir, adapter } = await setUpRepo(t, modules.gitCli.GitCliAdapter, {
    withRemote: false,
  });
  const initialSha = await createInitialCommit(adapter, repoDir);
  const branchTree = join(baseDir, "branch-tree");
  await adapter.worktreeAdd(repoDir, branchTree, {
    branch: "task/branch-tree",
    createBranch: true,
    startPoint: "main",
  });
  const detachedTree = join(baseDir, "detached-tree");
  await adapter.worktreeAdd(repoDir, detachedTree, {
    detach: true,
    startPoint: initialSha,
  });
  const list = await adapter.worktreeList(repoDir);
  const branchEntry = list.find((entry) => entry.path === branchTree);
  assert.ok(branchEntry);
  assert.equal(branchEntry.branch, "task/branch-tree");
  assert.equal(branchEntry.detached, false);
  assert.equal(branchEntry.head, initialSha);
  assert.equal(branchEntry.bare, false);
  assert.equal(branchEntry.locked, false);
  assert.equal(branchEntry.prunable, false);
  const detachedEntry = list.find((entry) => entry.path === detachedTree);
  assert.ok(detachedEntry);
  assert.equal(detachedEntry.detached, true);
  assert.equal(detachedEntry.branch, undefined);
  assert.equal(detachedEntry.head, initialSha);

  await adapter.worktreeRemove(repoDir, branchTree);
  assert.equal(
    (await adapter.worktreeList(repoDir)).some((entry) => entry.path === branchTree),
    false,
  );
  await adapter.worktreeRemove(repoDir, detachedTree);
  assert.equal(
    (await adapter.worktreeList(repoDir)).some((entry) => entry.path === detachedTree),
    false,
  );

  await assert.rejects(
    () => adapter.worktreeAdd(repoDir, join(baseDir, "bad-tree"), {}),
    (error: unknown) => assertGitError(error, /worktree|branch|detach/i),
  );
  await assert.rejects(
    () => adapter.worktreeAdd(repoDir, "-bad-tree", { detach: true, startPoint: "HEAD" }),
    (error: unknown) => assertGitError(error, /worktree|path|option/i),
  );
  await assert.rejects(
    () => adapter.worktreeRemove(repoDir, join(baseDir, "missing-tree")),
    (error: unknown) => assertGitError(error, /worktree|remove/i),
  );
  await assert.rejects(
    () => adapter.worktreeRemove(repoDir, "-bad-tree"),
    (error: unknown) => assertGitError(error, /worktree|path|option/i),
  );
});
