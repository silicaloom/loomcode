import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { verifyRedStory, verifyStory, type VerifyDeps } from "../../src/app/verify.ts";
import { hashConfig } from "../../src/core/config.ts";
import {
  parseRedTestEvidence,
  parseVerificationEvidence,
  serializeRedTestEvidence,
  serializeVerificationEvidence,
  type RedTestEvidence,
  type VerificationEvidence,
} from "../../src/core/evidence.ts";
import type { FsEntryKind } from "../../src/ports/fs.ts";
import { InMemoryClock, InMemoryFs, InMemoryGit, InMemoryProcess } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const HEAD_SHA = "1".repeat(40);
const RED_SHA = "2".repeat(40);
const BRANCH = "task/6-plugin-verification";
const EVIDENCE_PATH = `${ROOT}/.loomcode/evidence/6/verification.json`;
const RED_EVIDENCE_PATH = `${ROOT}/.loomcode/evidence/6/red.json`;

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

function stateJson(
  overrides: Record<string, unknown> = {},
  storyType: "behavior" | "refactor" | "docs" = "refactor",
): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      releaseBranch: "release/v0.1.0",
      activeStory: { id: 6, title: "Plugin verification", type: storyType, branch: BRANCH },
      releaseRun: null,
      ...overrides,
    },
    null,
    2,
  );
}

interface SetupOptions {
  configText?: string | null;
  commit?: string | null;
  configHash?: string;
  stateText?: string | null;
  stateDirKind?: FsEntryKind;
  stateFileKind?: FsEntryKind;
  existingEvidence?: string | null;
  evidenceKind?: FsEntryKind;
  evidenceDirKind?: FsEntryKind;
  seedEvidenceDirs?: boolean;
  storyType?: "behavior" | "refactor" | "docs";
  redEvidence?: string | null;
  redEvidenceKind?: FsEntryKind;
  redCommit?: string;
  reachableShas?: string[];
  workingTreeClean?: boolean;
  branch?: string | null;
  root?: string | null;
  process?: InMemoryProcess;
  configReadError?: string;
  evidenceReadError?: string;
  writeError?: string;
  evidenceWriteError?: string;
}

function defaultRedEvidenceText(storyId: number, configText: string, redCommit: string): string {
  return serializeRedTestEvidence({
    schemaVersion: 1,
    storyId,
    commit: redCommit,
    configHash: hashConfig(configText),
    recordedAt: "2026-12-29T07:00:00.000Z",
    failedChecks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 1,
        stdoutDigest: "c".repeat(64),
        stderrDigest: "d".repeat(64),
      },
    ],
  });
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
  } else {
    fs.seedDir(`${ROOT}/.loomcode`);
  }
  if (options.stateFileKind === "directory") {
    fs.seedDir(`${ROOT}/.loomcode/state.json`);
  } else if (options.stateText !== null) {
    fs.seedFile(
      `${ROOT}/.loomcode/state.json`,
      options.stateText ?? stateJson({}, options.storyType ?? "refactor"),
    );
  }
  fs.seedDir(`${ROOT}/.loomcode/evidence`);
  if (options.seedEvidenceDirs === false) {
    fs.dirs.delete(`${ROOT}/.loomcode/evidence/6`);
    fs.dirs.delete(`${ROOT}/.loomcode/evidence`);
  } else if (options.evidenceDirKind === "file") {
    fs.seedFile(`${ROOT}/.loomcode/evidence/6`, "not a directory\n");
  } else {
    fs.seedDir(`${ROOT}/.loomcode/evidence/6`);
  }
  if (options.evidenceKind === "directory") {
    fs.seedDir(EVIDENCE_PATH);
  } else if (options.evidenceKind === "symlink") {
    fs.seedSymlink(EVIDENCE_PATH, "/outside/verification.json");
  } else if (options.existingEvidence !== undefined && options.existingEvidence !== null) {
    fs.seedFile(EVIDENCE_PATH, options.existingEvidence);
  }
  if (options.seedEvidenceDirs !== false) {
    if (options.redEvidenceKind === "directory") {
      fs.seedDir(RED_EVIDENCE_PATH);
    } else if (options.redEvidenceKind === "symlink") {
      fs.seedSymlink(RED_EVIDENCE_PATH, "/outside/red.json");
    } else if (options.redEvidence !== undefined && options.redEvidence !== null) {
      fs.seedFile(RED_EVIDENCE_PATH, options.redEvidence);
    }
  }

  const refs: Record<string, string> = {};
  const commit = options.commit === undefined ? HEAD_SHA : options.commit;
  if (commit !== null) {
    refs["HEAD"] = commit;
  }
  const git = new InMemoryGit(options.root === undefined ? ROOT : options.root, [], {
    currentBranch: options.branch === undefined ? BRANCH : options.branch,
    workingTreeClean: options.workingTreeClean ?? true,
    refs,
    reachableShas: options.reachableShas ?? [],
  });
  if (options.root === null) {
    (git as { root: string | null }).root = null;
  }
  const process = options.process ?? new InMemoryProcess();
  const clock = new InMemoryClock("2026-12-29T08:00:00.000Z");
  const deps: VerifyDeps = { fs, git, runner: process, clock };
  return { fs, git, process, clock, deps };
}

function snapshotEvidence(fs: InMemoryFs): VerificationEvidence {
  const text = fs.file(EVIDENCE_PATH);
  assert.notEqual(text, undefined, "expected verification evidence to be written");
  const parsed = parseVerificationEvidence(text as string);
  assert.ok(parsed.ok, parsed.ok ? undefined : parsed.error);
  return parsed.evidence;
}

