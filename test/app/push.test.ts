import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pushBranch, type PushDeps } from "../../src/app/push.ts";
import {
  APPROVAL_FILE,
  APPROVAL_TARGETS,
  createApprovalRecord,
  serializeApprovalRecord,
  type ApprovalTarget,
} from "../../src/core/approval.ts";
import { InMemoryFs, InMemoryGit } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const BRANCH = "task/8-pre-push-secret-scan-loomcode-push";
const RELEASE = "release/v0.1.0";
const GITHUB_REMOTE = "https://github.com/acme/loomcode.git";

function configJson(secretScan = true): string {
  return `${JSON.stringify(
    {
      checks: [{ name: "test", kind: "test", command: "npm test" }],
      coverageTarget: 90,
      secretScan,
      versionFiles: [],
      initialVersion: "v0.1.0",
    },
    null,
    2,
  )}\n`;
}

function stateJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      releaseBranch: RELEASE,
      activeStory: {
        id: 8,
        title: "Pre-push secret scan",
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

interface SetupOptions {
  configText?: string | null;
  stateText?: string | null;
  branch?: string | null;
  clean?: boolean;
  remotes?: Array<{ name: string; url: string }>;
  diff?: string;
  diffError?: string;
  pushError?: string;
  approval?: boolean | "stale";
}

const APPROVAL_CONTENTS = {
  "docs/requirements.md": "# Requirements\n",
  "docs/architecture.md": "# Architecture\n",
} as const;

function approvalFor(configText: string): string {
  const contents: Record<ApprovalTarget, string> = {
    ...APPROVAL_CONTENTS,
    "loomcode.config.json": configText,
  };
  return serializeApprovalRecord(createApprovalRecord(contents));
}

function setup(options: SetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  const configText = options.configText === undefined ? configJson() : options.configText;
  if (configText !== null) {
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);
  }
  if (options.approval !== undefined) {
    for (const target of APPROVAL_TARGETS) {
      if (target !== "loomcode.config.json") {
        fs.seedFile(`${ROOT}/${target}`, APPROVAL_CONTENTS[target]);
      }
    }
    const approvedConfig = options.approval === "stale" ? configJson(true) : configText;
    if (approvedConfig !== null) {
      fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(approvedConfig));
    }
  }
  if (options.stateText !== null) {
    fs.seedFile(`${ROOT}/.loomcode/state.json`, options.stateText ?? stateJson());
  }
  const remotes = (options.remotes ?? [{ name: "origin", url: GITHUB_REMOTE }]).map((remote) => ({
    name: remote.name,
    fetchUrls: [remote.url],
    pushUrls: [remote.url],
  }));
  const git = new InMemoryGit(
    ROOT,
    remotes.map((remote) => remote.fetchUrls[0] ?? ""),
    {
      currentBranch: options.branch === undefined ? BRANCH : options.branch,
      workingTreeClean: options.clean ?? true,
      remotes,
      ...(options.approval === undefined
        ? {}
        : { trackedFiles: [...APPROVAL_TARGETS, APPROVAL_FILE] }),
    },
  );
  git.setDiff(`refs/heads/${RELEASE}`, `refs/heads/${BRANCH}`, options.diff ?? "");
  if (options.diffError !== undefined) {
    git.diffError = options.diffError;
  }
  if (options.pushError !== undefined) {
    git.pushError = options.pushError;
  }
  const deps: PushDeps = { fs, git };
  return { deps, fs, git };
}

function token(prefix: string, length: number): string {
  const chars = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0iL3oR6X9u";
  const repeated = chars.repeat(Math.ceil(length / chars.length)).slice(0, length);
  return `${prefix}${repeated}`;
}

function addedDiff(path: string, lines: string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    "",
  ].join("\n");
}

