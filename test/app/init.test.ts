import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initProject } from "../../src/app/init.ts";
import {
  serializeConfig,
  createDefaultConfig,
  parseConfig,
  type LoomCodeConfig,
} from "../../src/core/config.ts";
import { InMemoryFs, InMemoryGit } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const GITHUB_URL = "https://github.com/acme/demo.git";

const customConfig = {
  checks: [{ name: "test", kind: "test", command: "npm test" }],
  coverageTarget: 85,
  secretScan: false,
  versionFiles: ["package.json"],
  initialVersion: "v1.2.3",
} satisfies LoomCodeConfig;

function setup(remotes: string[] = [GITHUB_URL]) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  const git = new InMemoryGit(ROOT, remotes);
  return { fs, git };
}

describe("app/init", () => {
  it("creates the LoomCode layout on a fresh GitHub-backed repository", async () => {
    const { fs, git } = setup();
    const result = await initProject({ fs, git }, `${ROOT}/nested/dir`);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.root, ROOT);
    assert.deepEqual(result.created, ["loomcode.config.json", ".loomcode/", ".loomcode/evidence/"]);
    assert.deepEqual(result.preserved, []);
    assert.equal(result.gitignoreUpdated, true);

    assert.equal(fs.file(`${ROOT}/loomcode.config.json`), serializeConfig(createDefaultConfig()));
    assert.equal(fs.file(`${ROOT}/.gitignore`), ".loomcode/\n");
    assert.equal(fs.dirs.has(`${ROOT}/.loomcode`), true);
    assert.equal(fs.dirs.has(`${ROOT}/.loomcode/evidence`), true);
    assert.equal(fs.file(`${ROOT}/.loomcode/state.json`), undefined);
  });

  it("resolves the repository root through the Git port", async () => {
    const { fs, git } = setup();
    await initProject({ fs, git }, "/repo/subdir");
    assert.deepEqual(git.calls.getRepositoryRoot, ["/repo/subdir"]);
    assert.deepEqual(git.calls.getRemotes, [ROOT]);
  });

  it("accepts a unique GitHub remote alongside a non-GitHub remote", async () => {
    const { fs, git } = setup(["https://gitlab.com/acme/demo.git", "git@github.com:acme/demo.git"]);
    const result = await initProject({ fs, git }, ROOT);
    assert.equal(result.ok, true);
  });

  it("rejects multiple GitHub remotes and non-GitHub push URLs", async () => {
    const multiFs = new InMemoryFs();
    multiFs.seedDir(ROOT);
    const multiGit = new InMemoryGit(ROOT, [GITHUB_URL, "git@github.com:acme/other.git"]);
    const multiResult = await initProject({ fs: multiFs, git: multiGit }, ROOT);
    assert.equal(multiResult.ok, false);
    assert.match(multiResult.ok ? "" : multiResult.message, /multiple github remotes/i);

    const mixedFs = new InMemoryFs();
    mixedFs.seedDir(ROOT);
    const mixedGit = new InMemoryGit(ROOT, [], {
      remotes: [
        {
          name: "origin",
          fetchUrls: [GITHUB_URL],
          pushUrls: ["https://gitlab.com/acme/demo.git"],
        },
      ],
    });
    const mixedResult = await initProject({ fs: mixedFs, git: mixedGit }, ROOT);
    assert.equal(mixedResult.ok, false);
    assert.match(mixedResult.ok ? "" : mixedResult.message, /github remote/i);
  });

  it("appends to an existing .gitignore without losing content", async () => {
    const { fs, git } = setup();
    const before = "node_modules/\n.env";
    fs.seedFile(`${ROOT}/.gitignore`, before);
    const result = await initProject({ fs, git }, ROOT);
    assert.equal(result.ok, true);
    assert.equal(fs.file(`${ROOT}/.gitignore`), "node_modules/\n.env\n.loomcode/\n");
  });

  it("treats existing ignore variants as already ignoring .loomcode", async () => {
    for (const line of [".loomcode/", ".loomcode", "/.loomcode/", "/.loomcode"]) {
      const { fs, git } = setup();
      const before = `node_modules/\n${line}\n`;
      fs.seedFile(`${ROOT}/.gitignore`, before);
      const result = await initProject({ fs, git }, ROOT);
      assert.equal(result.ok, true);
      if (!result.ok) continue;
      assert.equal(result.gitignoreUpdated, false);
      assert.equal(fs.file(`${ROOT}/.gitignore`), before);
    }
  });

  it("is idempotent on re-run and preserves existing config and evidence bytes", async () => {
    const { fs, git } = setup();
    const configText = JSON.stringify(customConfig, null, 4) + "\n";
    const evidenceText = '{"kept":true}\n';
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);
    fs.seedFile(`${ROOT}/.gitignore`, ".loomcode/\n");
    fs.seedFile(`${ROOT}/.loomcode/evidence/story-1/note.json`, evidenceText);

    const writesBefore = fs.writeLog.length;
    const result = await initProject({ fs, git }, ROOT);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.created, []);
    assert.deepEqual(result.preserved, [
      "loomcode.config.json",
      ".loomcode/",
      ".loomcode/evidence/",
    ]);
    assert.equal(result.gitignoreUpdated, false);
    assert.equal(fs.file(`${ROOT}/loomcode.config.json`), configText);
    assert.equal(fs.file(`${ROOT}/.loomcode/evidence/story-1/note.json`), evidenceText);
    assert.equal(fs.writeLog.length, writesBefore);
  });

  it("fills missing directories when config already exists", async () => {
    const { fs, git } = setup();
    fs.seedFile(`${ROOT}/loomcode.config.json`, serializeConfig(customConfig));
    fs.seedDir(`${ROOT}/.loomcode`);
    const result = await initProject({ fs, git }, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.created, [".loomcode/evidence/"]);
    assert.deepEqual(result.preserved, ["loomcode.config.json", ".loomcode/"]);
    assert.equal(result.gitignoreUpdated, true);
  });

  it("fails without writes when not in a Git repository", async () => {
    const fs = new InMemoryFs();
    fs.seedDir(ROOT);
    const git = new InMemoryGit(null, [GITHUB_URL]);
    const result = await initProject({ fs, git }, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /not a git repository/i);
    assert.deepEqual([...fs.files.keys()], []);
    assert.deepEqual([...fs.dirs], [ROOT]);
  });

  it("fails without writes when there is no GitHub remote", async () => {
    for (const remotes of [[], ["https://gitlab.com/acme/demo.git"]]) {
      const { fs, git } = setup(remotes);
      const result = await initProject({ fs, git }, ROOT);
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.match(result.message, /github remote/i);
      assert.deepEqual([...fs.files.keys()], []);
      assert.equal(fs.dirs.has(`${ROOT}/.loomcode`), false);
    }
  });

  it("fails closed on an invalid existing config before writing anything", async () => {
    for (const bad of [
      "{ not json",
      JSON.stringify({ checks: [] }),
      JSON.stringify({ ...customConfig, checks: [{ name: "lint", kind: "lint", command: "x" }] }),
    ]) {
      const { fs, git } = setup();
      fs.seedFile(`${ROOT}/loomcode.config.json`, bad);
      const result = await initProject({ fs, git }, ROOT);
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.match(result.message, /loomcode\.config\.json/i);
      assert.equal(fs.file(`${ROOT}/loomcode.config.json`), bad);
      assert.equal(fs.file(`${ROOT}/.gitignore`), undefined);
      assert.equal(fs.dirs.has(`${ROOT}/.loomcode`), false);
    }
  });

  it("records confirmed checks in a fresh config", async () => {
    const { fs, git } = setup();
    const result = await initProject({ fs, git }, ROOT, {
      checks: [
        { name: "unit", kind: "test", command: "  cargo test  " },
        { name: "clippy", kind: "lint", command: "cargo clippy --all-targets" },
      ],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.recordedChecks, [
      { name: "unit", kind: "test", command: "cargo test" },
      { name: "clippy", kind: "lint", command: "cargo clippy --all-targets" },
    ]);
    assert.deepEqual(result.updated, []);
    assert.equal(
      fs.file(`${ROOT}/loomcode.config.json`),
      serializeConfig({
        ...createDefaultConfig(),
        checks: [
          { name: "unit", kind: "test", command: "cargo test" },
          { name: "clippy", kind: "lint", command: "cargo clippy --all-targets" },
        ],
      }),
    );
  });

  it("populates empty checks on re-run while preserving other settings and evidence", async () => {
    const { fs, git } = setup();
    const existing = {
      checks: [],
      coverageTarget: 85,
      secretScan: false,
      versionFiles: ["Cargo.toml"],
      initialVersion: "v2.0.0",
    };
    fs.seedFile(`${ROOT}/loomcode.config.json`, JSON.stringify(existing, null, 4) + "\n");
    fs.seedFile(`${ROOT}/.gitignore`, ".loomcode/\n");
    fs.seedFile(`${ROOT}/.loomcode/evidence/2/note.json`, '{"kept":true}\n');

    const result = await initProject({ fs, git }, ROOT, {
      checks: [{ name: "test", kind: "test", command: "cargo test" }],
    });

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.updated, ["loomcode.config.json"]);
    assert.deepEqual(result.recordedChecks, [
      { name: "test", kind: "test", command: "cargo test" },
    ]);
    assert.equal(
      fs.file(`${ROOT}/loomcode.config.json`),
      serializeConfig({
        ...existing,
        checks: [{ name: "test", kind: "test", command: "cargo test" }],
      }),
    );
    const updated = parseConfig(fs.file(`${ROOT}/loomcode.config.json`) ?? "");
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    assert.equal(updated.config.coverageTarget, 85);
    assert.equal(updated.config.secretScan, false);
    assert.deepEqual(updated.config.versionFiles, ["Cargo.toml"]);
    assert.equal(updated.config.initialVersion, "v2.0.0");
    assert.equal(fs.file(`${ROOT}/.loomcode/evidence/2/note.json`), '{"kept":true}\n');
  });

  it("never replaces existing non-empty checks", async () => {
    const { fs, git } = setup();
    const configText = serializeConfig(customConfig);
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);

    const result = await initProject({ fs, git }, ROOT, {
      checks: [{ name: "test", kind: "test", command: "cargo test" }],
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /already has checks/i);
    assert.equal(fs.file(`${ROOT}/loomcode.config.json`), configText);
    assert.equal(fs.file(`${ROOT}/.gitignore`), undefined);
    assert.equal(fs.dirs.has(`${ROOT}/.loomcode`), false);
  });

  it("fails closed on invalid incoming checks without writing anything", async () => {
    const cases = [
      [{ name: "lint", kind: "lint", command: "cargo clippy" }],
      [{ name: "test", kind: "bogus", command: "cargo test" }],
      [
        { name: "test", kind: "test", command: "cargo test" },
        { name: "test", kind: "lint", command: "cargo clippy" },
      ],
    ];
    for (const checks of cases) {
      const { fs, git } = setup();
      const result = await initProject({ fs, git }, ROOT, { checks });
      assert.equal(result.ok, false);
      assert.equal(fs.file(`${ROOT}/loomcode.config.json`), undefined);
      assert.equal(fs.file(`${ROOT}/.gitignore`), undefined);
      assert.equal(fs.dirs.has(`${ROOT}/.loomcode`), false);
    }
  });

  it("leaves an existing empty-checks config byte-identical when no checks are supplied", async () => {
    const { fs, git } = setup();
    const configText = JSON.stringify({ ...customConfig, checks: [] }, null, 4) + "\n";
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);
    const writesBefore = fs.writeLog.length;

    const result = await initProject({ fs, git }, ROOT);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.recordedChecks, []);
    assert.deepEqual(result.updated, []);
    assert.equal(fs.file(`${ROOT}/loomcode.config.json`), configText);
    assert.deepEqual(fs.writeLog.slice(writesBefore), [`${ROOT}/.gitignore`]);
  });

  it("rejects symlinks and wrong entry kinds without writing anything", async () => {
    const symlinkConfig = setup();
    symlinkConfig.fs.seedSymlink(`${ROOT}/loomcode.config.json`, "/outside/config.json");
    const symlinkConfigResult = await initProject(symlinkConfig, ROOT);
    assert.equal(symlinkConfigResult.ok, false);
    assert.match(
      symlinkConfigResult.ok ? "" : symlinkConfigResult.message,
      /regular file.*symlink/i,
    );
    assert.equal(symlinkConfig.fs.writeLog.length, 0);

    const symlinkGitignore = setup();
    symlinkGitignore.fs.seedSymlink(`${ROOT}/.gitignore`, "/outside/.gitignore");
    const symlinkGitignoreResult = await initProject(symlinkGitignore, ROOT);
    assert.equal(symlinkGitignoreResult.ok, false);
    assert.match(
      symlinkGitignoreResult.ok ? "" : symlinkGitignoreResult.message,
      /regular file.*symlink/i,
    );
    assert.equal(symlinkGitignore.fs.writeLog.length, 0);

    const fileStateDir = setup();
    fileStateDir.fs.seedFile(`${ROOT}/.loomcode`, "not a dir\n");
    const fileStateDirResult = await initProject(fileStateDir, ROOT);
    assert.equal(fileStateDirResult.ok, false);
    assert.match(fileStateDirResult.ok ? "" : fileStateDirResult.message, /directory.*file/i);
    assert.equal(fileStateDir.fs.writeLog.length, 0);

    const symlinkEvidenceDir = setup();
    symlinkEvidenceDir.fs.seedDir(`${ROOT}/.loomcode`);
    symlinkEvidenceDir.fs.seedSymlink(`${ROOT}/.loomcode/evidence`, "/outside/evidence");
    const symlinkEvidenceResult = await initProject(symlinkEvidenceDir, ROOT);
    assert.equal(symlinkEvidenceResult.ok, false);
    assert.match(
      symlinkEvidenceResult.ok ? "" : symlinkEvidenceResult.message,
      /directory.*symlink/i,
    );
    assert.equal(symlinkEvidenceDir.fs.writeLog.length, 0);
  });

  it("fails closed when git or fs calls throw", async () => {
    const rootFail = setup();
    rootFail.git.rootError = "git broken";
    const rootResult = await initProject(rootFail, ROOT);
    assert.equal(rootResult.ok, false);
    assert.match(
      rootResult.ok ? "" : rootResult.message,
      /Cannot resolve repository root: git broken/,
    );

    const remoteFail = setup();
    remoteFail.git.remotesError = "config failed";
    const remoteResult = await initProject(remoteFail, ROOT);
    assert.equal(remoteResult.ok, false);
    assert.match(
      remoteResult.ok ? "" : remoteResult.message,
      /Cannot read Git remotes: config failed/,
    );

    const fsInspectFail = setup();
    fsInspectFail.fs.entryKindError = "EACCES";
    const fsInspectResult = await initProject(fsInspectFail, ROOT);
    assert.equal(fsInspectResult.ok, false);
    assert.match(
      fsInspectResult.ok ? "" : fsInspectResult.message,
      /Cannot inspect loomcode\.config\.json: EACCES/,
    );

    const fsWriteFail = setup();
    fsWriteFail.fs.writeError = "ENOSPC";
    const fsWriteResult = await initProject(fsWriteFail, ROOT);
    assert.equal(fsWriteResult.ok, false);
    assert.match(
      fsWriteResult.ok ? "" : fsWriteResult.message,
      /Failed to initialize LoomCode layout: ENOSPC/,
    );
  });
});