function snapshotRedEvidence(fs: InMemoryFs): RedTestEvidence {
  const text = fs.file(RED_EVIDENCE_PATH);
  assert.notEqual(text, undefined, "expected red-test evidence to be written");
  const parsed = parseRedTestEvidence(text as string);
  assert.ok(parsed.ok, parsed.ok ? undefined : parsed.error);
  return parsed.evidence;
}

describe("app/verify", () => {
  it("runs every configured check in order and records SHA/config-bound evidence", async () => {
    const process = new InMemoryProcess();
    const { fs, deps, clock } = setup({ process });

    const result = await verifyStory(deps, `${ROOT}/nested`);

    assert.equal(result.ok, true);
    assert.deepEqual(process.calls, [
      { cwd: ROOT, command: "npm test" },
      { cwd: ROOT, command: "npm run lint" },
    ]);
    const evidence = snapshotEvidence(fs);
    assert.deepEqual(evidence, {
      schemaVersion: 1,
      storyId: 6,
      commit: HEAD_SHA,
      configHash: evidence.configHash,
      recordedAt: clock.now(),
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
          stdoutDigest: "a".repeat(64),
          stderrDigest: "b".repeat(64),
        },
      ],
    });
    assert.equal(evidence.configHash.length, 64);
    if (!result.ok) return;
    assert.equal(result.root, ROOT);
    assert.equal(result.evidencePath, ".loomcode/evidence/6/verification.json");
    assert.equal(result.evidence.commit, HEAD_SHA);
    assert.equal(result.evidence.configHash, evidence.configHash);
    assert.deepEqual(
      result.checks.map((check) => [check.name, check.exitCode]),
      [
        ["test", 0],
        ["lint", 0],
      ],
    );
    assert.equal(fs.file(EVIDENCE_PATH), serializeVerificationEvidence(result.evidence));
  });

  it("rejects non-repository directories", async () => {
    const { deps, fs, process } = setup({ root: null });
    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /not a git repository/i);
    assert.equal(process.calls.length, 0);
    assert.equal(fs.file(EVIDENCE_PATH), undefined);
  });

  it("rejects missing, invalid, or non-regular state and missing active stories", async () => {
    const cases: Array<[string, SetupOptions, RegExp]> = [
      ["missing state", { stateText: null }, /no active story/i],
      ["invalid JSON state", { stateText: "{" }, /state/i],
      ["wrong state schema", { stateText: stateJson({ schemaVersion: 2 }) }, /state/i],
      ["state directory is a file", { stateDirKind: "file" }, /\.loomcode/i],
      ["state file is a directory", { stateFileKind: "directory" }, /state/i],
      ["no active story", { stateText: stateJson({ activeStory: null }) }, /no active story/i],
      [
        "incomplete release run",
        { stateText: stateJson({ releaseRun: { status: "in-progress" } }) },
        /release/i,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, fs, process } = setup(options);
      const result = await verifyStory(deps, ROOT);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(process.calls.length, 0, `${label} must not run checks`);
      assert.equal(fs.file(EVIDENCE_PATH), undefined, `${label} must not write evidence`);
    }
  });

  it("refuses to verify when the current branch is detached or not the active story branch", async () => {
    const detached = setup({ branch: null });
    const detachedResult = await verifyStory(detached.deps, ROOT);
    assert.equal(detachedResult.ok, false);
    if (!detachedResult.ok) {
      assert.match(detachedResult.message, /detached|branch/i);
    }
    assert.equal(detached.process.calls.length, 0);

    const wrong = setup({ branch: "release/v0.1.0" });
    const wrongResult = await verifyStory(wrong.deps, ROOT);
    assert.equal(wrongResult.ok, false);
    if (!wrongResult.ok) {
      assert.match(wrongResult.message, /task\/6-plugin-verification/);
    }
    assert.equal(wrong.process.calls.length, 0);
    assert.equal(wrong.fs.file(EVIDENCE_PATH), undefined);
  });

  it("refuses to verify on a dirty working tree", async () => {
    const { deps, fs, process } = setup({ workingTreeClean: false });
    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /uncommitted changes/i);
    assert.equal(process.calls.length, 0);
    assert.equal(fs.file(EVIDENCE_PATH), undefined);
  });

  it("rejects missing config, invalid config, empty checks, and symlinked config", async () => {
    const cases: Array<[string, SetupOptions, RegExp]> = [
      ["missing config", { configText: null }, /loomcode\.config\.json/i],
      ["invalid JSON", { configText: "{" }, /loomcode\.config\.json/i],
      [
        "unknown field",
        { configText: CONFIG_TEXT.replace('"secretScan": true,', '"secretScan": true, "x": 1,') },
        /loomcode\.config\.json/i,
      ],
      [
        "empty checks",
        { configText: CONFIG_TEXT.replace(/"checks": \[[\s\S]*?\],/, '"checks": [],') },
        /check/i,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, fs, process } = setup(options);
      const result = await verifyStory(deps, ROOT);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(process.calls.length, 0, `${label} must not run checks`);
      assert.equal(fs.file(EVIDENCE_PATH), undefined, `${label} must not write evidence`);
    }

    const linked = setup();
    linked.fs.seedSymlink(`${ROOT}/loomcode.config.json`, "/outside/config.json");
    const linkedResult = await verifyStory(linked.deps, ROOT);
    assert.equal(linkedResult.ok, false);
    if (!linkedResult.ok) {
      assert.match(linkedResult.message, /loomcode\.config\.json/);
    }
    assert.equal(linked.process.calls.length, 0);
  });

  it("records failing evidence for all configured checks", async () => {
    const process = new InMemoryProcess();
    process
      .on("npm test", {
        result: { exitCode: 2, stdoutDigest: "c".repeat(64), stderrDigest: "d".repeat(64) },
      })
      .on("npm run lint", { result: { exitCode: 1 } });
    const { fs, deps } = setup({ process });

    const result = await verifyStory(deps, ROOT);

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /lint/);
    assert.match(result.message, /exit 1/);
    assert.deepEqual(process.calls, [
      { cwd: ROOT, command: "npm test" },
      { cwd: ROOT, command: "npm run lint" },
    ]);
    const evidence = snapshotEvidence(fs);
    assert.deepEqual(
      evidence.checks.map((check) => [check.name, check.exitCode]),
      [
        ["test", 2],
        ["lint", 1],
      ],
    );
    assert.equal(evidence.checks[0]?.stdoutDigest, "c".repeat(64));
    assert.equal(evidence.checks[0]?.stderrDigest, "d".repeat(64));
  });

  it("treats a signal-terminated check as failed", async () => {
    const process = new InMemoryProcess();
    process.on("npm test", { result: { exitCode: null } });
    const { fs, deps } = setup({ process });

    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /test \(terminated by signal\)/);
    assert.match(result.message, /signal/i);
    const evidence = snapshotEvidence(fs);
    assert.equal(evidence.checks[0]?.exitCode, null);
    assert.equal(evidence.checks[1]?.exitCode, 0);
    assert.equal(process.calls.length, 2);
  });

  it("stops before running checks when HEAD cannot be resolved", async () => {
    const { deps, process, fs } = setup({ commit: null });
    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /HEAD|commit/i);
    }
    assert.equal(process.calls.length, 0);
    assert.equal(fs.file(EVIDENCE_PATH), undefined);
  });

  it("fails closed when a check moves HEAD, dirties the tree, or changes the config", async () => {
    const movedHead = new InMemoryProcess();
    const moved = setup({ process: movedHead });
    movedHead.on("npm test", {
      after: () => {
        moved.git.refs.set("HEAD", "9".repeat(40));
      },
    });
    const movedResult = await verifyStory(moved.deps, ROOT);
    assert.equal(movedResult.ok, false);
    if (!movedResult.ok) {
      assert.match(movedResult.message, /HEAD|commit/i);
    }
    assert.equal(moved.fs.file(EVIDENCE_PATH), undefined);

    const dirtied = new InMemoryProcess();
    const dirty = setup({ process: dirtied });
    dirtied.on("npm test", {
      after: () => {
        dirty.git.workingTreeClean = false;
      },
    });
    const dirtyResult = await verifyStory(dirty.deps, ROOT);
    assert.equal(dirtyResult.ok, false);
    if (!dirtyResult.ok) {
      assert.match(dirtyResult.message, /clean|working tree/i);
    }
    assert.equal(dirty.fs.file(EVIDENCE_PATH), undefined);

    const changedConfig = new InMemoryProcess();
    const config = setup({ process: changedConfig });
    changedConfig.on("npm test", {
      after: async () => {
        await config.fs.writeFile(
          `${ROOT}/loomcode.config.json`,
          CONFIG_TEXT.replace('"secretScan": true', '"secretScan": false'),
        );
      },
    });
    const configResult = await verifyStory(config.deps, ROOT);
    assert.equal(configResult.ok, false);
    if (!configResult.ok) {
      assert.match(configResult.message, /config/i);
    }
    assert.equal(config.fs.file(EVIDENCE_PATH), undefined);
  });

  it("fails closed when state changes while checks run", async () => {
    const process = new InMemoryProcess();
    const { fs, deps } = setup({ process });
    process.on("npm test", {
      after: async () => {
        await fs.writeFile(`${ROOT}/.loomcode/state.json`, "{corrupted state");
      },
    });
    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    assert.equal(fs.file(EVIDENCE_PATH), undefined);
  });

  it("fails closed when the active story type changes while checks run", async () => {
    const process = new InMemoryProcess();
    const { fs, deps } = setup({
      process,
      storyType: "behavior",
      redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, HEAD_SHA),
    });
    process.on("npm test", {
      after: async () => {
        await fs.writeFile(
          `${ROOT}/.loomcode/state.json`,
          stateJson({
            activeStory: { id: 6, title: "Plugin verification", type: "refactor", branch: BRANCH },
          }),
        );
      },
    });
    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /state changed/i);
    assert.equal(fs.file(EVIDENCE_PATH), undefined);
  });

  it("fails closed when red-test evidence changes while checks run", async () => {
    const removed = new InMemoryProcess();
    const removedSetup = setup({
      process: removed,
      storyType: "behavior",
      redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, HEAD_SHA),
    });
    removed.on("npm test", {
      after: () => {
        removedSetup.fs.removeFile(RED_EVIDENCE_PATH);
      },
    });
    const removedResult = await verifyStory(removedSetup.deps, ROOT);
    assert.equal(removedResult.ok, false);
    if (!removedResult.ok) assert.match(removedResult.message, /red-test evidence/i);
    assert.equal(removedSetup.fs.file(EVIDENCE_PATH), undefined);

    const corrupted = new InMemoryProcess();
    const corruptedSetup = setup({
      process: corrupted,
      storyType: "behavior",
      redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, HEAD_SHA),
    });
    corrupted.on("npm test", {
      after: async () => {
        await corruptedSetup.fs.writeFile(RED_EVIDENCE_PATH, "{not json");
      },
    });
    const corruptedResult = await verifyStory(corruptedSetup.deps, ROOT);
    assert.equal(corruptedResult.ok, false);
    if (!corruptedResult.ok) assert.match(corruptedResult.message, /red-test evidence/i);
    assert.equal(corruptedSetup.fs.file(EVIDENCE_PATH), undefined);
  });

  it("fails closed when a check switches away from the active story branch", async () => {
    const process = new InMemoryProcess();
    const { fs, deps, git } = setup({ process });
    process.on("npm test", {
      after: () => {
        git.currentBranch = "release/v0.1.0";
      },
    });
    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.message, /release\/v0\.1\.0/);
    }
    assert.equal(fs.file(EVIDENCE_PATH), undefined);
  });

  it("creates missing evidence directories only when writing a record", async () => {
    const successful = setup({ seedEvidenceDirs: false });
    const successResult = await verifyStory(successful.deps, ROOT);
    assert.equal(successResult.ok, true);
    assert.equal(await successful.fs.entryKind(`${ROOT}/.loomcode/evidence/6`), "directory");
    snapshotEvidence(successful.fs);

    const failing = new InMemoryProcess();
    const failedSetup = setup({ process: failing, seedEvidenceDirs: false });
    failing.on("npm test", {
      after: () => {
        failedSetup.git.workingTreeClean = false;
      },
    });
    const failedResult = await verifyStory(failedSetup.deps, ROOT);
    assert.equal(failedResult.ok, false);
    assert.equal(
      await failedSetup.fs.entryKind(`${ROOT}/.loomcode/evidence/6`),
      "missing",
      "failing post-run gates must not create evidence directories",
    );

    const mkdirFails = setup({ seedEvidenceDirs: false });
    mkdirFails.fs.mkdir = async () => {
      throw new Error("mkdir boom");
    };
    const mkdirResult = await verifyStory(mkdirFails.deps, ROOT);
    assert.equal(mkdirResult.ok, false);
    if (!mkdirResult.ok) {
      assert.match(mkdirResult.message, /mkdir boom/);
    }
  });

  it("fails closed on unreadable state, unreadable config, or process errors", async () => {
    const unreadableState = setup();
    const originalStateRead = unreadableState.fs.readFile.bind(unreadableState.fs);
    unreadableState.fs.readFile = async (path: string) => {
      if (path.endsWith(".loomcode/state.json")) {
        throw new Error("boom state");
      }
      return originalStateRead(path);
    };
    const stateResult = await verifyStory(unreadableState.deps, ROOT);
    assert.equal(stateResult.ok, false);
    if (!stateResult.ok) {
      assert.match(stateResult.message, /boom state/);
    }

    const unreadableConfig = setup();
    const originalConfigRead = unreadableConfig.fs.readFile.bind(unreadableConfig.fs);
    unreadableConfig.fs.readFile = async (path: string) => {
      if (path.endsWith("loomcode.config.json")) {
        throw new Error("boom config");
      }
      return originalConfigRead(path);
    };
    const configResult = await verifyStory(unreadableConfig.deps, ROOT);
    assert.equal(configResult.ok, false);
    if (!configResult.ok) {
      assert.match(configResult.message, /boom config/);
    }

    const failingProcess = new InMemoryProcess();
    failingProcess.on("npm test", { error: "spawn failed" });
    const processResult = await verifyStory(setup({ process: failingProcess }).deps, ROOT);
    assert.equal(processResult.ok, false);
    if (!processResult.ok) {
      assert.match(processResult.message, /spawn failed/);
    }
  });

  it("fails closed when the evidence directory or file is not a regular file", async () => {
    const dirFile = setup({ evidenceDirKind: "file" });
    const dirFileResult = await verifyStory(dirFile.deps, ROOT);
    assert.equal(dirFileResult.ok, false);
    if (!dirFileResult.ok) {
      assert.match(dirFileResult.message, /evidence/i);
    }
    assert.equal(dirFile.process.calls.length, 0);

    const evidenceDir = setup({ evidenceKind: "directory" });
    const directoryResult = await verifyStory(evidenceDir.deps, ROOT);
    assert.equal(directoryResult.ok, false);
    if (!directoryResult.ok) {
      assert.match(directoryResult.message, /evidence/i);
    }
    assert.equal(evidenceDir.process.calls.length, 0);

    const symlink = setup({ evidenceKind: "symlink" });
    const symlinkResult = await verifyStory(symlink.deps, ROOT);
    assert.equal(symlinkResult.ok, false);
    if (!symlinkResult.ok) {
      assert.match(symlinkResult.message, /symlink|regular/i);
    }
    assert.equal(symlink.process.calls.length, 0);
  });

  it("replaces valid prior evidence and fails closed on corrupted prior evidence", async () => {
    const prior: VerificationEvidence = {
      schemaVersion: 1,
      storyId: 6,
      commit: "9".repeat(40),
      configHash: "8".repeat(64),
      recordedAt: "2026-12-28T00:00:00.000Z",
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
          stdoutDigest: "a".repeat(64),
          stderrDigest: "b".repeat(64),
        },
      ],
    };
    const replaced = setup({ existingEvidence: serializeVerificationEvidence(prior) });
    const replacedResult = await verifyStory(replaced.deps, ROOT);
    assert.equal(replacedResult.ok, true);
    const evidence = snapshotEvidence(replaced.fs);
    assert.equal(evidence.commit, HEAD_SHA);
    assert.notEqual(evidence.recordedAt, prior.recordedAt);

    const corrupted = setup({ existingEvidence: "{not json" });
    const corruptedResult = await verifyStory(corrupted.deps, ROOT);
    assert.equal(corruptedResult.ok, false);
    if (!corruptedResult.ok) {
      assert.match(corruptedResult.message, /evidence/i);
    }
    assert.equal(corrupted.process.calls.length, 0);
    assert.equal(corrupted.fs.file(EVIDENCE_PATH), "{not json");
  });

  it("fails closed when the evidence write or read-back check fails", async () => {
    const writeFails = setup();
    const originalWrite = writeFails.fs.writeFile.bind(writeFails.fs);
    writeFails.fs.writeFile = async (path: string, content: string) => {
      if (path === EVIDENCE_PATH) {
        throw new Error("disk full");
      }
      return originalWrite(path, content);
    };
    const writeResult = await verifyStory(writeFails.deps, ROOT);
    assert.equal(writeResult.ok, false);
    if (!writeResult.ok) {
      assert.match(writeResult.message, /disk full/);
    }

    const readBackFails = setup();
    const originalRead = readBackFails.fs.readFile.bind(readBackFails.fs);
    readBackFails.fs.readFile = async (path: string) => {
      if (path === EVIDENCE_PATH) {
        return "corrupted";
      }
      return originalRead(path);
    };
    const readBackResult = await verifyStory(readBackFails.deps, ROOT);
    assert.equal(readBackResult.ok, false);
    if (!readBackResult.ok) {
      assert.match(readBackResult.message, /evidence/i);
    }
  });

  it("passes the full recorded check set when only some checks fail", async () => {
    const process = new InMemoryProcess();
    process.on("npm test", { result: { exitCode: 1 } });
    const { deps, fs } = setup({ process });
    const result = await verifyStory(deps, ROOT);
    assert.equal(result.ok, false);
    const evidence = snapshotEvidence(fs);
    assert.equal(evidence.checks.length, 2);
    assert.equal(evidence.checks[1]?.exitCode, 0);
  });
});

