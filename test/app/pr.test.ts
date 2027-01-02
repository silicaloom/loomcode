import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openDocsPullRequest, openStoryPullRequest, type PrDeps } from "../../src/app/pr.ts";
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
const BASE_REF = `refs/remotes/origin/${RELEASE}`;
const BASE_SHA = "0".repeat(40);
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

const EMPTY_CHECKS_CONFIG = `${JSON.stringify(
  {
    checks: [],
    coverageTarget: 90,
    secretScan: true,
    versionFiles: [],
    initialVersion: "v0.1.0",
  },
  null,
  2,
)}\n`;

function configWith(overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify(
    {
      checks: [
        { name: "test", kind: "test", command: "npm test" },
        { name: "lint", kind: "lint", command: "npm run lint" },
      ],
      coverageTarget: 90,
      secretScan: true,
      versionFiles: [],
      initialVersion: "v0.1.0",
      ...overrides,
    },
    null,
    2,
  )}\n`;
}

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
  refs?: Record<string, string | undefined>;
  reachableShas?: string[];
  changedPaths?: string[];
  baseConfigText?: string | null;
  headConfigText?: string | null;
  fetchError?: string;
  changedPathsError?: string;
  readFileAtRefError?: string;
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
  const rawRefs: Record<string, string | undefined> = {
    HEAD: HEAD_SHA,
    "refs/remotes/origin/task/9-story-pr": HEAD_SHA,
    [BASE_REF]: BASE_SHA,
    ...(options.refs ?? {}),
  };
  const refs: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawRefs)) {
    if (value !== undefined) refs[key] = value;
  }
  const git = new InMemoryGit(
    ROOT,
    remotes.map((remote) => remote.fetchUrls[0] ?? ""),
    {
      currentBranch: options.branch === undefined ? BRANCH : options.branch,
      workingTreeClean: options.clean ?? true,
      remotes,
      refs,
      reachableShas: options.reachableShas ?? [RED_SHA],
      changedPaths: {
        [`${BASE_REF}...${HEAD_SHA}`]: options.changedPaths ?? ["src/app/pr.ts"],
      },
    },
  );
  const baseConfigText =
    options.baseConfigText === undefined ? CONFIG_TEXT : options.baseConfigText;
  if (baseConfigText !== null) {
    git.setFileAtRef(BASE_REF, "loomcode.config.json", baseConfigText);
  }
  const headConfigText = options.headConfigText === undefined ? configText : options.headConfigText;
  if (headConfigText !== null) {
    git.setFileAtRef(HEAD_SHA, "loomcode.config.json", headConfigText);
  }
  if (options.remoteBranchShaError !== undefined) {
    git.remoteBranchShaError = options.remoteBranchShaError;
  }
  if (options.fetchError !== undefined) git.fetchError = options.fetchError;
  if (options.changedPathsError !== undefined) git.changedPathsError = options.changedPathsError;
  if (options.readFileAtRefError !== undefined) {
    git.readFileAtRefError = options.readFileAtRefError;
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
    assert.deepEqual(git.calls.fetchRemote, [{ cwd: ROOT, remote: "origin" }]);
    assert.deepEqual(git.calls.getChangedPaths, [
      { cwd: ROOT, fromRef: BASE_REF, toRef: HEAD_SHA },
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
    assert.ok(body.includes("- AC1: opens one PR and updates it on re-run"));
    assert.ok(body.includes("## Verification evidence"));
    assert.ok(body.includes(HEAD_SHA));
    assert.ok(body.includes(configHash));
    assert.ok(body.includes("- test (test): exit 0"));
    assert.ok(body.includes("- lint (lint): exit 0"));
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
    assert.ok(updatedBody.includes("- AC1: opens one PR and updates it on re-run"));
    assert.ok(updatedBody.includes("- AC2: updates the same PR"));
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

  it("fails closed when the task branch diff modifies protected paths", async () => {
    const protectedPaths = [
      "docs/backlog.md",
      "docs/requirements.md",
      "docs/architecture.md",
      "loomcode.approvals.json",
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".loomcode",
      ".loomcode/state.json",
      ".loomcode/evidence/9/review/round-1/packet.md",
      "Docs\\Backlog.MD",
      ".CLAUDE\\Settings.LOCAL.json",
      ".LOOMCODE/evidence/9/x.json",
      "LOOMCODE.CONFIG.JSON",
    ];
    for (const path of protectedPaths) {
      const { deps, fs, github } = setup({
        changedPaths: ["src/app/pr.ts", path],
        baseConfigText: EMPTY_CHECKS_CONFIG,
        headConfigText: CONFIG_TEXT,
      });
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, false, path);
      if (!result.ok) {
        assert.match(result.message, /protected path/i, path);
        assert.ok(result.message.includes(path), `${path}: ${result.message}`);
      }
      assert.equal(github.calls.findOpenPullRequest.length, 0, path);
      assert.equal(fs.writeLog.length, 0, path);
    }
  });

  it("permits only the greenfield checks transition for loomcode.config.json", async () => {
    const allowed = setup({
      changedPaths: ["loomcode.config.json", "src/app/pr.ts"],
      baseConfigText: EMPTY_CHECKS_CONFIG,
      headConfigText: CONFIG_TEXT,
    });
    const allowedResult = await openStoryPullRequest(allowed.deps, ROOT, NOTES);
    assert.equal(allowedResult.ok, true, allowedResult.ok ? "" : allowedResult.message);

    const cases: Array<[string, SetupOptions, RegExp]> = [
      [
        "non-greenfield base with checks",
        {
          configText: configWith({ coverageTarget: 80 }),
          baseConfigText: CONFIG_TEXT,
          headConfigText: configWith({ coverageTarget: 80 }),
          verification: serializeVerificationEvidence(
            verificationEvidence({ configHash: hashConfig(configWith({ coverageTarget: 80 })) }),
          ),
          red: serializeRedTestEvidence(
            redEvidence({ configHash: hashConfig(configWith({ coverageTarget: 80 })) }),
          ),
        },
        /checks/i,
      ],
      [
        "other field changed",
        {
          configText: configWith({ coverageTarget: 80 }),
          baseConfigText: EMPTY_CHECKS_CONFIG,
          headConfigText: configWith({ coverageTarget: 80 }),
          verification: serializeVerificationEvidence(
            verificationEvidence({ configHash: hashConfig(configWith({ coverageTarget: 80 })) }),
          ),
          red: serializeRedTestEvidence(
            redEvidence({ configHash: hashConfig(configWith({ coverageTarget: 80 })) }),
          ),
        },
        /coverageTarget/,
      ],
      [
        "checks stay empty",
        {
          configText: EMPTY_CHECKS_CONFIG,
          baseConfigText: EMPTY_CHECKS_CONFIG,
          headConfigText: EMPTY_CHECKS_CONFIG,
        },
        /checks/i,
      ],
      ["missing base config", { baseConfigText: null }, /missing at the release base/i],
      ["missing head config", { headConfigText: null }, /missing at the story branch head/i],
      ["unreadable config", { readFileAtRefError: "cat-file failed" }, /cat-file failed/],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, github } = setup({
        changedPaths: ["loomcode.config.json"],
        ...options,
      });
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, false, label);
      if (!result.ok) {
        assert.match(result.message, pattern, `${label}: ${result.message}`);
      }
      assert.equal(github.calls.findOpenPullRequest.length, 0, label);
    }
  });

  it("fails closed when the release base ref or changed paths cannot be resolved", async () => {
    const cases: Array<[string, SetupOptions, RegExp]> = [
      ["fetch failure", { fetchError: "network down" }, /Failed to fetch origin/i],
      ["missing base ref", { refs: { [BASE_REF]: undefined } }, /Base branch .* does not exist/i],
      ["changed paths failure", { changedPathsError: "diff boom" }, /Cannot read changed paths/i],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, github } = setup(options);
      const result = await openStoryPullRequest(deps, ROOT, NOTES);
      assert.equal(result.ok, false, label);
      if (!result.ok) assert.match(result.message, pattern, label);
      assert.equal(github.calls.findOpenPullRequest.length, 0, label);
    }
  });
});

const DOCS_BRANCH = "docs/update-docs";
const DOCS_HEAD = "5".repeat(40);
const MAIN_BASE_REF = "refs/remotes/origin/main";
const RELEASE_BASE_REF = `refs/remotes/origin/${RELEASE}`;
const DOCS_CONFIG_TEXT = `${JSON.stringify(
  {
    checks: [],
    coverageTarget: 90,
    secretScan: true,
    versionFiles: [],
    initialVersion: "v0.1.0",
  },
  null,
  2,
)}\n`;

interface DocsSetupOptions {
  configText?: string | null;
  stateText?: string | null;
  branch?: string | null;
  clean?: boolean;
  remotes?: GitRemote[];
  branchNames?: string[];
  releaseBranch?: boolean;
  refs?: Record<string, string>;
  changedPaths?: string[];
  changedPathsError?: string;
  fetchError?: string;
  branchNamesError?: string;
  remoteBranchShaError?: string;
  resolveRefError?: string;
  currentBranchError?: string;
  workingTreeCleanError?: string;
  remotesError?: string;
  findError?: string;
  createError?: string;
  updateError?: string;
  existingPr?: boolean;
  missingRemoteBranch?: boolean;
  missingBaseRef?: boolean;
  missingHead?: boolean;
  stateDirKind?: "file";
  fsReadError?: string;
}

function setupDocs(options: DocsSetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  const configText = options.configText === undefined ? DOCS_CONFIG_TEXT : options.configText;
  if (configText !== null) {
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);
  }
  if (options.stateDirKind === "file") {
    fs.seedFile(`${ROOT}/.loomcode`, "not a directory\n");
  } else {
    fs.seedDir(`${ROOT}/.loomcode`);
    const stateText =
      options.stateText === undefined
        ? stateJson({ releaseBranch: null, activeStory: null })
        : options.stateText;
    if (stateText !== null) {
      fs.seedFile(`${ROOT}/.loomcode/state.json`, stateText);
    }
  }
  const remotes = options.remotes ?? [
    { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
  ];
  const baseBranch = options.releaseBranch === true ? RELEASE : "main";
  const baseRef = options.releaseBranch === true ? RELEASE_BASE_REF : MAIN_BASE_REF;
  const branchNames =
    options.branchNames ??
    (options.releaseBranch === true ? ["main", RELEASE, DOCS_BRANCH] : ["main", DOCS_BRANCH]);
  const refs: Record<string, string> = {
    HEAD: DOCS_HEAD,
    [MAIN_BASE_REF]: "6".repeat(40),
    ...(options.releaseBranch === true ? { [RELEASE_BASE_REF]: "7".repeat(40) } : {}),
    [`refs/remotes/origin/${DOCS_BRANCH}`]: DOCS_HEAD,
    ...(options.refs ?? {}),
  };
  if (options.missingHead === true) delete refs.HEAD;
  if (options.missingBaseRef === true) delete refs[baseRef];
  if (options.missingRemoteBranch === true) delete refs[`refs/remotes/origin/${DOCS_BRANCH}`];

  const changedPaths: Record<string, string[]> = {
    [`${baseRef}...${DOCS_HEAD}`]: options.changedPaths ?? ["docs/design/guide.md"],
  };
  const git = new InMemoryGit(
    ROOT,
    remotes.map((remote) => remote.fetchUrls[0] ?? ""),
    {
      currentBranch: options.branch === undefined ? DOCS_BRANCH : options.branch,
      workingTreeClean: options.clean ?? true,
      remotes,
      branchNames,
      refs,
      changedPaths,
    },
  );
  if (options.changedPathsError !== undefined) git.changedPathsError = options.changedPathsError;
  if (options.fetchError !== undefined) git.fetchError = options.fetchError;
  if (options.branchNamesError !== undefined) git.branchNamesError = options.branchNamesError;
  if (options.remoteBranchShaError !== undefined) {
    git.remoteBranchShaError = options.remoteBranchShaError;
  }
  if (options.resolveRefError !== undefined) git.resolveRefError = options.resolveRefError;
  if (options.currentBranchError !== undefined) {
    git.currentBranchError = options.currentBranchError;
  }
  if (options.workingTreeCleanError !== undefined) {
    git.workingTreeCleanError = options.workingTreeCleanError;
  }
  if (options.remotesError !== undefined) git.remotesError = options.remotesError;
  if (options.fsReadError !== undefined) fs.readError = options.fsReadError;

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
      head: DOCS_BRANCH,
      base: baseBranch,
      title: "old title",
      body: "old body",
    });
    github.nextNumber = 5;
  }

  const deps: PrDeps = { fs, git, github };
  return { deps, fs, git, github };
}

describe("app/pr docs pull requests", () => {
  it("creates a docs pull request targeting main without checks, notes, or evidence", async () => {
    const { deps, fs, git, github } = setupDocs();
    const result = await openDocsPullRequest(deps, `${ROOT}/subdir`);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      action: "created",
      number: 1,
      url: `https://github.com/${REPOSITORY}/pull/1`,
      repository: REPOSITORY,
      remote: "origin",
      head: DOCS_BRANCH,
      base: "main",
      title: "Docs: update docs",
      commit: DOCS_HEAD,
      paths: ["docs/design/guide.md"],
      warnings: [],
    });
    assert.deepEqual(git.calls.fetchRemote, [{ cwd: ROOT, remote: "origin" }]);
    assert.deepEqual(git.calls.getChangedPaths, [
      { cwd: ROOT, fromRef: MAIN_BASE_REF, toRef: DOCS_HEAD },
    ]);
    assert.equal(git.calls.getDiff.length, 0);
    assert.equal(github.calls.findOpenPullRequest.length, 1);
    assert.deepEqual(github.calls.findOpenPullRequest[0]?.input, {
      repository: REPOSITORY,
      head: DOCS_BRANCH,
      base: "main",
    });
    assert.equal(github.calls.createPullRequest.length, 1);
    const created = github.calls.createPullRequest[0]?.input;
    assert.equal(created?.repository, REPOSITORY);
    assert.equal(created?.head, DOCS_BRANCH);
    assert.equal(created?.base, "main");
    assert.equal(created?.title, "Docs: update docs");
    const body = created?.body ?? "";
    assert.ok(body.includes("## Summary"));
    assert.match(body, /developer merges this pull request/i);
    assert.ok(body.includes("## Changed files"));
    assert.ok(body.includes("- `docs/design/guide.md`"));
    assert.equal(body.includes("## Approval impact"), false);
    assert.equal(github.calls.updatePullRequest.length, 0);
    assert.equal(fs.writeLog.length, 0);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("targets the active release branch from Git refs instead of state.releaseBranch", async () => {
    const release = setupDocs({
      releaseBranch: true,
      stateText: stateJson({ releaseBranch: null, activeStory: null }),
    });
    const releaseResult = await openDocsPullRequest(release.deps, ROOT);
    assert.equal(releaseResult.ok, true);
    if (!releaseResult.ok) return;
    assert.equal(releaseResult.base, RELEASE);
    assert.deepEqual(release.git.calls.getChangedPaths, [
      { cwd: ROOT, fromRef: RELEASE_BASE_REF, toRef: DOCS_HEAD },
    ]);
    assert.equal(release.github.calls.createPullRequest[0]?.input.base, RELEASE);

    const cachedOnly = setupDocs({
      stateText: stateJson({ releaseBranch: RELEASE, activeStory: null }),
    });
    const cachedResult = await openDocsPullRequest(cachedOnly.deps, ROOT);
    assert.equal(cachedResult.ok, true);
    if (!cachedResult.ok) return;
    assert.equal(cachedResult.base, "main");
    assert.deepEqual(cachedOnly.git.calls.getChangedPaths, [
      { cwd: ROOT, fromRef: MAIN_BASE_REF, toRef: DOCS_HEAD },
    ]);
  });

  it("updates the same open docs pull request on re-run with deterministic content", async () => {
    const { deps, github } = setupDocs();
    const first = await openDocsPullRequest(deps, ROOT);
    assert.equal(first.ok, true);
    const second = await openDocsPullRequest(deps, ROOT);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.action, "updated");
    assert.equal(second.number, 1);
    assert.equal(second.url, `https://github.com/${REPOSITORY}/pull/1`);
    assert.equal(github.calls.createPullRequest.length, 1);
    assert.equal(github.calls.updatePullRequest.length, 1);
    assert.equal(
      github.calls.createPullRequest[0]?.input.body,
      github.calls.updatePullRequest[0]?.input.body,
    );
    assert.equal(github.openPullRequests.length, 1);
  });

  it("updates an already open docs pull request found by lookup", async () => {
    const { deps, github } = setupDocs({ existingPr: true });
    const result = await openDocsPullRequest(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.action, "updated");
    assert.equal(result.number, 4);
    assert.equal(result.url, `https://github.com/${REPOSITORY}/pull/4`);
    assert.equal(github.calls.createPullRequest.length, 0);
    assert.equal(github.calls.updatePullRequest.length, 1);
    assert.equal(github.calls.updatePullRequest[0]?.input.number, 4);
    assert.equal(github.calls.updatePullRequest[0]?.input.title, "Docs: update docs");
    assert.equal(github.openPullRequests[0]?.body, github.calls.updatePullRequest[0]?.input.body);
  });

  it("warns when approval-locked planning documents are touched", async () => {
    const { deps, github } = setupDocs({
      changedPaths: [
        "docs/design/guide.md",
        "docs/requirements.md",
        "docs/architecture.md",
        "docs/backlog.md",
      ],
    });
    const result = await openDocsPullRequest(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.paths, [
      "docs/architecture.md",
      "docs/backlog.md",
      "docs/design/guide.md",
      "docs/requirements.md",
    ]);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0] ?? "", /approval-locked planning document/i);
    assert.ok((result.warnings[0] ?? "").includes("docs/requirements.md"));
    assert.ok((result.warnings[0] ?? "").includes("docs/architecture.md"));
    assert.equal((result.warnings[0] ?? "").includes("docs/backlog.md"), false);
    assert.match(result.warnings[0] ?? "", /stale/i);
    assert.ok((result.warnings[0] ?? "").includes("/loomcode:approve"));
    const body = github.calls.createPullRequest[0]?.input.body ?? "";
    assert.ok(body.includes("## Approval impact"));
    const impact = body.slice(body.indexOf("## Approval impact"));
    assert.ok(impact.includes("- `docs/requirements.md`"));
    assert.ok(impact.includes("- `docs/architecture.md`"));
    assert.equal(impact.includes("docs/backlog.md"), false);
    assert.ok(impact.includes("/loomcode:approve"));
  });

  it("does not warn when a docs pull request touches only docs/backlog.md", async () => {
    const { deps, github } = setupDocs({
      changedPaths: ["docs/design/guide.md", "docs/backlog.md"],
    });
    const result = await openDocsPullRequest(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.warnings, []);
    const body = github.calls.createPullRequest[0]?.input.body ?? "";
    assert.ok(body.includes("- `docs/backlog.md`"));
    assert.equal(body.includes("## Approval impact"), false);
    assert.equal(body.includes("/loomcode:approve"), false);
  });

  it("rejects non-docs paths and executable Markdown before calling GitHub", async () => {
    const cases: Array<[string[], RegExp]> = [
      [["src/app.ts"], /outside the docs-only allowlist|docs-only/i],
      [["commands/review.md"], /executable or prompt Markdown/i],
      [["skills/story/SKILL.md"], /executable or prompt Markdown/i],
      [["agents/reviewer.md"], /executable or prompt Markdown/i],
      [["docs/notes.txt"], /outside the docs-only allowlist|docs-only/i],
      [[], /no changed files/i],
      [["docs/design/guide.md", "src/app.ts"], /src\/app\.ts/],
    ];
    for (const [changedPaths, pattern] of cases) {
      const { deps, fs, git, github } = setupDocs({ changedPaths });
      const result = await openDocsPullRequest(deps, ROOT);
      assert.equal(result.ok, false, `${JSON.stringify(changedPaths)} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, result.message);
      assert.equal(github.calls.findOpenPullRequest.length, 0);
      assert.equal(github.calls.createPullRequest.length, 0);
      assert.equal(fs.writeLog.length, 0);
      assert.equal(git.calls.pushBranch.length, 0);
    }

    const queryFailure = setupDocs({ changedPathsError: "diff names boom" });
    const queryResult = await openDocsPullRequest(queryFailure.deps, ROOT);
    assert.equal(queryResult.ok, false);
    if (!queryResult.ok) {
      assert.match(queryResult.message, /changed paths/i);
      assert.match(queryResult.message, /diff names boom/);
    }
    assert.equal(queryFailure.github.calls.findOpenPullRequest.length, 0);
  });

  it("requires the remote docs branch tip to match HEAD before calling GitHub", async () => {
    const missing = setupDocs({ missingRemoteBranch: true });
    const missingResult = await openDocsPullRequest(missing.deps, ROOT);
    assert.equal(missingResult.ok, false);
    if (!missingResult.ok) {
      assert.match(missingResult.message, /does not exist/i);
      assert.match(missingResult.message, /loomcode push/);
    }
    assert.equal(missing.github.calls.findOpenPullRequest.length, 0);

    const stale = setupDocs({
      refs: { [`refs/remotes/origin/${DOCS_BRANCH}`]: "4".repeat(40) },
    });
    const staleResult = await openDocsPullRequest(stale.deps, ROOT);
    assert.equal(staleResult.ok, false);
    if (!staleResult.ok) {
      assert.match(staleResult.message, /not the current commit/i);
      assert.match(staleResult.message, /loomcode push/);
    }
    assert.equal(stale.github.calls.findOpenPullRequest.length, 0);

    const error = setupDocs({ remoteBranchShaError: "ls-remote boom" });
    const errorResult = await openDocsPullRequest(error.deps, ROOT);
    assert.equal(errorResult.ok, false);
    if (!errorResult.ok) assert.match(errorResult.message, /ls-remote boom/);
    assert.equal(error.github.calls.findOpenPullRequest.length, 0);
  });

  it("enforces no story, docs branch, clean tree, HEAD, config, remote, fetch, base, and state gates", async () => {
    const noRepoFs = new InMemoryFs();
    const noRepoGit = new InMemoryGit(null, []);
    const noRepo = await openDocsPullRequest(
      { fs: noRepoFs, git: noRepoGit, github: new InMemoryGitHub() },
      ROOT,
    );
    assert.equal(noRepo.ok, false);
    if (!noRepo.ok) assert.match(noRepo.message, /Not a Git repository/);

    const cases: Array<[string, DocsSetupOptions, RegExp]> = [
      ["active story", { stateText: stateJson() }, /already in progress/i],
      [
        "incomplete release run",
        {
          stateText: stateJson({
            activeStory: null,
            releaseRun: { status: "in-progress" },
          }),
        },
        /incomplete release run/i,
      ],
      ["wrong branch", { branch: "main" }, /not a docs\/\* branch/i],
      ["detached HEAD", { branch: null }, /detached HEAD/i],
      ["dirty tree", { clean: false }, /uncommitted changes/i],
      ["missing HEAD", { missingHead: true }, /HEAD/i],
      ["missing config", { configText: null }, /loomcode\.config\.json/],
      ["invalid config", { configText: "{" }, /invalid loomcode\.config\.json/i],
      ["invalid state", { stateText: "{not json" }, /state\.json/i],
      ["state directory is a file", { stateDirKind: "file" }, /\.loomcode|directory/i],
      ["no remote", { remotes: [] }, /No GitHub remote found/],
      [
        "multiple remotes",
        {
          remotes: [
            { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
            {
              name: "upstream",
              fetchUrls: ["https://github.com/acme/other.git"],
              pushUrls: ["https://github.com/acme/other.git"],
            },
          ],
        },
        /Multiple GitHub remotes/,
      ],
      ["fetch failure", { fetchError: "fetch boom" }, /Failed to fetch origin.*fetch boom/i],
      ["branch listing failure", { branchNamesError: "branches boom" }, /branches boom/],
      [
        "multiple release branches",
        { branchNames: ["main", RELEASE, "release/v0.2.0", DOCS_BRANCH] },
        /Multiple release branches/i,
      ],
      ["missing base ref", { missingBaseRef: true }, /Base branch 'main'.*does not exist/i],
      ["resolve failure", { resolveRefError: "resolve boom" }, /resolve boom/],
      ["branch read failure", { currentBranchError: "branch read boom" }, /branch read boom/],
      ["clean read failure", { workingTreeCleanError: "clean read boom" }, /clean read boom/],
      ["remotes read failure", { remotesError: "remotes read boom" }, /remotes read boom/],
      ["state read failure", { fsReadError: "state read boom" }, /state read boom/],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, github, git } = setupDocs(options);
      const result = await openDocsPullRequest(deps, ROOT);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(github.calls.findOpenPullRequest.length, 0, `${label} must not call GitHub`);
      assert.equal(git.calls.pushBranch.length, 0, `${label} must not push`);
    }
  });

  it("fails closed on GitHub lookup, create, and update errors", async () => {
    const lookup = setupDocs({ findError: "gh pr list failed: network down" });
    const lookupResult = await openDocsPullRequest(lookup.deps, ROOT);
    assert.equal(lookupResult.ok, false);
    if (!lookupResult.ok) assert.match(lookupResult.message, /network down/);
    assert.equal(lookup.github.calls.createPullRequest.length, 0);
    assert.equal(lookup.github.calls.updatePullRequest.length, 0);

    const create = setupDocs({ createError: "gh pr create failed: permission denied" });
    const createResult = await openDocsPullRequest(create.deps, ROOT);
    assert.equal(createResult.ok, false);
    if (!createResult.ok) assert.match(createResult.message, /permission denied/);
    assert.equal(create.github.calls.updatePullRequest.length, 0);

    const update = setupDocs({ existingPr: true, updateError: "gh pr edit 4 failed: locked" });
    const updateResult = await openDocsPullRequest(update.deps, ROOT);
    assert.equal(updateResult.ok, false);
    if (!updateResult.ok) assert.match(updateResult.message, /locked/);
    assert.equal(update.github.calls.createPullRequest.length, 0);
    assert.equal(update.github.openPullRequests.length, 1);
  });
});
