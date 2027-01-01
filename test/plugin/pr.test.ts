import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("story PR command and design surface", () => {
  it("documents the pr CLI, notes input, evidence gates, and idempotency in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /loomcode pr/);
    assert.match(readme, /src\/cli\.ts" pr/);
    assert.match(readme, /--notes-file/);
    assert.match(readme, /Implementation notes/);
    assert.match(readme, /Acceptance criteria mapping/);
    assert.match(readme, /Verification evidence/);
    assert.match(readme, /commit SHA/i);
    assert.match(readme, /config hash/i);
    assert.match(readme, /per-check\s+results|check results?/i);
    assert.match(readme, /updates? (?:the )?(?:same|existing) (?:open )?pull request|idempotent/i);
    assert.match(readme, /fails? closed/i);
  });

  it("tells the story skill to open or update the story PR after pushing", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /src\/cli\.ts" pr/);
    assert.match(skill, /--notes-file -/);
    assert.match(skill, /Implementation notes/);
    assert.match(skill, /Acceptance criteria mapping/);
    assert.match(skill, /separate step/i);
    assert.match(skill, /implementation notes/i);
  });

  it("records the non-obvious PR decisions in docs/design/pr.md", async () => {
    const design = await read("docs/design/pr.md");
    assert.match(design, /core\/pr-body/);
    assert.match(design, /app\/pr/);
    assert.match(design, /ports\/github/);
    assert.match(design, /updatePullRequest/);
    assert.match(design, /getRemoteBranchSha/);
    assert.match(design, /verification evidence/i);
    assert.match(design, /red-test evidence/i);
    assert.match(design, /config hash/i);
    assert.match(design, /fails? closed/i);
    assert.match(design, /Story 10|--docs/);
    assert.match(design, /deterministic/i);
    assert.match(design, /Implementation notes/);
    assert.match(design, /Acceptance criteria mapping/);
    assert.match(design, /protected/i);
    assert.match(design, /task\/\*/);
    assert.match(design, /release base/i);
  });

  it("records the shared protected-path guard decisions in docs/design/protected-paths.md", async () => {
    const design = await read("docs/design/protected-paths.md");
    assert.match(design, /core\/protected-paths/);
    assert.match(design, /app\/task-diff-guard/);
    assert.match(design, /docs\/backlog\.md/);
    assert.match(design, /\.claude\/settings\.local\.json/);
    assert.match(design, /\.loomcode\//);
    assert.match(design, /loomcode\.config\.json/);
    assert.match(design, /greenfield/i);
    assert.match(design, /case-insensitive/i);
    assert.match(design, /fail(?:s|ing)? closed/i);
  });
});
