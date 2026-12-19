import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { loadCoreModule, repoRoot } from "../helpers/fixtures.ts";

interface ConfigModule {
  parseProjectConfig(raw: unknown): { checks: Array<{ name: string }>; repository: string };
}

interface ChangelogModule {
  collectReleaseNotes(root: string): Array<{ version: string; notes: string }>;
  renderChangelog(entries: ReadonlyArray<{ version: string; notes: string }>): string;
}

test("baseline project config loads and CHANGELOG.md is in sync", async () => {
  const configPath = resolve(repoRoot, ".loom/config.json");
  assert.ok(existsSync(configPath), ".loom/config.json must exist");
  const configMod = await loadCoreModule<ConfigModule>("src/core/config.ts");
  const config = configMod.parseProjectConfig(
    JSON.parse(readFileSync(configPath, "utf8")) as unknown,
  );
  assert.equal(config.repository, "silicaloom/loomcode");
  assert.equal(config.checks.length, 8);

  const changelogMod = await loadCoreModule<ChangelogModule>("src/core/changelog.ts");
  const expected = changelogMod.renderChangelog(changelogMod.collectReleaseNotes(repoRoot));
  assert.equal(readFileSync(resolve(repoRoot, "CHANGELOG.md"), "utf8"), expected);
});
