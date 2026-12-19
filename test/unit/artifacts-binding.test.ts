import assert from "node:assert/strict";
import { test } from "node:test";

import { loadCoreModule } from "../helpers/fixtures.ts";
import { loadWorkspaceModules, type TreeShaGit } from "../helpers/workspace.ts";

test("artifact path rules identify evidence paths and versioned release notes", async () => {
  const { artifacts } = await loadWorkspaceModules();
  assert.equal(artifacts.isEvidencePath(".loom/evidence/tdd/task-003-bootstrap.md"), true);
  assert.equal(artifacts.isEvidencePath(".loom/evidence/reviews/pr-1-r1.md"), true);
  assert.equal(artifacts.isEvidencePath(".loom/evidence"), false);
  assert.equal(artifacts.isEvidencePath(".loom/evidencex/file.md"), false);
  assert.equal(artifacts.isEvidencePath("src/.loom/evidence/file.md"), false);
  assert.equal(artifacts.isEvidencePath(".loom/config.json"), false);
  assert.equal(artifacts.releaseNotesPath("v0.1.0"), ".loom/releases/v0.1.0/release-notes.md");
  assert.equal(
    artifacts.isReleaseNotesPath(".loom/releases/v0.1.0/release-notes.md", "v0.1.0"),
    true,
  );
  assert.equal(
    artifacts.isReleaseNotesPath(".loom/releases/v0.2.0/release-notes.md", "v0.1.0"),
    false,
  );
  assert.equal(artifacts.isReleaseNotesPath(".loom/releases/v0.1.0/plan.md", "v0.1.0"), false);
  assert.equal(
    artifacts.isReleaseNotesPath(".loom/evidence/tdd/task-003-bootstrap.md", "v0.1.0"),
    false,
  );
});

test("contentSha256 hashes UTF-8 text and raw bytes deterministically", async () => {
  const { artifacts } = await loadWorkspaceModules();
  const expected = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
  assert.equal(artifacts.contentSha256("hello"), expected);
  assert.equal(artifacts.contentSha256(new TextEncoder().encode("hello")), expected);
  assert.match(artifacts.contentSha256("different"), /^[0-9a-f]{64}$/);
});

test("subject and candidate path filters exclude evidence and version release notes", async () => {
  const { binding } = await loadWorkspaceModules();
  const paths = [
    ".loom/evidence/tdd/task-003-bootstrap.md",
    ".loom/releases/v0.1.0/release-notes.md",
    ".loom/releases/v0.2.0/release-notes.md",
    ".loom/config.json",
    "src/core/artifacts.ts",
  ];
  assert.deepEqual(binding.filterPathsForSubjectTree(paths), [
    ".loom/releases/v0.1.0/release-notes.md",
    ".loom/releases/v0.2.0/release-notes.md",
    ".loom/config.json",
    "src/core/artifacts.ts",
  ]);
  assert.deepEqual(binding.filterPathsForCandidateTree(paths, "v0.1.0"), [
    ".loom/releases/v0.2.0/release-notes.md",
    ".loom/config.json",
    "src/core/artifacts.ts",
  ]);
});

test("computeSubjectTreeSha and computeCandidateTreeSha delegate to GitPort tree methods", async () => {
  const { binding } = await loadWorkspaceModules();
  const calls: Array<Record<string, unknown>> = [];
  const git: TreeShaGit = {
    async subjectTreeSha(repoDir, commit) {
      calls.push({ method: "subject", repoDir, commit });
      return "a".repeat(40);
    },
    async candidateTreeSha(repoDir, commit, version) {
      calls.push({ method: "candidate", repoDir, commit, version });
      return "b".repeat(40);
    },
  };
  assert.equal(await binding.computeSubjectTreeSha(git, "/repo", "HEAD"), "a".repeat(40));
  assert.equal(
    await binding.computeCandidateTreeSha(git, "/repo", "HEAD", "v0.1.0"),
    "b".repeat(40),
  );
  assert.deepEqual(calls, [
    { method: "subject", repoDir: "/repo", commit: "HEAD" },
    { method: "candidate", repoDir: "/repo", commit: "HEAD", version: "v0.1.0" },
  ]);
});

test("GitError and WorkspaceError expose actionable LoomError fields", async () => {
  const errors = await loadCoreModule<{
    GitError: new (
      message: string,
      options: { path: string; nextAction: string; context?: Record<string, unknown> },
    ) => Error & { code: string; path: string; nextAction: string; context?: unknown };
    WorkspaceError: new (
      message: string,
      options: {
        code: string;
        path: string;
        nextAction: string;
        context?: Record<string, unknown>;
      },
    ) => Error & { code: string; path: string; nextAction: string; context?: unknown };
  }>("src/core/errors.ts");
  const gitFailure = new errors.GitError("git failed", {
    path: "git.commit",
    nextAction: "Retry the commit.",
    context: { exitCode: 1 },
  });
  assert.equal(gitFailure.name, "GitError");
  assert.equal(gitFailure.code, "GIT_FAILED");
  assert.equal(gitFailure.path, "git.commit");
  assert.equal(gitFailure.nextAction, "Retry the commit.");
  assert.deepEqual(gitFailure.context, { exitCode: 1 });
  const workspaceFailure = new errors.WorkspaceError("bad path", {
    code: "WORKSPACE_ESCAPE",
    path: "workspace.write",
    nextAction: "Use a path inside the worktree.",
  });
  assert.equal(workspaceFailure.name, "WorkspaceError");
  assert.equal(workspaceFailure.code, "WORKSPACE_ESCAPE");
  assert.equal(workspaceFailure.path, "workspace.write");
  assert.equal(workspaceFailure.nextAction, "Use a path inside the worktree.");
  assert.equal(workspaceFailure.context, undefined);
});
