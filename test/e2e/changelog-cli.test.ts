import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { repoRoot } from "../helpers/fixtures.ts";

const script = resolve(repoRoot, "scripts/changelog.mjs");

function runScript(args: string[], cwd = repoRoot) {
  return spawnSync("node", [script, ...args], { cwd, encoding: "utf8" });
}

function createTempRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "loomcode-cli-"));
  mkdirSync(join(root, ".loom", "releases", "v0.1.0"), { recursive: true });
  writeFileSync(
    join(root, ".loom", "releases", "v0.1.0", "release-notes.md"),
    "Initial release notes\n",
    "utf8",
  );
  mkdirSync(join(root, ".loom", "releases", "v1.0.0"), { recursive: true });
  writeFileSync(
    join(root, ".loom", "releases", "v1.0.0", "release-notes.md"),
    "Next release notes\n",
    "utf8",
  );
  return root;
}

test("changelog --write generates deterministic CHANGELOG.md and --check verifies it", () => {
  const root = createTempRepo();
  try {
    const missing = runScript(["--check", "--root", root]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /CHANGELOG\.md/);

    const write = runScript(["--write", "--root", root]);
    assert.equal(write.status, 0, write.stderr);
    assert.match(write.stdout, /Wrote CHANGELOG\.md/);
    const generated = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    assert.equal(
      generated,
      "# Changelog\n\n## v1.0.0\n\nNext release notes\n\n## v0.1.0\n\nInitial release notes\n",
    );

    const check = runScript(["--check", "--root", root]);
    assert.equal(check.status, 0, check.stderr);
    assert.match(check.stdout, /up to date/i);

    writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\nhand edited\n", "utf8");
    const drift = runScript(["--check", "--root", root]);
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /out of date|does not match/i);

    writeFileSync(
      join(root, ".loom", "releases", "v0.1.0", "release-notes.md"),
      "Updated notes\n",
      "utf8",
    );
    const notesDrift = runScript(["--check", "--root", root]);
    assert.equal(notesDrift.status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("changelog CLI rejects invalid arguments with usage guidance", () => {
  const cases: string[][] = [
    [],
    ["--write", "--check"],
    ["--unknown"],
    ["--write", "--root"],
  ];
  for (const args of cases) {
    const result = runScript(args);
    assert.equal(result.status, 2, `args ${args.join(" ")} should exit 2`);
    assert.match(result.stderr, /Usage:/);
  }
});
