import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { initProject } from "../../src/app/init.ts";
import { serializeConfig, createDefaultConfig } from "../../src/core/config.ts";
import { InMemoryFs, InMemoryGit } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const GITHUB_URL = "https://github.com/acme/demo.git";

const customConfig = {
  checks: [{ name: "test", kind: "test", command: "npm test" }],
  coverageTarget: 85,
  secretScan: false,
  versionFiles: ["package.json"],
  initialVersion: "v1.2.3",
};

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
    assert.deepEqual(git.calls.getRemoteUrls, [ROOT]);
  });

  it("accepts any remote pointing at GitHub", async () => {
    const { fs, git } = setup(["https://gitlab.com/acme/demo.git", "git@github.com:acme/demo.git"]);
    const result = await initProject({ fs, git }, ROOT);
    assert.equal(result.ok, true);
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
    for (const bad of ["{ not json", JSON.stringify({ checks: [] })]) {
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
});
