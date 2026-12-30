import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("push command and design surface", () => {
  it("documents the push CLI and basic secret scan in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /loomcode push/);
    assert.match(readme, /src\/cli\.ts" push/);
    assert.match(readme, /secretScan/);
    assert.match(readme, /never echoes|does not echo|never echo/i);
    assert.match(readme, /basic|not a replacement|not.*replacement/i);
  });

  it("tells the story skill to push task branches through the secret-scanned CLI", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /src\/cli\.ts" push/);
    assert.match(skill, /secret-scanned push|pre-push secret scan/i);
    assert.match(skill, /never (?:run|use) (?:a )?(?:raw )?`?git push`?/i);
  });

  it("records the non-obvious push and secret-scan decisions in docs/design/push.md", async () => {
    const design = await read("docs/design/push.md");
    assert.match(design, /core\/secret-scan/);
    assert.match(design, /app\/push/);
    assert.match(design, /ports\/git/);
    assert.match(design, /getDiff/);
    assert.match(design, /gitleaks/i);
    assert.match(design, /MIT/);
    assert.match(design, /THIRD_PARTY_NOTICES/);
    assert.match(design, /context-window|context window/i);
    assert.match(design, /generic-api-key/);
    assert.match(design, /never echo|without echoing/i);
    assert.match(design, /secretScan/);
    assert.match(design, /docs\/\*|docs branch|Story 10/i);
  });

  it("attributes ported gitleaks rules in THIRD_PARTY_NOTICES", async () => {
    const notices = await read("THIRD_PARTY_NOTICES.md");
    assert.match(notices, /gitleaks/i);
    assert.match(notices, /MIT License/);
    assert.match(notices, /Copyright \(c\) 2019 Zachary Rice/);
    assert.match(notices, /secret-scan|rules/i);
  });
});
