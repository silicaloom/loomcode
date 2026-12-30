import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("story command and skill", () => {
  it("exposes /loomcode:story as a command wired to the story skill", async () => {
    const command = await read("commands/story.md");
    assert.match(command, /^---\ndescription: .+\n---\n/);
    assert.match(command, /loomcode:story/);
    assert.match(command, /\$ARGUMENTS/);
    assert.match(command, /--version/);
    assert.doesNotMatch(command, /disable-model-invocation:\s*true/);

    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /^---\nname: story\ndescription: .+\n---\n/);
  });

  it("invokes the deterministic story CLI and reports the result", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /src\/cli\.ts"\s+story/);
    assert.match(skill, /--version/);
    assert.match(skill, /--version v0\.2\.0/);
    assert.match(skill, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/src\/cli\.ts" story/);
    assert.match(skill, /ask the developer for it|wait for their answer/i);
    assert.match(skill, /never invent or reuse a version/i);
    assert.match(skill, /first release cycle.*omit `--version`|omit `--version`.*initialVersion/is);
    assert.match(skill, /only one story runs at a time/i);
    assert.match(skill, /report and stop/i);
    assert.match(skill, /task branch/);
    assert.match(skill, /release\/vX\.Y\.Z/);
    assert.match(skill, /all backlog stories are complete/i);
  });

  it("keeps the skill deterministic about gates, state, and approvals", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /approval must be approved/i);
    assert.match(skill, /working tree must be clean/i);
    assert.match(skill, /detached HEAD/i);
    assert.match(skill, /story may already be in progress/i);
    assert.match(skill, /incomplete release run/i);
    assert.match(skill, /docs\/backlog\.md/);
    assert.match(skill, /exactly one GitHub remote/i);
    assert.match(skill, /at most one `release\/vX\.Y\.Z` branch/i);
    assert.match(skill, /LoomCode-Story: <id>/);
    assert.match(skill, /never from local|never reuse local/i);
    assert.match(skill, /never call or invoke the developer-only approve or release/i);
    assert.doesNotMatch(skill, /src\/cli\.ts"?\s+(?:approve|release)\b/);
    assert.match(skill, /do not edit `docs\/backlog\.md`/i);
    assert.match(skill, /\.loomcode\/state\.json/);
    assert.match(skill, /show the exact error and stop/i);
    assert.match(skill, /then stop/i);
  });

  it("documents /loomcode:story as available in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /\|\s*`\/loomcode:story`\s*\|\s*Available\s*\|/);
  });

  it("records the non-obvious story decisions in docs/design/story.md", async () => {
    const design = await read("docs/design/story.md");
    assert.match(design, /core\/version/);
    assert.match(design, /core\/state/);
    assert.match(design, /app\/story/);
    assert.match(design, /app\/github-remote/);
    assert.match(design, /GitHubPort/);
    assert.match(design, /required columns `#`, `Story`, and `Type`/);
    assert.match(design, /extra columns/i);
    assert.match(design, /escaped pipes/i);
    assert.match(design, /fail(s)? closed/i);
    assert.match(design, /highest-semver `vX\.Y\.Z` tag on that remote reachable/i);
    assert.match(design, /none is reachable/i);
    assert.match(design, /first-parent/i);
    assert.match(design, /two parents|two or more parents/i);
    assert.match(design, /paragraph-scoped/i);
    assert.match(design, /trailer block/i);
    assert.match(design, /multiple\s+trailers/i);
    assert.match(design, /Story 3/);
    assert.match(design, /initialVersion/);
    assert.match(design, /strictly greater/i);
    assert.match(design, /fast-forward only/i);
    assert.match(design, /ahead of or diverged/i);
    assert.match(design, /task\/<id>-<slug>/);
    assert.match(design, /schemaVersion: 1/);
    assert.match(design, /rollback/i);
    assert.match(design, /all-complete/i);
    assert.match(design, /--version <value>/);
  });
});

describe("story skill TDD loop", () => {
  it("enforces just-in-time design, red-test evidence, green, and mandatory refactor", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /just-in-time/i);
    assert.match(skill, /docs\/design\/<module>\.md/);
    assert.match(skill, /red-test/i);
    assert.match(skill, /verify --red/);
    assert.match(skill, /src\/cli\.ts" verify --red/);
    assert.match(skill, /record.*red|red-test evidence/i);
    assert.match(skill, /green/i);
    assert.match(skill, /refactor/i);
    assert.match(skill, /mandatory/i);
    assert.match(skill, /behavior/);
    assert.match(skill, /refactor.*docs|docs.*refactor/i);
    assert.match(skill, /exempt/i);
    assert.doesNotMatch(skill, /src\/cli\.ts"?\s+tdd\b/);
  });

  it("handles greenfield projects by scaffolding and recording checks before red", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /greenfield/i);
    assert.match(skill, /scaffold/i);
    assert.match(skill, /developer confirmation|confirm/i);
    assert.match(skill, /src\/cli\.ts" init/);
    assert.match(skill, /--check/);
    assert.match(skill, /before (?:creating )?red|red-test evidence/i);
    assert.match(skill, /at least one.*test|test.*check/i);
  });
});
