import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadCoreModule } from "../helpers/fixtures.ts";

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

interface ReleaseNoteEntry {
  version: string;
  notes: string;
}

interface ChangelogModule {
  parseReleaseVersion(version: string): ParsedVersion | null;
  compareReleaseVersionsDesc(left: string, right: string): number;
  collectReleaseNotes(repoRoot: string): ReleaseNoteEntry[];
  renderChangelog(entries: readonly ReleaseNoteEntry[]): string;
  checkChangelog(repoRoot: string): { matches: boolean; expected: string; actual: string | null };
  writeChangelog(repoRoot: string): string;
  ChangelogError: new (message: string) => Error & { code: string };
}

async function loadChangelogModule(): Promise<ChangelogModule> {
  return loadCoreModule<ChangelogModule>("src/core/changelog.ts");
}

function withTempRepo(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "loomcode-changelog-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeNotes(root: string, version: string, content: string): void {
  const dir = join(root, ".loom", "releases", version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "release-notes.md"), content, "utf8");
}

test("parseReleaseVersion accepts vMAJOR.MINOR.PATCH and rejects other names", async () => {
  const mod = await loadChangelogModule();
  assert.deepEqual(mod.parseReleaseVersion("v1.2.3"), {
    major: 1,
    minor: 2,
    patch: 3,
    raw: "v1.2.3",
  });
  assert.deepEqual(mod.parseReleaseVersion("v01.002.0003"), {
    major: 1,
    minor: 2,
    patch: 3,
    raw: "v01.002.0003",
  });
  for (const invalid of ["1.2.3", "v1.2", "v1.2.3-rc.1", "v1.2.x", "release/v1.2.3", ""]) {
    assert.equal(mod.parseReleaseVersion(invalid), null);
  }
});

test("compareReleaseVersionsDesc orders numerically and tie-breaks by full version string", async () => {
  const mod = await loadChangelogModule();
  assert.ok(mod.compareReleaseVersionsDesc("v2.0.0", "v1.10.0") < 0);
  assert.ok(mod.compareReleaseVersionsDesc("v1.10.0", "v1.9.0") < 0);
  assert.ok(mod.compareReleaseVersionsDesc("v1.9.0", "v1.10.0") > 0);
  assert.ok(mod.compareReleaseVersionsDesc("v1.0.1", "v1.0.10") > 0);
  assert.ok(mod.compareReleaseVersionsDesc("v01.0.0", "v1.0.0") > 0);
  assert.ok(mod.compareReleaseVersionsDesc("v1.0.0", "v01.0.0") < 0);
  assert.equal(mod.compareReleaseVersionsDesc("v1.0.0", "v1.0.0"), 0);

  const unsorted = ["v0.9.0", "v1.10.0", "v1.9.0", "v2.0.0", "v1.9.1"];
  const sorted = [...unsorted].sort((left, right) => mod.compareReleaseVersionsDesc(left, right));
  assert.deepEqual(sorted, ["v2.0.0", "v1.10.0", "v1.9.1", "v1.9.0", "v0.9.0"]);

  assert.throws(
    () => mod.compareReleaseVersionsDesc("latest", "v1.0.0"),
    (error: unknown) => (error as { code?: string }).code === "CHANGELOG_INVALID",
  );
  assert.throws(
    () => mod.compareReleaseVersionsDesc("v1.0.0", "bad"),
    (error: unknown) => error instanceof mod.ChangelogError,
  );
});

test("collectReleaseNotes includes only version directories with release notes, newest first", async () => {
  const mod = await loadChangelogModule();
  withTempRepo((root) => {
    assert.deepEqual(mod.collectReleaseNotes(root), []);
    mkdirSync(join(root, ".loom", "releases"), { recursive: true });
    assert.deepEqual(mod.collectReleaseNotes(root), []);

    writeNotes(root, "v0.9.0", "  Legacy notes\n");
    writeNotes(root, "v1.10.0", "Ten release\n");
    writeNotes(root, "v1.9.0", "Nine release\n");
    writeNotes(root, "v2.0.0", "Two release\n");
    mkdirSync(join(root, ".loom", "releases", "v3.0.0"), { recursive: true });
    mkdirSync(join(root, ".loom", "releases", "future"), { recursive: true });
    writeFileSync(join(root, ".loom", "releases", "future", "release-notes.md"), "ignored", "utf8");
    writeFileSync(join(root, ".loom", "releases", "README.md"), "ignored", "utf8");

    const entries = mod.collectReleaseNotes(root);
    assert.deepEqual(
      entries.map((entry) => entry.version),
      ["v2.0.0", "v1.10.0", "v1.9.0", "v0.9.0"],
    );
    assert.equal(entries[3].notes, "Legacy notes");
  });
});

test("collectReleaseNotes propagates non-ENOENT filesystem errors", async () => {
  const mod = await loadChangelogModule();
  withTempRepo((root) => {
    mkdirSync(join(root, ".loom"), { recursive: true });
    writeFileSync(join(root, ".loom", "releases"), "not a directory", "utf8");
    assert.throws(
      () => mod.collectReleaseNotes(root),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOTDIR",
    );
  });
});

test("renderChangelog deterministically orders sections and handles empty notes and no releases", async () => {
  const mod = await loadChangelogModule();
  assert.equal(mod.renderChangelog([]), "# Changelog\n");

  const rendered = mod.renderChangelog([
    { version: "v0.9.0", notes: "  Old entry  \n" },
    { version: "v1.0.0", notes: "" },
    { version: "v1.10.0", notes: "New entry\n\n- detail" },
  ]);
  assert.equal(
    rendered,
    [
      "# Changelog",
      "",
      "## v1.10.0",
      "",
      "New entry",
      "",
      "- detail",
      "",
      "## v1.0.0",
      "",
      "## v0.9.0",
      "",
      "Old entry",
      "",
    ].join("\n"),
  );

  assert.throws(
    () => mod.renderChangelog([{ version: "invalid", notes: "x" }]),
    (error: unknown) => error instanceof mod.ChangelogError,
  );
});

test("checkChangelog detects missing file, drift, and up-to-date output", async () => {
  const mod = await loadChangelogModule();
  withTempRepo((root) => {
    writeNotes(root, "v1.0.0", "Release one");
    const missing = mod.checkChangelog(root);
    assert.equal(missing.matches, false);
    assert.equal(missing.actual, null);
    assert.match(missing.expected, /## v1\.0\.0/);

    writeFileSync(join(root, "CHANGELOG.md"), "stale content\n", "utf8");
    const drifted = mod.checkChangelog(root);
    assert.equal(drifted.matches, false);
    assert.equal(drifted.actual, "stale content\n");

    const expected = mod.writeChangelog(root);
    assert.equal(expected, mod.checkChangelog(root).expected);
    assert.equal(readFileSync(join(root, "CHANGELOG.md"), "utf8"), expected);
    assert.equal(mod.checkChangelog(root).matches, true);
  });
});