describe("app/verify helper edge cases", () => {
  it("fails closed on branch, clean-tree, HEAD, and config errors at every stage", async () => {
    const branchError = setup();
    branchError.git.calls.getCurrentBranch.pop();
    branchError.git.getCurrentBranch = async () => {
      throw new Error("branch boom");
    };
    const branchResult = await verifyStory(branchError.deps, ROOT);
    assert.equal(branchResult.ok, false);
    if (!branchResult.ok) assert.match(branchResult.message, /branch boom/);

    const cleanError = setup();
    cleanError.git.isWorkingTreeClean = async () => {
      throw new Error("clean boom");
    };
    const cleanResult = await verifyStory(cleanError.deps, ROOT);
    assert.equal(cleanResult.ok, false);
    if (!cleanResult.ok) assert.match(cleanResult.message, /clean boom/);

    const headError = setup();
    const originalResolve = headError.git.resolveRef.bind(headError.git);
    headError.git.resolveRef = async (cwd, ref) => {
      if (ref === "HEAD") throw new Error("head boom");
      return originalResolve(cwd, ref);
    };
    const headResult = await verifyStory(headError.deps, ROOT);
    assert.equal(headResult.ok, false);
    if (!headResult.ok) assert.match(headResult.message, /head boom/);

    const missingRoot = setup();
    missingRoot.git.getRepositoryRoot = async () => {
      throw new Error("root boom");
    };
    const rootResult = await verifyStory(missingRoot.deps, ROOT);
    assert.equal(rootResult.ok, false);
    if (!rootResult.ok) assert.match(rootResult.message, /root boom/);

    const reReadHeadMissing = new InMemoryProcess();
    const afterMiss = setup({ process: reReadHeadMissing });
    reReadHeadMissing.on("npm test", {
      after: () => {
        afterMiss.git.refs.delete("HEAD");
      },
    });
    const afterResult = await verifyStory(afterMiss.deps, ROOT);
    assert.equal(afterResult.ok, false);
    if (!afterResult.ok) assert.match(afterResult.message, /HEAD/);

    const reReadConfigInvalid = new InMemoryProcess();
    const afterConfig = setup({ process: reReadConfigInvalid });
    reReadConfigInvalid.on("npm test", {
      after: async () => {
        await afterConfig.fs.writeFile(`${ROOT}/loomcode.config.json`, "{invalid");
      },
    });
    const afterConfigResult = await verifyStory(afterConfig.deps, ROOT);
    assert.equal(afterConfigResult.ok, false);

    const afterStateThrows = new InMemoryProcess();
    const afterState = setup({ process: afterStateThrows });
    const originalAfterStateRead = afterState.fs.readFile.bind(afterState.fs);
    let stateReads = 0;
    afterState.fs.readFile = async (path: string) => {
      if (path.endsWith(".loomcode/state.json")) {
        stateReads += 1;
        if (stateReads > 1) throw new Error("state re-read boom");
      }
      return originalAfterStateRead(path);
    };
    const afterStateResult = await verifyStory(afterState.deps, ROOT);
    assert.equal(afterStateResult.ok, false);
    if (!afterStateResult.ok) assert.match(afterStateResult.message, /state re-read boom/);

    const afterCleanThrows = new InMemoryProcess();
    const afterClean = setup({ process: afterCleanThrows });
    let cleanCalls = 0;
    afterClean.git.isWorkingTreeClean = async () => {
      cleanCalls += 1;
      if (cleanCalls > 1) throw new Error("clean recheck boom");
      return true;
    };
    afterCleanThrows.on("npm test", {});
    const afterCleanResult = await verifyStory(afterClean.deps, ROOT);
    assert.equal(afterCleanResult.ok, false);
    if (!afterCleanResult.ok) assert.match(afterCleanResult.message, /clean recheck boom/);

    const afterHeadThrows = new InMemoryProcess();
    const afterHead = setup({ process: afterHeadThrows });
    const originalAfterHead = afterHead.git.resolveRef.bind(afterHead.git);
    let headCalls = 0;
    afterHead.git.resolveRef = async (cwd, ref) => {
      if (ref === "HEAD") {
        headCalls += 1;
        if (headCalls > 1) throw new Error("head recheck boom");
      }
      return originalAfterHead(cwd, ref);
    };
    const afterHeadResult = await verifyStory(afterHead.deps, ROOT);
    assert.equal(afterHeadResult.ok, false);
    if (!afterHeadResult.ok) assert.match(afterHeadResult.message, /head recheck boom/);

    const configReadThrows = setup();
    const originalConfigRead = configReadThrows.fs.readFile.bind(configReadThrows.fs);
    configReadThrows.fs.readFile = async (path: string) => {
      if (path.endsWith("loomcode.config.json")) throw new Error("config read boom");
      return originalConfigRead(path);
    };
    const configReadResult = await verifyStory(configReadThrows.deps, ROOT);
    assert.equal(configReadResult.ok, false);
    if (!configReadResult.ok) assert.match(configReadResult.message, /config read boom/);

    const evidenceInspectThrows = setup();
    const originalKind = evidenceInspectThrows.fs.entryKind.bind(evidenceInspectThrows.fs);
    evidenceInspectThrows.fs.entryKind = async (path: string) => {
      if (path.endsWith(".loomcode/evidence/6")) throw new Error("kind boom");
      return originalKind(path);
    };
    const kindResult = await verifyStory(evidenceInspectThrows.deps, ROOT);
    assert.equal(kindResult.ok, false);
    if (!kindResult.ok) assert.match(kindResult.message, /kind boom/);

    const writeFails = setup();
    const originalWrite = writeFails.fs.writeFile.bind(writeFails.fs);
    writeFails.fs.writeFile = async () => {
      throw new Error("write boom");
    };
    void originalWrite;
    const writeResult = await verifyStory(writeFails.deps, ROOT);
    assert.equal(writeResult.ok, false);
    if (!writeResult.ok) assert.match(writeResult.message, /write boom/);

    const readBackThrows = setup();
    const originalReadBack = readBackThrows.fs.readFile.bind(readBackThrows.fs);
    let evidenceReads = 0;
    readBackThrows.fs.readFile = async (path: string) => {
      if (path.endsWith("verification.json")) {
        evidenceReads += 1;
        if (evidenceReads > 0) throw new Error("readback boom");
      }
      return originalReadBack(path);
    };
    const readBackResult = await verifyStory(readBackThrows.deps, ROOT);
    assert.equal(readBackResult.ok, false);
    if (!readBackResult.ok) assert.match(readBackResult.message, /readback boom/);
  });
});

