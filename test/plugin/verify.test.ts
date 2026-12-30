import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("verify CLI and design surface", () => {
  it("documents the verify CLI in README and design notes", async () => {
    const readme = await read("README.md");
    assert.match(readme, /loomcode verify/);
    assert.match(readme, /src\/cli\.ts" verify/);
    const design = await read("docs/design/evidence.md");
    assert.match(design, /core\/evidence/);
    assert.match(design, /app\/verify/);
    assert.match(design, /ProcessPort/);
    assert.match(design, /ClockPort/);
    assert.match(design, /configHash/);
    assert.match(design, /story-mismatch/);
    assert.match(design, /Missing evidence directories are\s+created after the checks/i);
    assert.match(design, /current branch/);
  });
});

describe("red-test verify surface", () => {
  it("documents the red-test mode in README and design notes", async () => {
    const readme = await read("README.md");
    assert.match(readme, /verify --red/);
    const design = await read("docs/design/evidence.md");
    assert.match(design, /red\.json/);
    assert.match(design, /verifyRedStory/);
    assert.match(design, /red-not-ancestor/);
    assert.match(design, /failedChecks/);
  });
});
