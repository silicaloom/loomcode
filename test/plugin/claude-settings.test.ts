import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("Claude settings scaffolding documentation", () => {
  it("documents init scaffolding and guard coverage in README", async () => {
    const readme = await read("README.md");
    const initRow = readme.split("\n").find((line) => line.includes("`/loomcode:init`"));
    assert.ok(initRow, "README lists /loomcode:init");
    assert.match(initRow, /\.claude\/settings\.json/);
    assert.match(readme, /\.claude\/settings\.json/);
    assert.match(readme, /\.claude\/settings\.local\.json/);
    assert.match(readme, /permissions\.ask/);
    assert.match(readme, /Bash\(node \*src\/cli\.ts\*approve\*\)/);
    assert.match(readme, /Bash\(node \*src\/cli\.ts\*release\*\)/);
    assert.match(readme, /Bash\(git push\*\)/);
    assert.match(readme, /Bash\(gh pr merge\*\)/);
    assert.match(readme, /append|merge/i);
    assert.match(readme, /preserv/i);
  });

  it("documents CLI ownership and skip behavior in the init skill", async () => {
    const skill = await read("skills/init/SKILL.md");
    assert.match(skill, /\.claude\/settings\.json/);
    assert.match(skill, /permissions\.ask/);
    assert.match(skill, /created.*updated.*preserved/i);
    assert.match(skill, /--check/);
    assert.match(skill, /task\/\*/);
    assert.match(skill, /skips?/i);
    assert.match(skill, /fail(?:s)? closed/i);
    assert.match(skill, /symlink/i);
    assert.match(skill, /do not (?:edit|write)/i);
  });

  it("records the non-obvious settings decisions in design notes", async () => {
    const design = await read("docs/design/claude-settings.md");
    assert.match(design, /src\/hosts\/claude-code\//);
    assert.match(design, /permissions\.ask/);
    assert.match(design, /Bash\(node \*src\/cli\.ts\*approve\*\)/);
    assert.match(design, /Bash\(git push\*\)/);
    assert.match(design, /duplicat|deduplicat/i);
    assert.match(design, /fail(?:s)? closed/i);
    assert.match(design, /symlink/i);
    assert.match(design, /shouldSkipClaudeSettings/);
    assert.match(design, /PreToolUse/);
    assert.match(design, /\.claude\/settings\.local\.json/);

    const initDesign = await read("docs/design/init.md");
    assert.match(initDesign, /\.claude\/settings\.json/);
    assert.match(initDesign, /claude-settings\.md/);

    const approvalDesign = await read("docs/design/approval.md");
    assert.match(approvalDesign, /PreToolUse[\s\S]*\.claude\/settings\.local\.json/);
  });
});
