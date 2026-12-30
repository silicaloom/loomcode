import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pushBranch, type PushDeps } from "../../src/app/push.ts";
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
}

function setup(options: SetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  if (options.configText !== null) {
    fs.seedFile(`${ROOT}/loomcode.config.json`, options.configText ?? configJson());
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
    },
  );
  git.setDiff(RELEASE, BRANCH, options.diff ?? "");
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
    assert.deepEqual(git.calls.getDiff, [{ cwd: ROOT, fromRef: RELEASE, toRef: BRANCH }]);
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

  it("skips scanning and pushes directly when secretScan is disabled", async () => {
    const secret = token("ghp_", 36);
    const { deps, git } = setup({
      configText: configJson(false),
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
});