describe("app/verify red-test mode", () => {
  it("runs only test checks and records failing red-test evidence bound to the red commit", async () => {
    const process = new InMemoryProcess();
    process.on("npm test", {
      result: { exitCode: 1, stdoutDigest: "c".repeat(64), stderrDigest: "d".repeat(64) },
    });
    const { fs, deps, clock } = setup({ process, storyType: "behavior" });

    const result = await verifyRedStory(deps, ROOT);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(process.calls, [{ cwd: ROOT, command: "npm test" }]);
    const evidence = snapshotRedEvidence(fs);
    assert.deepEqual(evidence, {
      schemaVersion: 1,
      storyId: 6,
      commit: HEAD_SHA,
      configHash: evidence.configHash,
      recordedAt: clock.now(),
      failedChecks: [
        {
          name: "test",
          kind: "test",
          command: "npm test",
          exitCode: 1,
          stdoutDigest: "c".repeat(64),
          stderrDigest: "d".repeat(64),
        },
      ],
    });
    assert.equal(result.evidencePath, ".loomcode/evidence/6/red.json");
    assert.equal(fs.file(EVIDENCE_PATH), undefined, "red mode must not write verification.json");
    assert.equal(fs.file(RED_EVIDENCE_PATH), serializeRedTestEvidence(result.evidence));
  });

  it("records every failing test check and rejects red runs where every test check passes", async () => {
    const configText = `${JSON.stringify(
      {
        checks: [
          { name: "unit", kind: "test", command: "npm test" },
          { name: "integration", kind: "test", command: "npm run integration" },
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
    const process = new InMemoryProcess();
    process
      .on("npm test", { result: { exitCode: 2 } })
      .on("npm run integration", { result: { exitCode: null } });
    const { fs, deps } = setup({ process, configText, storyType: "behavior" });

    const result = await verifyRedStory(deps, ROOT);
    assert.equal(result.ok, true);
    assert.deepEqual(
      process.calls.map((call) => call.command),
      ["npm test", "npm run integration"],
    );
    const evidence = snapshotRedEvidence(fs);
    assert.deepEqual(
      evidence.failedChecks.map((check) => [check.name, check.exitCode]),
      [
        ["unit", 2],
        ["integration", null],
      ],
    );

    const green = setup({ process: new InMemoryProcess(), storyType: "behavior" });
    const greenResult = await verifyRedStory(green.deps, ROOT);
    assert.equal(greenResult.ok, false);
    if (greenResult.ok) return;
    assert.match(greenResult.message, /fail|red/i);
    assert.equal(green.fs.file(RED_EVIDENCE_PATH), undefined);
  });

  it("requires an active story, a matching branch, a clean tree, and a HEAD commit", async () => {
    const cases: Array<[string, SetupOptions, RegExp]> = [
      [
        "no active story",
        { stateText: stateJson({ activeStory: null }), storyType: "behavior" },
        /active story/i,
      ],
      ["detached head", { branch: null, storyType: "behavior" }, /detached/i],
      [
        "wrong branch",
        { branch: "release/v0.1.0", storyType: "behavior" },
        /task\/6-plugin-verification/,
      ],
      ["dirty tree", { workingTreeClean: false, storyType: "behavior" }, /uncommitted changes/i],
      ["unresolved head", { commit: null, storyType: "behavior" }, /HEAD|commit/i],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, process, fs } = setup(options);
      const result = await verifyRedStory(deps, ROOT);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(process.calls.length, 0, `${label} must not run checks`);
      assert.equal(fs.file(RED_EVIDENCE_PATH), undefined, `${label} must not write red evidence`);
    }
  });

  it("requires at least one configured test check", async () => {
    const process = new InMemoryProcess();
    process.on("npm test", { result: { exitCode: 1 } });
    const configured = setup({ configText: CONFIG_TEXT, process, storyType: "behavior" });
    const result = await verifyRedStory(configured.deps, ROOT);
    assert.equal(result.ok, true);

    const noChecks = setup({
      configText: CONFIG_TEXT.replace(/"checks": \[[\s\S]*?\],/, '"checks": [],'),
      storyType: "behavior",
    });
    const noChecksResult = await verifyRedStory(noChecks.deps, ROOT);
    assert.equal(noChecksResult.ok, false);
    if (!noChecksResult.ok) assert.match(noChecksResult.message, /no checks are configured/i);
    assert.equal(noChecks.process.calls.length, 0);

    const lintOnly = setup({
      configText: CONFIG_TEXT.replace(
        /"checks": \[[\s\S]*?\],/,
        '"checks": [{ "name": "lint", "kind": "lint", "command": "npm run lint" }],',
      ),
      storyType: "behavior",
    });
    const lintOnlyResult = await verifyRedStory(lintOnly.deps, ROOT);
    assert.equal(lintOnlyResult.ok, false);
    if (!lintOnlyResult.ok) assert.match(lintOnlyResult.message, /test check/i);
    assert.equal(lintOnly.process.calls.length, 0);
    assert.equal(lintOnly.fs.file(RED_EVIDENCE_PATH), undefined);
  });

  it("fails closed when red-test evidence cannot be written or read back", async () => {
    const writeFails = setup({ storyType: "behavior" });
    writeFails.process.on("npm test", { result: { exitCode: 1 } });
    const originalWrite = writeFails.fs.writeFile.bind(writeFails.fs);
    writeFails.fs.writeFile = async (path: string, content: string) => {
      if (path === RED_EVIDENCE_PATH) throw new Error("disk full");
      return originalWrite(path, content);
    };
    const writeResult = await verifyRedStory(writeFails.deps, ROOT);
    assert.equal(writeResult.ok, false);
    if (!writeResult.ok) assert.match(writeResult.message, /disk full/);

    const readBackFails = setup({ storyType: "behavior" });
    readBackFails.process.on("npm test", { result: { exitCode: 1 } });
    const originalRead = readBackFails.fs.readFile.bind(readBackFails.fs);
    readBackFails.fs.readFile = async (path: string) => {
      if (path === RED_EVIDENCE_PATH) return "corrupted";
      return originalRead(path);
    };
    const readBackResult = await verifyRedStory(readBackFails.deps, ROOT);
    assert.equal(readBackResult.ok, false);
    if (!readBackResult.ok) assert.match(readBackResult.message, /evidence/i);
  });

  it("fails closed when HEAD, branch, config, or state change during a red run", async () => {
    const movedHead = new InMemoryProcess();
    const moved = setup({ process: movedHead, storyType: "behavior" });
    movedHead.on("npm test", {
      after: () => {
        moved.git.refs.set("HEAD", "9".repeat(40));
      },
    });
    const movedResult = await verifyRedStory(moved.deps, ROOT);
    assert.equal(movedResult.ok, false);
    assert.equal(moved.fs.file(RED_EVIDENCE_PATH), undefined);

    const dirtied = new InMemoryProcess();
    const dirty = setup({ process: dirtied, storyType: "behavior" });
    dirtied.on("npm test", {
      after: () => {
        dirty.git.workingTreeClean = false;
      },
    });
    const dirtyResult = await verifyRedStory(dirty.deps, ROOT);
    assert.equal(dirtyResult.ok, false);
    assert.equal(dirty.fs.file(RED_EVIDENCE_PATH), undefined);

    const switched = new InMemoryProcess();
    const branch = setup({ process: switched, storyType: "behavior" });
    switched.on("npm test", {
      after: () => {
        branch.git.currentBranch = "release/v0.1.0";
      },
    });
    const branchResult = await verifyRedStory(branch.deps, ROOT);
    assert.equal(branchResult.ok, false);
    assert.equal(branch.fs.file(RED_EVIDENCE_PATH), undefined);

    const changedConfig = new InMemoryProcess();
    const config = setup({ process: changedConfig, storyType: "behavior" });
    changedConfig.on("npm test", {
      after: async () => {
        await config.fs.writeFile(
          `${ROOT}/loomcode.config.json`,
          CONFIG_TEXT.replace('"secretScan": true', '"secretScan": false'),
        );
      },
    });
    const configResult = await verifyRedStory(config.deps, ROOT);
    assert.equal(configResult.ok, false);
    assert.equal(config.fs.file(RED_EVIDENCE_PATH), undefined);

    const changedState = new InMemoryProcess();
    const state = setup({ process: changedState, storyType: "behavior" });
    changedState.on("npm test", {
      after: async () => {
        await state.fs.writeFile(`${ROOT}/.loomcode/state.json`, "{corrupted state");
      },
    });
    const stateResult = await verifyRedStory(state.deps, ROOT);
    assert.equal(stateResult.ok, false);
    assert.equal(state.fs.file(RED_EVIDENCE_PATH), undefined);
  });

  it("fails closed when red-test evidence is corrupted or not a regular file", async () => {
    const corrupted = setup({ redEvidence: "{not json", storyType: "behavior" });
    const work = new InMemoryProcess();
    work.on("npm test", { result: { exitCode: 1 } });
    const result = await verifyRedStory({ ...corrupted.deps, runner: work }, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /red.*evidence|evidence/i);
    assert.equal(work.calls.length, 0);

    for (const kind of ["directory", "symlink"] as const) {
      const nonRegular = setup({
        redEvidenceKind: kind,
        storyType: "behavior",
      });
      const work2 = new InMemoryProcess();
      work2.on("npm test", { result: { exitCode: 1 } });
      const nonRegularResult = await verifyRedStory({ ...nonRegular.deps, runner: work2 }, ROOT);
      assert.equal(nonRegularResult.ok, false, `${kind} must fail closed`);
      if (!nonRegularResult.ok) assert.match(nonRegularResult.message, /regular file/i);
      assert.equal(work2.calls.length, 0, `${kind} must not run checks`);
      assert.equal(nonRegular.fs.file(RED_EVIDENCE_PATH), undefined);
    }
  });

  it("replaces a valid prior red-test record on a new red run", async () => {
    const prior = JSON.parse(
      defaultRedEvidenceText(6, CONFIG_TEXT, "9".repeat(40)),
    ) as RedTestEvidence;
    const process = new InMemoryProcess();
    process.on("npm test", { result: { exitCode: 1 } });
    const { fs, deps, clock } = setup({
      process,
      storyType: "behavior",
      redEvidence: serializeRedTestEvidence(prior),
    });

    const result = await verifyRedStory(deps, ROOT);
    assert.equal(result.ok, true);
    const evidence = snapshotRedEvidence(fs);
    assert.equal(evidence.commit, HEAD_SHA);
    assert.equal(evidence.recordedAt, clock.now());
  });
});

describe("app/verify red-test evidence gate in normal verification", () => {
  it("requires valid red-test evidence for behavior stories", async () => {
    const missing = setup({ storyType: "behavior" });
    const missingResult = await verifyStory(missing.deps, ROOT);
    assert.equal(missingResult.ok, false);
    if (!missingResult.ok) {
      assert.match(missingResult.message, /red/i);
    }
    assert.equal(missing.process.calls.length, 0);
    assert.equal(missing.fs.file(EVIDENCE_PATH), undefined);
  });

  it("accepts red-test evidence whose red commit is an ancestor of the verified commit", async () => {
    const setupResult = setup({
      storyType: "behavior",
      redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, RED_SHA),
      redCommit: RED_SHA,
      reachableShas: [RED_SHA],
    });
    const result = await verifyStory(setupResult.deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.ok(
      setupResult.git.calls.isAncestor.some(
        (call) => call.ancestor === RED_SHA && call.descendant === HEAD_SHA,
      ),
      "verification must check red commit ancestry",
    );
    snapshotEvidence(setupResult.fs);
  });

  it("accepts red-test evidence whose red commit equals the verified commit", async () => {
    const setupResult = setup({
      storyType: "behavior",
      redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, HEAD_SHA),
      redCommit: HEAD_SHA,
    });
    const result = await verifyStory(setupResult.deps, ROOT);
    assert.equal(result.ok, true);
  });

  it("rejects missing, corrupted, mismatched, non-configured, or non-ancestor red evidence", async () => {
    const cases: Array<[string, SetupOptions, RegExp]> = [
      ["missing", { storyType: "behavior", redEvidence: null }, /red/i],
      ["corrupted", { storyType: "behavior", redEvidence: "{not json" }, /red|evidence/i],
      [
        "config hash mismatch",
        {
          storyType: "behavior",
          redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, HEAD_SHA).replace(
            /"configHash": "[0-9a-f]{64}"/,
            `"configHash": "${"a".repeat(64)}"`,
          ),
        },
        /config/i,
      ],
      [
        "failing check no longer configured",
        {
          storyType: "behavior",
          redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, HEAD_SHA).replace(
            '"name": "test"',
            '"name": "old-test"',
          ),
        },
        /check|configured/i,
      ],
      [
        "red commit not an ancestor",
        {
          storyType: "behavior",
          redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, RED_SHA),
          redCommit: RED_SHA,
          reachableShas: [],
        },
        /ancestor|red/i,
      ],
      [
        "red evidence file is a directory",
        {
          storyType: "behavior",
          redEvidenceKind: "directory",
        },
        /red|evidence/i,
      ],
      [
        "red evidence file is a symlink",
        {
          storyType: "behavior",
          redEvidenceKind: "symlink",
        },
        /red|evidence/i,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, process, fs } = setup(options);
      const result = await verifyStory(deps, ROOT);
      assert.equal(result.ok, false, `${label} should fail`);
      if (result.ok) continue;
      assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(process.calls.length, 0, `${label} must not run checks`);
      assert.equal(fs.file(EVIDENCE_PATH), undefined, `${label} must not write verification`);
    }
  });

  it("exempts refactor and docs stories from red-test evidence", async () => {
    for (const storyType of ["refactor", "docs"] as const) {
      const { deps, process, fs } = setup({ storyType, redEvidence: null });
      const result = await verifyStory(deps, ROOT);
      assert.equal(result.ok, true, `${storyType} should verify without red evidence`);
      assert.ok(process.calls.length > 0);
      snapshotEvidence(fs);
      assert.equal(fs.file(RED_EVIDENCE_PATH), undefined);
    }
  });

  it("fails closed when the ancestry query throws", async () => {
    const setupResult = setup({
      storyType: "behavior",
      redEvidence: defaultRedEvidenceText(6, CONFIG_TEXT, RED_SHA),
      redCommit: RED_SHA,
      reachableShas: [RED_SHA],
    });
    setupResult.git.isAncestor = async () => {
      throw new Error("ancestry boom");
    };
    const result = await verifyStory(setupResult.deps, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /ancestry boom/);
    assert.equal(setupResult.process.calls.length, 0);
  });
});
