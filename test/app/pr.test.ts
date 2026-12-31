import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openStoryPullRequest, type PrDeps } from "../../src/app/pr.ts";
import { hashConfig } from "../../src/core/config.ts";
import {
  serializeRedTestEvidence,
  serializeVerificationEvidence,
  type RedTestEvidence,
  type VerificationEvidence,
} from "../../src/core/evidence.ts";
import type { GitRemote } from "../../src/ports/git.ts";
import { InMemoryFs, InMemoryGit, InMemoryGitHub } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const STORY_ID = 9;
const BRANCH = "task/9-story-pr";
const RELEASE = "release/v0.1.0";
const HEAD_SHA = "1".repeat(40);
const RED_SHA = "2".repeat(40);
const GITHUB_URL = "https://github.com/acme/loomcode.git";
const REPOSITORY = "acme/loomcode";

const CONFIG_TEXT = `${JSON.stringify(
  {
    checks: [
      { name: "test", kind: "test", command: "npm test" },
      { name: "lint", kind: "lint", command: "npm run lint" },
    ],
    coverageTarget: 90,
    secretScan: true,
    versionFiles: [],
    initialVersion: "v0.1.0",
  },
  null,
  2,
)}\n`;

const NOTES = [
  "## Implementation notes",
  "",
  "Adds idempotent story PR handling.",
  "",
  "## Acceptance criteria mapping",
  "",
  "- AC1: opens one PR and updates it on re-run",
].join("\n");

function stateJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      releaseBranch: RELEASE,
      activeStory: {
        id: STORY_ID,
        title: "Idempotent story PR open/update",
        type: "behavior",
        branch: BRANCH,
      },
      releaseRun: null,
      ...overrides,
    },
    null,
    2,
  );
}

function verificationEvidence(overrides: Partial<VerificationEvidence> = {}): VerificationEvidence {
  return {
    schemaVersion: 1,
    storyId: STORY_ID,
    commit: HEAD_SHA,
    configHash: hashConfig(CONFIG_TEXT),
    recordedAt: "2026-12-29T08:00:00.000Z",
    checks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 0,
        stdoutDigest: "a".repeat(64),
        stderrDigest: "b".repeat(64),
      },
      {
        name: "lint",
        kind: "lint",
        command: "npm run lint",
        exitCode: 0,
        stdoutDigest: "c".repeat(64),
        stderrDigest: "d".repeat(64),
      },
    ],
    ...overrides,
  };
}

function redEvidence(overrides: Partial<RedTestEvidence> = {}): RedTestEvidence {
  return {
    schemaVersion: 1,
    storyId: STORY_ID,
    commit: RED_SHA,
    configHash: hashConfig(CONFIG_TEXT),
    recordedAt: "2026-12-29T07:00:00.000Z",
    failedChecks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 1,
        stdoutDigest: "e".repeat(64),
        stderrDigest: "f".repeat(64),
      },
    ],
    ...overrides,
  };
}

interface SetupOptions {
  configText?: string | null;
  stateText?: string | null;
  branch?: string | null;
  clean?: boolean;
  remotes?: GitRemote[];
  refs?: Record<string, string>;
  reachableShas?: string[];
  remoteBranchShaError?: string;
  verification?: string | null;
  verificationKind?: "directory" | "symlink";
  red?: string | null;
  redKind?: "directory" | "symlink";
  stateDirKind?: "file" | "symlink";
  evidenceDirKind?: "file" | "symlink";
  findError?: string;
  createError?: string;
  updateError?: string;
  existingPr?: boolean;
}