describe("app/push", () => {
  it("scans the added lines and pushes a clean branch", async () => {
    const { deps, git } = setup({ diff: addedDiff("src/app.ts", ["const ok = true;"]) });
    const result = await pushBranch(deps, "/repo/subdir");
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      remote: "origin",
      branch: BRANCH,
      scan: "enabled",
    });
    assert.deepEqual(git.calls.getDiff, [
      { cwd: ROOT, fromRef: `refs/heads/${RELEASE}`, toRef: `refs/heads/${BRANCH}` },
    ]);
    assert.deepEqual(git.calls.pushBranch, [{ cwd: ROOT, remote: "origin", branch: BRANCH }]);
    assert.equal(git.calls.commitFile.length, 0);
  });

  it("blocks the push when an added line contains a secret and never echoes it", async () => {
    const secret = token("ghp_", 36);
    const { deps, git } = setup({
      diff: addedDiff("src/config.ts", ["const clean = 1;", `const token = "${secret}";`]),
    });
    const result = await pushBranch(deps, ROOT);
    assert.equal(result.ok, false);
    assert.equal(git.calls.pushBranch.length, 0);
    assert.ok(!result.ok);
    if (!result.ok) {
      assert.deepEqual(result.findings, [{ ruleId: "github-pat", path: "src/config.ts", line: 2 }]);
      assert.match(result.message, /Push blocked/);
      assert.match(result.message, /github-pat src\/config\.ts:2/);
      assert.equal(JSON.stringify(result).includes(secret), false);
      assert.equal(JSON.stringify(result).includes("const token"), false);
    }
  });

  it("skips scanning and pushes directly when secretScan is disabled and approved", async () => {
    const secret = token("ghp_", 36);
    const { deps, git } = setup({
      configText: configJson(false),
      approval: true,
      diff: addedDiff("src/config.ts", [`token = ${secret}`]),
    });
    const result = await pushBranch(deps, ROOT);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      remote: "origin",
      branch: BRANCH,
      scan: "disabled",
    });
    assert.equal(git.calls.getDiff.length, 0);
    assert.equal(git.calls.pushBranch.length, 1);
  });

  it("rejects secretScan disabled when approval is missing, stale, or uncommitted", async () => {
    const secret = token("ghp_", 36);
    const missing = setup({
      configText: configJson(false),
      diff: addedDiff("src/config.ts", [`token = ${secret}`]),
    });
    const missingResult = await pushBranch(missing.deps, ROOT);
    assert.equal(missingResult.ok, false);
    assert.match(missingResult.ok ? "" : missingResult.message, /approval is draft/i);
    assert.equal(missing.git.calls.pushBranch.length, 0);

    const stale = setup({ configText: configJson(false), approval: "stale" });
    const staleResult = await pushBranch(stale.deps, ROOT);
    assert.equal(staleResult.ok, false);
    assert.match(staleResult.ok ? "" : staleResult.message, /approval is stale/i);
    assert.equal(stale.git.calls.pushBranch.length, 0);

    const uncommitted = setup({ configText: configJson(false), approval: true });
    uncommitted.git.dirtyFiles.add("loomcode.config.json");
    const uncommittedResult = await pushBranch(uncommitted.deps, ROOT);
    assert.equal(uncommittedResult.ok, false);
    assert.match(uncommittedResult.ok ? "" : uncommittedResult.message, /not committed/i);
    assert.equal(uncommitted.git.calls.pushBranch.length, 0);
  });

  it("allows a disabled scan without a recorded release branch", async () => {
    const { deps, git } = setup({
      configText: configJson(false),
      approval: true,
      stateText: stateJson({ releaseBranch: null }),
    });
    const result = await pushBranch(deps, ROOT);
    assert.equal(result.ok, true);
    assert.equal(git.calls.getDiff.length, 0);
    assert.equal(git.calls.pushBranch.length, 1);
  });

  it("fails closed when no release branch is recorded for an enabled scan", async () => {
    const { deps, git } = setup({ stateText: stateJson({ releaseBranch: null }) });
    const result = await pushBranch(deps, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /no release branch/i);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("rejects an incomplete release run", async () => {
    const { deps, git } = setup({
      stateText: stateJson({ releaseRun: { status: "in-progress" } }),
    });
    const result = await pushBranch(deps, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /incomplete release run/i);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("escapes control characters in reported paths", async () => {
    const secret = token("ghp_", 36);
    const diff = [
      'diff --git "a/src/evil\\nPush blocked: fake.ts" "b/src/evil\\nPush blocked: fake.ts"',
      '+++ "b/src/evil\\nPush blocked: fake.ts"',
      "@@ -0,0 +1 @@",
      `+token = ${secret}`,
      "",
    ].join("\n");
    const { deps } = setup({ diff });
    const result = await pushBranch(deps, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /src\/evil\\nPush blocked: fake\.ts:1/);
      assert.equal(result.message.split("\n").length, 1);
    }
  });

  it("fails closed when the diff or push fails", async () => {
    const diffFailure = setup({ diffError: "git diff failed: bad revision" });
    const diffResult = await pushBranch(diffFailure.deps, ROOT);
    assert.equal(diffResult.ok, false);
    assert.match(diffResult.ok ? "" : diffResult.message, /Cannot scan the branch diff/);
    assert.equal(diffFailure.git.calls.pushBranch.length, 0);

    const pushFailure = setup({ pushError: "remote rejected" });
    const pushResult = await pushBranch(pushFailure.deps, ROOT);
    assert.equal(pushResult.ok, false);
    assert.match(pushResult.ok ? "" : pushResult.message, /git push.*remote rejected/);
  });

  it("enforces the active story, branch, clean tree, config and remote gates", async () => {
    const noStory = setup({ stateText: stateJson({ activeStory: null }) });
    const noStoryResult = await pushBranch(noStory.deps, ROOT);
    assert.equal(noStoryResult.ok, false);
    assert.match(noStoryResult.ok ? "" : noStoryResult.message, /No active story/i);

    const wrongBranch = setup({ branch: "main" });
    const wrongResult = await pushBranch(wrongBranch.deps, ROOT);
    assert.equal(wrongResult.ok, false);
    assert.match(wrongResult.ok ? "" : wrongResult.message, /not the active story branch/);

    const detached = setup({ branch: null });
    const detachedResult = await pushBranch(detached.deps, ROOT);
    assert.equal(detachedResult.ok, false);
    assert.match(detachedResult.ok ? "" : detachedResult.message, /detached HEAD/);

    const dirty = setup({ clean: false });
    const dirtyResult = await pushBranch(dirty.deps, ROOT);
    assert.equal(dirtyResult.ok, false);
    assert.match(dirtyResult.ok ? "" : dirtyResult.message, /uncommitted changes/);

    const missingConfig = setup({ configText: null });
    const configResult = await pushBranch(missingConfig.deps, ROOT);
    assert.equal(configResult.ok, false);
    assert.match(configResult.ok ? "" : configResult.message, /loomcode\.config\.json/);

    const noRemote = setup({ remotes: [] });
    const remoteResult = await pushBranch(noRemote.deps, ROOT);
    assert.equal(remoteResult.ok, false);
    assert.match(
      remoteResult.ok ? "" : remoteResult.message,
      /No GitHub remote found|GitHub remote/,
    );

    for (const target of [noStory, wrongBranch, detached, dirty, missingConfig, noRemote]) {
      assert.equal(target.git.calls.pushBranch.length, 0);
    }
  });

  it("fails closed outside a Git repository", async () => {
    const fs = new InMemoryFs();
    const git = new InMemoryGit(null, []);
    const result = await pushBranch({ fs, git }, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /Not a Git repository/);
  });

  it("allows greenfield Walking Skeleton check provisioning when approved baseline had secretScan disabled", async () => {
    const baseConfig = `${JSON.stringify(
      {
        checks: [],
        coverageTarget: 90,
        secretScan: false,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;
    const populatedConfig = configJson(false);
    const { deps, fs, git } = setup({ configText: populatedConfig, approval: true });
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(baseConfig));
    git.setFileAtRef(`refs/heads/${RELEASE}`, "loomcode.config.json", baseConfig);

    const result = await pushBranch(deps, ROOT);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      remote: "origin",
      branch: BRANCH,
      scan: "disabled",
    });
    assert.equal(git.calls.pushBranch.length, 1);
  });

  it("rejects greenfield exception when baseline had secretScan enabled, non-empty checks, extra drift, dirty targets, or read errors", async () => {
    const emptyTrue = `${JSON.stringify(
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
    const emptyFalse = `${JSON.stringify(
      {
        checks: [],
        coverageTarget: 90,
        secretScan: false,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;
    const nonEmptyFalse = `${JSON.stringify(
      {
        checks: [{ name: "old", kind: "test", command: "old test" }],
        coverageTarget: 90,
        secretScan: false,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;
    const populatedChangedCoverage = `${JSON.stringify(
      {
        checks: [{ name: "test", kind: "test", command: "npm test" }],
        coverageTarget: 50,
        secretScan: false,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;

    const trueBaseline = setup({ configText: configJson(false), approval: true });
    trueBaseline.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(emptyTrue));
    trueBaseline.git.setFileAtRef(`refs/heads/${RELEASE}`, "loomcode.config.json", emptyTrue);
    const trueResult = await pushBranch(trueBaseline.deps, ROOT);
    assert.equal(trueResult.ok, false);
    assert.match(trueResult.ok ? "" : trueResult.message, /approval is stale/i);

    const nonEmptyBaseline = setup({ configText: configJson(false), approval: true });
    nonEmptyBaseline.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(nonEmptyFalse));
    nonEmptyBaseline.git.setFileAtRef(
      `refs/heads/${RELEASE}`,
      "loomcode.config.json",
      nonEmptyFalse,
    );
    const nonEmptyResult = await pushBranch(nonEmptyBaseline.deps, ROOT);
    assert.equal(nonEmptyResult.ok, false);
    assert.match(nonEmptyResult.ok ? "" : nonEmptyResult.message, /approval is stale/i);

    const coverageChanged = setup({ configText: populatedChangedCoverage, approval: true });
    coverageChanged.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(emptyFalse));
    coverageChanged.git.setFileAtRef(`refs/heads/${RELEASE}`, "loomcode.config.json", emptyFalse);
    const coverageResult = await pushBranch(coverageChanged.deps, ROOT);
    assert.equal(coverageResult.ok, false);
    assert.match(coverageResult.ok ? "" : coverageResult.message, /approval is stale/i);

    const docDrifted = setup({ configText: configJson(false), approval: true });
    docDrifted.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(emptyFalse));
    docDrifted.fs.seedFile(`${ROOT}/docs/requirements.md`, "# Changed\n");
    docDrifted.git.setFileAtRef(`refs/heads/${RELEASE}`, "loomcode.config.json", emptyFalse);
    const docResult = await pushBranch(docDrifted.deps, ROOT);
    assert.equal(docResult.ok, false);
    assert.match(docResult.ok ? "" : docResult.message, /approval is stale/i);

    const dirtyTarget = setup({ configText: configJson(false), approval: true });
    dirtyTarget.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(emptyFalse));
    dirtyTarget.git.setFileAtRef(`refs/heads/${RELEASE}`, "loomcode.config.json", emptyFalse);
    dirtyTarget.git.dirtyFiles.add("loomcode.config.json");
    const dirtyResult = await pushBranch(dirtyTarget.deps, ROOT);
    assert.equal(dirtyResult.ok, false);
    assert.match(dirtyResult.ok ? "" : dirtyResult.message, /not committed/i);

    const readFail = setup({ configText: configJson(false), approval: true });
    readFail.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(emptyFalse));
    readFail.git.readFileAtRefError = "cat-file failed";
    const readFailResult = await pushBranch(readFail.deps, ROOT);
    assert.equal(readFailResult.ok, false);
    assert.match(readFailResult.ok ? "" : readFailResult.message, /cat-file failed/);
  });
});

const DOCS_BRANCH = "docs/update-docs";
const DOCS_HEAD = "5".repeat(40);
const MAIN_BASE_REF = "refs/remotes/origin/main";
const RELEASE_BASE_REF = `refs/remotes/origin/${RELEASE}`;

interface DocsSetupOptions {
  configText?: string | null;
  stateText?: string | null;
  branch?: string | null;
  clean?: boolean;
  remotes?: Array<{ name: string; url: string }>;
  branchNames?: string[];
  releaseBranch?: boolean;
  refs?: Record<string, string>;
  diff?: string;
  diffError?: string;
  pushError?: string;
  fetchError?: string;
  branchNamesError?: string;
  approval?: boolean | "stale";
  driftPlanningDoc?: boolean;
}

function setupDocs(options: DocsSetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  const configText = options.configText === undefined ? configJson() : options.configText;
  if (configText !== null) {
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);
  }
  if (options.approval !== undefined) {
    for (const target of APPROVAL_TARGETS) {
      if (target !== "loomcode.config.json") {
        fs.seedFile(`${ROOT}/${target}`, APPROVAL_CONTENTS[target]);
      }
    }
    const approvedConfig = options.approval === "stale" ? configJson(true) : configText;
    if (approvedConfig !== null) {
      fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, approvalFor(approvedConfig));
    }
    if (options.driftPlanningDoc === true) {
      fs.seedFile(`${ROOT}/docs/requirements.md`, "# Changed requirements\n");
    }
  }
  const stateText =
    options.stateText === undefined
      ? stateJson({ releaseBranch: null, activeStory: null })
      : options.stateText;
  if (stateText !== null) {
    fs.seedFile(`${ROOT}/.loomcode/state.json`, stateText);
  }
  const remotes = (options.remotes ?? [{ name: "origin", url: GITHUB_REMOTE }]).map((remote) => ({
    name: remote.name,
    fetchUrls: [remote.url],
    pushUrls: [remote.url],
  }));
  const branchNames =
    options.branchNames ??
    (options.releaseBranch === true ? ["main", RELEASE, DOCS_BRANCH] : ["main", DOCS_BRANCH]);
  const refs: Record<string, string> = {
    HEAD: DOCS_HEAD,
    [MAIN_BASE_REF]: "6".repeat(40),
    ...(options.releaseBranch === true ? { [RELEASE_BASE_REF]: "7".repeat(40) } : {}),
    ...(options.refs ?? {}),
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
      ...(options.approval === undefined
        ? {}
        : { trackedFiles: [...APPROVAL_TARGETS, APPROVAL_FILE] }),
    },
  );
  const baseRef = options.releaseBranch === true ? RELEASE_BASE_REF : MAIN_BASE_REF;
  git.setDiff(baseRef, `refs/heads/${DOCS_BRANCH}`, options.diff ?? "");
  if (options.diffError !== undefined) git.diffError = options.diffError;
  if (options.pushError !== undefined) git.pushError = options.pushError;
  if (options.fetchError !== undefined) git.fetchError = options.fetchError;
  if (options.branchNamesError !== undefined) git.branchNamesError = options.branchNamesError;
  const deps: PushDeps = { fs, git };
  return { deps, fs, git };
}

describe("app/push docs branches", () => {
  it("scans relative to main and pushes a docs branch when no story is in progress", async () => {
    const { deps, git } = setupDocs({
      diff: addedDiff("docs/design/guide.md", ["# Guide"]),
    });
    const result = await pushBranch(deps, `${ROOT}/subdir`);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      remote: "origin",
      branch: DOCS_BRANCH,
      scan: "enabled",
    });
    assert.deepEqual(git.calls.fetchRemote, [{ cwd: ROOT, remote: "origin" }]);
    assert.deepEqual(git.calls.getDiff, [
      { cwd: ROOT, fromRef: MAIN_BASE_REF, toRef: `refs/heads/${DOCS_BRANCH}` },
    ]);
    assert.deepEqual(git.calls.pushBranch, [{ cwd: ROOT, remote: "origin", branch: DOCS_BRANCH }]);
    assert.equal(git.calls.commitFile.length, 0);
  });

  it("uses the active release branch from Git refs instead of state.releaseBranch", async () => {
    const release = setupDocs({
      releaseBranch: true,
      stateText: stateJson({ releaseBranch: null, activeStory: null }),
      diff: addedDiff("docs/design/guide.md", ["# Guide"]),
    });
    const releaseResult = await pushBranch(release.deps, ROOT);
    assert.equal(releaseResult.ok, true);
    assert.deepEqual(release.git.calls.getDiff, [
      { cwd: ROOT, fromRef: RELEASE_BASE_REF, toRef: `refs/heads/${DOCS_BRANCH}` },
    ]);
    assert.deepEqual(release.git.calls.pushBranch, [
      { cwd: ROOT, remote: "origin", branch: DOCS_BRANCH },
    ]);

    const cachedOnly = setupDocs({
      stateText: stateJson({ releaseBranch: RELEASE, activeStory: null }),
      diff: addedDiff("docs/design/guide.md", ["# Guide"]),
    });
    const cachedResult = await pushBranch(cachedOnly.deps, ROOT);
    assert.equal(cachedResult.ok, true);
    assert.deepEqual(cachedOnly.git.calls.getDiff, [
      { cwd: ROOT, fromRef: MAIN_BASE_REF, toRef: `refs/heads/${DOCS_BRANCH}` },
    ]);
  });

  it("fails closed when multiple release branches exist", async () => {
    const { deps, git } = setupDocs({
      branchNames: ["main", "release/v0.1.0", "release/v0.2.0", DOCS_BRANCH],
    });
    const result = await pushBranch(deps, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /Multiple release branches/i);
    assert.equal(git.calls.getDiff.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("blocks the docs push when an added line contains a secret and never echoes it", async () => {
    const secret = token("ghp_", 36);
    const { deps, git } = setupDocs({
      diff: addedDiff("docs/design/guide.md", ["# Guide", `token = ${secret}`]),
    });
    const result = await pushBranch(deps, ROOT);
    assert.equal(result.ok, false);
    assert.equal(git.calls.pushBranch.length, 0);
    if (!result.ok) {
      assert.deepEqual(result.findings, [
        { ruleId: "github-pat", path: "docs/design/guide.md", line: 2 },
      ]);
      assert.match(result.message, /Push blocked/);
      assert.match(result.message, /github-pat docs\/design\/guide\.md:2/);
      assert.equal(JSON.stringify(result).includes(secret), false);
    }
  });

  it("skips scanning when secretScan is disabled and approval is approved", async () => {
    const secret = token("ghp_", 36);
    const { deps, git } = setupDocs({
      configText: configJson(false),
      approval: true,
      diff: addedDiff("docs/design/guide.md", [`token = ${secret}`]),
    });
    const result = await pushBranch(deps, ROOT);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      remote: "origin",
      branch: DOCS_BRANCH,
      scan: "disabled",
    });
    assert.equal(git.calls.getDiff.length, 0);
    assert.equal(git.calls.pushBranch.length, 1);
  });

  it("allows docs pushes with secretScan disabled when only docs/backlog.md changed", async () => {
    const { fs, deps, git } = setupDocs({ configText: configJson(false), approval: true });
    fs.seedFile(`${ROOT}/docs/backlog.md`, "# Backlog changed\n");
    const result = await pushBranch(deps, ROOT);
    assert.deepEqual(result, {
      ok: true,
      root: ROOT,
      remote: "origin",
      branch: DOCS_BRANCH,
      scan: "disabled",
    });
    assert.equal(git.calls.pushBranch.length, 1);
  });

  it("rejects docs pushes with secretScan disabled when approval is missing, stale, or planning docs drifted", async () => {
    const missing = setupDocs({ configText: configJson(false) });
    const missingResult = await pushBranch(missing.deps, ROOT);
    assert.equal(missingResult.ok, false);
    assert.match(missingResult.ok ? "" : missingResult.message, /approval is draft/i);
    assert.equal(missing.git.calls.pushBranch.length, 0);

    const stale = setupDocs({ configText: configJson(false), approval: "stale" });
    const staleResult = await pushBranch(stale.deps, ROOT);
    assert.equal(staleResult.ok, false);
    assert.match(staleResult.ok ? "" : staleResult.message, /approval is stale/i);
    assert.equal(stale.git.calls.pushBranch.length, 0);

    const drifted = setupDocs({
      configText: configJson(false),
      approval: true,
      driftPlanningDoc: true,
    });
    const driftedResult = await pushBranch(drifted.deps, ROOT);
    assert.equal(driftedResult.ok, false);
    assert.match(driftedResult.ok ? "" : driftedResult.message, /approval is stale/i);
    assert.match(driftedResult.ok ? "" : driftedResult.message, /docs\/requirements\.md/);
    assert.equal(drifted.git.calls.pushBranch.length, 0);
  });

  it("enforces no active story, docs branch, clean tree, HEAD, config, remote, fetch, base and branch listing gates", async () => {
    const mainBranch = setupDocs({ branch: "main" });
    const mainResult = await pushBranch(mainBranch.deps, ROOT);
    assert.equal(mainResult.ok, false);
    if (!mainResult.ok) {
      assert.match(mainResult.message, /No active story/i);
      assert.match(mainResult.message, /docs\/\*/);
    }
    assert.equal(mainBranch.git.calls.pushBranch.length, 0);

    const taskBranch = setupDocs({ branch: BRANCH });
    const taskResult = await pushBranch(taskBranch.deps, ROOT);
    assert.equal(taskResult.ok, false);
    if (!taskResult.ok) {
      assert.match(taskResult.message, /No active story/i);
      assert.match(taskResult.message, /docs\/\*/);
    }

    const activeStory = setupDocs({ stateText: stateJson() });
    const activeResult = await pushBranch(activeStory.deps, ROOT);
    assert.equal(activeResult.ok, false);
    assert.match(activeResult.ok ? "" : activeResult.message, /not the active story branch/);

    const incompleteRelease = setupDocs({
      stateText: stateJson({ activeStory: null, releaseRun: { status: "in-progress" } }),
    });
    const incompleteResult = await pushBranch(incompleteRelease.deps, ROOT);
    assert.equal(incompleteResult.ok, false);
    assert.match(incompleteResult.ok ? "" : incompleteResult.message, /incomplete release run/i);

    const dirty = setupDocs({ clean: false });
    const dirtyResult = await pushBranch(dirty.deps, ROOT);
    assert.equal(dirtyResult.ok, false);
    assert.match(dirtyResult.ok ? "" : dirtyResult.message, /uncommitted changes/);

    const detached = setupDocs({ branch: null });
    const detachedResult = await pushBranch(detached.deps, ROOT);
    assert.equal(detachedResult.ok, false);
    assert.match(detachedResult.ok ? "" : detachedResult.message, /detached HEAD/);

    const noHead = setupDocs();
    noHead.git.refs.delete("HEAD");
    const noHeadResult = await pushBranch(noHead.deps, ROOT);
    assert.equal(noHeadResult.ok, false);
    assert.match(noHeadResult.ok ? "" : noHeadResult.message, /HEAD/);

    const missingConfig = setupDocs({ configText: null });
    const configResult = await pushBranch(missingConfig.deps, ROOT);
    assert.equal(configResult.ok, false);
    assert.match(configResult.ok ? "" : configResult.message, /loomcode\.config\.json/);

    const noRemote = setupDocs({ remotes: [] });
    const remoteResult = await pushBranch(noRemote.deps, ROOT);
    assert.equal(remoteResult.ok, false);
    assert.match(remoteResult.ok ? "" : remoteResult.message, /No GitHub remote found/);

    const fetchFailure = setupDocs({ fetchError: "could not read from remote" });
    const fetchResult = await pushBranch(fetchFailure.deps, ROOT);
    assert.equal(fetchResult.ok, false);
    if (!fetchResult.ok) {
      assert.match(fetchResult.message, /Failed to fetch origin/i);
      assert.match(fetchResult.message, /could not read from remote/);
    }

    const branchListFailure = setupDocs({ branchNamesError: "branch list boom" });
    const branchListResult = await pushBranch(branchListFailure.deps, ROOT);
    assert.equal(branchListResult.ok, false);
    assert.match(branchListResult.ok ? "" : branchListResult.message, /branch list boom/);

    const missingBase = setupDocs();
    missingBase.git.refs.delete(MAIN_BASE_REF);
    const missingBaseResult = await pushBranch(missingBase.deps, ROOT);
    assert.equal(missingBaseResult.ok, false);
    if (!missingBaseResult.ok) {
      assert.match(missingBaseResult.message, /Base branch 'main'/i);
      assert.match(missingBaseResult.message, /does not exist/i);
    }

    const resolveFailure = setupDocs();
    resolveFailure.git.resolveRefError = "resolve boom";
    const resolveResult = await pushBranch(resolveFailure.deps, ROOT);
    assert.equal(resolveResult.ok, false);
    assert.match(resolveResult.ok ? "" : resolveResult.message, /resolve boom/);

    const branchReadFailure = setupDocs();
    branchReadFailure.git.currentBranchError = "branch read boom";
    const branchReadResult = await pushBranch(branchReadFailure.deps, ROOT);
    assert.equal(branchReadResult.ok, false);
    assert.match(branchReadResult.ok ? "" : branchReadResult.message, /branch read boom/);

    const cleanReadFailure = setupDocs();
    cleanReadFailure.git.workingTreeCleanError = "clean read boom";
    const cleanReadResult = await pushBranch(cleanReadFailure.deps, ROOT);
    assert.equal(cleanReadResult.ok, false);
    assert.match(cleanReadResult.ok ? "" : cleanReadResult.message, /clean read boom/);

    const remotesReadFailure = setupDocs();
    remotesReadFailure.git.remotesError = "remotes read boom";
    const remotesReadResult = await pushBranch(remotesReadFailure.deps, ROOT);
    assert.equal(remotesReadResult.ok, false);
    assert.match(remotesReadResult.ok ? "" : remotesReadResult.message, /remotes read boom/);

    const invalidState = setupDocs({ stateText: "{not json" });
    const invalidStateResult = await pushBranch(invalidState.deps, ROOT);
    assert.equal(invalidStateResult.ok, false);
    assert.match(invalidStateResult.ok ? "" : invalidStateResult.message, /state\.json/i);

    const stateReadFailure = setupDocs();
    stateReadFailure.fs.readError = "state read boom";
    const stateReadResult = await pushBranch(stateReadFailure.deps, ROOT);
    assert.equal(stateReadResult.ok, false);
    if (!stateReadResult.ok) {
      assert.match(stateReadResult.message, /Cannot read \.loomcode\/state\.json/);
      assert.match(stateReadResult.message, /state read boom/);
    }

    for (const target of [
      mainBranch,
      taskBranch,
      activeStory,
      incompleteRelease,
      dirty,
      detached,
      noHead,
      missingConfig,
      noRemote,
      fetchFailure,
      branchListFailure,
      missingBase,
      resolveFailure,
      branchReadFailure,
      cleanReadFailure,
      remotesReadFailure,
      invalidState,
      stateReadFailure,
    ]) {
      assert.equal(target.git.calls.pushBranch.length, 0);
    }
  });

  it("fails closed when the docs diff or push fails", async () => {
    const diffFailure = setupDocs({ diffError: "git diff failed: bad revision" });
    const diffResult = await pushBranch(diffFailure.deps, ROOT);
    assert.equal(diffResult.ok, false);
    assert.match(diffResult.ok ? "" : diffResult.message, /Cannot scan the branch diff/);
    assert.equal(diffFailure.git.calls.pushBranch.length, 0);

    const pushFailure = setupDocs({ pushError: "remote rejected" });
    const pushResult = await pushBranch(pushFailure.deps, ROOT);
    assert.equal(pushResult.ok, false);
    assert.match(
      pushResult.ok ? "" : pushResult.message,
      /git push origin docs\/update-docs.*remote rejected/,
    );
  });

  it("fails closed outside a Git repository on the docs route", async () => {
    const fs = new InMemoryFs();
    fs.seedDir(ROOT);
    const git = new InMemoryGit(null, []);
    const result = await pushBranch({ fs, git }, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /Not a Git repository/);
  });
});