function setup(options: SetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  const configText = options.configText === undefined ? CONFIG_TEXT : options.configText;
  if (configText !== null) {
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);
  }
  if (options.stateDirKind === "file") {
    fs.seedFile(`${ROOT}/.loomcode`, "not a directory\n");
  } else if (options.stateDirKind === "symlink") {
    fs.seedSymlink(`${ROOT}/.loomcode`, "/outside/.loomcode");
  } else {
    fs.seedDir(`${ROOT}/.loomcode`);
  }
  if (options.stateText !== null && options.stateDirKind === undefined) {
    fs.seedFile(`${ROOT}/.loomcode/state.json`, options.stateText ?? stateJson());
  }
  if (options.evidenceDirKind === "file") {
    fs.seedFile(`${ROOT}/.loomcode/evidence`, "not a directory\n");
  } else if (options.evidenceDirKind === "symlink") {
    fs.seedSymlink(`${ROOT}/.loomcode/evidence`, "/outside/evidence");
  } else {
    fs.seedDir(`${ROOT}/.loomcode/evidence`);
  }
  const verificationPath = `${ROOT}/.loomcode/evidence/${STORY_ID}/verification.json`;
  if (options.verificationKind === "directory") {
    fs.seedDir(verificationPath);
  } else if (options.verificationKind === "symlink") {
    fs.seedSymlink(verificationPath, "/outside/verification.json");
  } else if (options.verification !== undefined && options.verification !== null) {
    fs.seedFile(verificationPath, options.verification);
  } else if (options.verification === undefined && options.evidenceDirKind === undefined) {
    fs.seedFile(verificationPath, serializeVerificationEvidence(verificationEvidence()));
  }
  const redPath = `${ROOT}/.loomcode/evidence/${STORY_ID}/red.json`;
  if (options.redKind === "directory") {
    fs.seedDir(redPath);
  } else if (options.redKind === "symlink") {
    fs.seedSymlink(redPath, "/outside/red.json");
  } else if (options.red !== undefined && options.red !== null) {
    fs.seedFile(redPath, options.red);
  } else if (options.red === undefined && options.evidenceDirKind === undefined) {
    fs.seedFile(redPath, serializeRedTestEvidence(redEvidence()));
  }

  const remotes = options.remotes ?? [
    { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
  ];
  const refs: Record<string, string> = {
    HEAD: HEAD_SHA,
    "refs/remotes/origin/task/9-story-pr": HEAD_SHA,
    ...(options.refs ?? {}),
  };
  const git = new InMemoryGit(
    ROOT,
    remotes.map((remote) => remote.fetchUrls[0] ?? ""),
    {
      currentBranch: options.branch === undefined ? BRANCH : options.branch,
      workingTreeClean: options.clean ?? true,
      remotes,
      refs,
      reachableShas: options.reachableShas ?? [RED_SHA],
    },
  );
  if (options.remoteBranchShaError !== undefined) {
    git.remoteBranchShaError = options.remoteBranchShaError;
  }

  const github = new InMemoryGitHub();
  github.prUrlPrefix = `https://github.com/${REPOSITORY}/pull`;
  if (options.findError !== undefined) github.findError = options.findError;
  if (options.createError !== undefined) github.createError = options.createError;
  if (options.updateError !== undefined) github.updateError = options.updateError;
  if (options.existingPr === true) {
    github.openPullRequests.push({
      number: 4,
      url: `https://github.com/${REPOSITORY}/pull/4`,
      repository: REPOSITORY,
      head: BRANCH,
      base: RELEASE,
      title: "old title",
      body: "old body",
    });
    github.nextNumber = 5;
  }

  const deps: PrDeps = { fs, git, github };
  return { deps, fs, git, github };
}

describe("app/pr", () => {
  it("creates the story pull request once targeting the release branch with evidence", async () => {
    const { deps, fs, git, github } = setup();
    const result = await openStoryPullRequest(deps, `${ROOT}/subdir`, NOTES);
    const configHash = hashConfig(CONFIG_TEXT);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      action: "created",
      number: 1,
      url: `https://github.com/${REPOSITORY}/pull/1`,
      repository: REPOSITORY,
      remote: "origin",
      head: BRANCH,
      base: RELEASE,
      title: "Story 9: Idempotent story PR open/update",
      commit: HEAD_SHA,
      configHash,
    });
    assert.deepEqual(git.calls.getRemoteBranchSha, [
      { cwd: ROOT, remote: "origin", branch: BRANCH },
    ]);
    assert.equal(github.calls.findOpenPullRequest.length, 1);
    assert.deepEqual(github.calls.findOpenPullRequest[0]?.input, {
      repository: REPOSITORY,
      head: BRANCH,
      base: RELEASE,
    });
    assert.equal(github.calls.createPullRequest.length, 1);
    const created = github.calls.createPullRequest[0]?.input;
    assert.equal(created?.repository, REPOSITORY);
    assert.equal(created?.head, BRANCH);
    assert.equal(created?.base, RELEASE);
    assert.equal(created?.title, "Story 9: Idempotent story PR open/update");
    const body = created?.body ?? "";
    assert.ok(body.includes("Adds idempotent story PR handling."));
    assert.ok(body.includes("- \u200bAC1: opens one PR and updates it on re-run"));
    assert.ok(body.includes("## Verification evidence"));
    assert.ok(body.includes(HEAD_SHA));
    assert.ok(body.includes(configHash));
    assert.ok(body.includes("- \u200btest (test): exit 0"));
    assert.ok(body.includes("- \u200blint (lint): exit 0"));
    assert.equal(github.calls.updatePullRequest.length, 0);
    assert.equal(fs.writeLog.length, 0);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("updates the existing open pull request on re-run instead of creating a duplicate", async () => {
    const { deps, github } = setup();
    const first = await openStoryPullRequest(deps, ROOT, NOTES);
    assert.equal(first.ok, true);
    const updatedNotes = `${NOTES}\n- AC2: updates the same PR`;
    const second = await openStoryPullRequest(deps, ROOT, updatedNotes);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.action, "updated");
    assert.equal(second.number, 1);
    assert.equal(second.url, `https://github.com/${REPOSITORY}/pull/1`);
    assert.equal(github.calls.createPullRequest.length, 1);
    assert.equal(github.calls.updatePullRequest.length, 1);
    assert.deepEqual(
      {
        repository: github.calls.updatePullRequest[0]?.input.repository,
        number: github.calls.updatePullRequest[0]?.input.number,
        title: github.calls.updatePullRequest[0]?.input.title,
      },
      {
        repository: REPOSITORY,
        number: 1,
        title: "Story 9: Idempotent story PR open/update",
      },
    );
    const updatedBody = github.calls.updatePullRequest[0]?.input.body ?? "";
    assert.ok(updatedBody.includes("Adds idempotent story PR handling."));
    assert.ok(updatedBody.includes("- \u200bAC1: opens one PR and updates it on re-run"));
    assert.ok(updatedBody.includes("- \u200bAC2: updates the same PR"));
    assert.equal(github.openPullRequests.length, 1);
    assert.equal(github.openPullRequests[0]?.body, github.calls.updatePullRequest[0]?.input.body);
  });

  it("updates an already open pull request found by lookup", async () => {
    const { deps, github } = setup({ existingPr: true });
    const result = await openStoryPullRequest(deps, ROOT, NOTES);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.action, "updated");
    assert.equal(result.number, 4);
    assert.equal(result.url, `https://github.com/${REPOSITORY}/pull/4`);
    assert.equal(github.calls.createPullRequest.length, 0);
    assert.equal(github.calls.updatePullRequest.length, 1);
    assert.equal(github.calls.updatePullRequest[0]?.input.number, 4);
    assert.equal(github.openPullRequests[0]?.body, github.calls.updatePullRequest[0]?.input.body);
  });

  it("validates the notes before touching Git", async () => {
    const { deps, git, github } = setup();
    const result = await openStoryPullRequest(
      deps,
      ROOT,
      "## Implementation notes\n\nonly notes\n",
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /Acceptance criteria mapping/);
    }
    assert.equal(git.calls.getRepositoryRoot.length, 0);
    assert.equal(github.calls.findOpenPullRequest.length, 0);
  });

  it("refuses missing, corrupted, non-regular, or mismatched verification evidence", async () => {
    const configHash = hashConfig(CONFIG_TEXT);
    const cases: Array<[string, SetupOptions, RegExp]> = [
      ["missing", { verification: null }, /requires verification evidence/i],
      ["corrupted", { verification: "{not json" }, /corrupted/i],
      ["directory", { verificationKind: "directory" }, /regular file/i],
      ["symlink", { verificationKind: "symlink" }, /regular file/i],
      [
        "commit mismatch",
        {
          verification: serializeVerificationEvidence(
            verificationEvidence({ commit: "3".repeat(40) }),
          ),
        },
        /bound to commit/i,
      ],
      [
        "story mismatch",
        { verification: serializeVerificationEvidence(verificationEvidence({ storyId: 8 })) },
        /story 8/i,
      ],
      [
        "config hash mismatch",
        {
          verification: serializeVerificationEvidence(
            verificationEvidence({ configHash: "0".repeat(64) }),
          ),
        },
        /config hash/i,
      ],
      [
        "failing check",
        {
          verification: serializeVerificationEvidence(
            verificationEvidence({
              checks: [
                {
                  name: "test",
                  kind: "test",
                  command: "npm test",
                  exitCode: 0,
                  stdoutDigest: "a".repeat(64),
                  stderrDigest: "b".repeat(64),
                },
                {
                  name: "lint",
                  kind: "lint",
                  command: "npm run lint",
                  exitCode: 1,
                  stdoutDigest: "c".repeat(64),
                  stderrDigest: "d".repeat(64),
                },
              ],
            }),
          ),
        },
        /checks failed/i,
      ],
      [
        "checks mismatch",
        {
          verification: serializeVerificationEvidence(
            verificationEvidence({
              checks: [
                {
                  name: "test",
                  kind: "test",
                  command: "npm test",
                  exitCode: 0,
                  stdoutDigest: "a".repeat(64),
                  stderrDigest: "b".repeat(64),
                },
              ],
            }),
          ),
        },
        /check/i,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, github, fs } = setup(options);
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(github.calls.findOpenPullRequest.length, 0, `${label} must not call GitHub`);
      assert.equal(fs.writeLog.length, 0, `${label} must not write files`);
    }
    assert.equal(serializeVerificationEvidence(verificationEvidence()).includes(configHash), true);
  });

  it("fails closed when evidence parent directories are not real directories", async () => {
    for (const options of [
      { evidenceDirKind: "file" as const },
      { evidenceDirKind: "symlink" as const },
    ]) {
      const { deps, github } = setup(options);
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.match(result.message, /Invalid evidence path.*expected a directory/i);
      }
      assert.equal(github.calls.findOpenPullRequest.length, 0);
    }

    const stateGuard = setup({ stateDirKind: "file" });
    const stateGuardResult = await openStoryPullRequest(stateGuard.deps, ROOT, NOTES);
    assert.equal(stateGuardResult.ok, false);
    assert.equal(stateGuard.github.calls.findOpenPullRequest.length, 0);
  });

  it("requires valid red-test evidence for behavior stories", async () => {
    const cases: Array<[string, SetupOptions, RegExp]> = [
      ["missing", { red: null }, /red-test evidence/i],
      ["corrupted", { red: "{not json" }, /corrupted/i],
      ["directory", { redKind: "directory" }, /regular file/i],
      ["symlink", { redKind: "symlink" }, /regular file/i],
      [
        "config hash mismatch",
        {
          red: serializeRedTestEvidence(redEvidence({ configHash: "0".repeat(64) })),
        },
        /config hash/i,
      ],
      [
        "check no longer configured",
        {
          red: serializeRedTestEvidence(
            redEvidence({
              failedChecks: [
                {
                  name: "old-test",
                  kind: "test",
                  command: "npm test",
                  exitCode: 1,
                  stdoutDigest: "e".repeat(64),
                  stderrDigest: "f".repeat(64),
                },
              ],
            }),
          ),
        },
        /no longer configured/i,
      ],
      [
        "red commit not an ancestor",
        { red: serializeRedTestEvidence(redEvidence({ commit: "3".repeat(40) })) },
        /not an ancestor/i,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, github } = setup(options);
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(github.calls.findOpenPullRequest.length, 0, `${label} must not call GitHub`);
    }
  });

  it("accepts red evidence whose red commit equals the verified commit and checks ancestry otherwise", async () => {
    const same = setup({ red: serializeRedTestEvidence(redEvidence({ commit: HEAD_SHA })) });
    const sameResult = await openStoryPullRequest(same.deps, ROOT, NOTES);
    assert.equal(sameResult.ok, true);
    assert.equal(same.git.calls.isAncestor.length, 0);

    const ancestor = setup();
    const ancestorResult = await openStoryPullRequest(ancestor.deps, ROOT, NOTES);
    assert.equal(ancestorResult.ok, true);
    assert.ok(
      ancestor.git.calls.isAncestor.some(
        (call) => call.ancestor === RED_SHA && call.descendant === HEAD_SHA,
      ),
    );
  });

  it("fails closed when the red ancestry query fails", async () => {
    const { deps, git, github } = setup();
    git.isAncestor = async () => {
      throw new Error("ancestry boom");
    };
    const result = await openStoryPullRequest(deps, ROOT, NOTES);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /ancestry boom/);
    assert.equal(github.calls.findOpenPullRequest.length, 0);
  });

  it("exempts refactor and docs stories from red-test evidence", async () => {
    for (const storyType of ["refactor", "docs"] as const) {
      const { deps } = setup({
        stateText: stateJson({
          activeStory: {
            id: STORY_ID,
            title: "Idempotent story PR open/update",
            type: storyType,
            branch: BRANCH,
          },
        }),
        red: null,
      });
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, true, `${storyType} should open without red evidence`);
    }
  });

  it("enforces repository, state, branch, clean tree, config, and release branch gates", async () => {
    const noRepoFs = new InMemoryFs();
    const noRepoGit = new InMemoryGit(null, []);
    const noRepo = await openStoryPullRequest(
      { fs: noRepoFs, git: noRepoGit, github: new InMemoryGitHub() },
      ROOT,
      NOTES,
    );
    assert.equal(noRepo.ok, false);
    if (!noRepo.ok) assert.match(noRepo.message, /Not a Git repository/);

    const cases: Array<[string, SetupOptions, RegExp]> = [
      ["no active story", { stateText: stateJson({ activeStory: null }) }, /No active story/i],
      [
        "incomplete release run",
        { stateText: stateJson({ releaseRun: { status: "in-progress" } }) },
        /incomplete release run/i,
      ],
      [
        "missing release branch",
        { stateText: stateJson({ releaseBranch: null }) },
        /release branch/i,
      ],
      ["detached HEAD", { branch: null }, /detached HEAD/i],
      ["wrong branch", { branch: "main" }, /not the active story branch/],
      ["dirty tree", { clean: false }, /uncommitted changes/i],
      ["missing config", { configText: null }, /loomcode\.config\.json/],
      ["invalid config", { configText: "{" }, /invalid loomcode\.config\.json/],
      [
        "empty checks",
        {
          configText: CONFIG_TEXT.replace(/"checks": \[[\s\S]*?\],/, '"checks": [],'),
        },
        /no checks are configured/i,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, github } = setup(options);
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(github.calls.findOpenPullRequest.length, 0, `${label} must not call GitHub`);
    }
  });

  it("fails closed when HEAD or the remote branch tip cannot prove the verified commit", async () => {
    const unresolvedHead = setup();
    unresolvedHead.git.refs.delete("HEAD");
    const headResult = await openStoryPullRequest(unresolvedHead.deps, ROOT, NOTES);
    assert.equal(headResult.ok, false);
    if (!headResult.ok) assert.match(headResult.message, /HEAD/i);
    assert.equal(unresolvedHead.github.calls.findOpenPullRequest.length, 0);

    const missingRemote = setup();
    missingRemote.git.refs.delete("refs/remotes/origin/task/9-story-pr");
    const missingResult = await openStoryPullRequest(missingRemote.deps, ROOT, NOTES);
    assert.equal(missingResult.ok, false);
    if (!missingResult.ok) assert.match(missingResult.message, /does not exist|push/i);
    assert.equal(missingRemote.github.calls.findOpenPullRequest.length, 0);

    const staleRemote = setup({
      refs: { "refs/remotes/origin/task/9-story-pr": "4".repeat(40) },
    });
    const staleResult = await openStoryPullRequest(staleRemote.deps, ROOT, NOTES);
    assert.equal(staleResult.ok, false);
    if (!staleResult.ok) assert.match(staleResult.message, /not the verified commit/i);
    assert.equal(staleRemote.github.calls.findOpenPullRequest.length, 0);

    const queryError = setup({ remoteBranchShaError: "ls-remote boom" });
    const queryResult = await openStoryPullRequest(queryError.deps, ROOT, NOTES);
    assert.equal(queryResult.ok, false);
    if (!queryResult.ok) assert.match(queryResult.message, /ls-remote boom/);
    assert.equal(queryError.github.calls.findOpenPullRequest.length, 0);
  });

  it("selects exactly one GitHub remote with a single repository slug", async () => {
    const noRemote = setup({ remotes: [] });
    const noRemoteResult = await openStoryPullRequest(noRemote.deps, ROOT, NOTES);
    assert.equal(noRemoteResult.ok, false);
    if (!noRemoteResult.ok) assert.match(noRemoteResult.message, /No GitHub remote found/);

    const multiple = setup({
      remotes: [
        { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
        { name: "upstream", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
      ],
    });
    const multipleResult = await openStoryPullRequest(multiple.deps, ROOT, NOTES);
    assert.equal(multipleResult.ok, false);
    if (!multipleResult.ok) assert.match(multipleResult.message, /Multiple GitHub remotes/);

    const mixed = setup({
      remotes: [
        {
          name: "origin",
          fetchUrls: ["https://github.com/acme/loomcode.git"],
          pushUrls: ["https://github.com/acme/other.git"],
        },
      ],
    });
    const mixedResult = await openStoryPullRequest(mixed.deps, ROOT, NOTES);
    assert.equal(mixedResult.ok, false);
    if (!mixedResult.ok) {
      assert.match(mixedResult.message, /does not identify a single GitHub repository/);
    }
    assert.equal(mixed.github.calls.findOpenPullRequest.length, 0);
  });

  it("fails closed on GitHub lookup, create, and update errors", async () => {
    const lookup = setup({ findError: "gh pr list failed: network down" });
    const lookupResult = await openStoryPullRequest(lookup.deps, ROOT, NOTES);
    assert.equal(lookupResult.ok, false);
    if (!lookupResult.ok) assert.match(lookupResult.message, /network down/);
    assert.equal(lookup.github.calls.createPullRequest.length, 0);
    assert.equal(lookup.github.calls.updatePullRequest.length, 0);

    const create = setup({ createError: "gh pr create failed: permission denied" });
    const createResult = await openStoryPullRequest(create.deps, ROOT, NOTES);
    assert.equal(createResult.ok, false);
    if (!createResult.ok) assert.match(createResult.message, /permission denied/);
    assert.equal(create.github.calls.updatePullRequest.length, 0);

    const update = setup({ existingPr: true, updateError: "gh pr edit 4 failed: locked" });
    const updateResult = await openStoryPullRequest(update.deps, ROOT, NOTES);
    assert.equal(updateResult.ok, false);
    if (!updateResult.ok) assert.match(updateResult.message, /locked/);
    assert.equal(update.github.calls.createPullRequest.length, 0);
    assert.equal(update.github.openPullRequests.length, 1);
  });
});
