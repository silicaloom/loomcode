import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("docs-only flow documentation and design surface", () => {
  it("documents the docs-only push and PR flow in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /pr --docs/);
    assert.match(readme, /docs\/\*/);
    assert.match(readme, /\.claude\/CLAUDE\.md/);
    assert.match(readme, /README\.md/);
    assert.match(readme, /commands\//);
    assert.match(readme, /skills\//);
    assert.match(readme, /agents\//);
    assert.match(readme, /release\/vX\.Y\.Z/);
    assert.match(readme, /\/loomcode:approve/);
    assert.match(readme, /warns?/i);
    assert.match(readme, /Editing `docs\/backlog\.md` alone does not warn or invalidate approval/);
    assert.match(readme, /legacy\s+four-key/i);
    assert.match(readme, /does not merge|never merges/i);
    assert.doesNotMatch(readme, /not part of this command yet/i);
  });

  it("records the non-obvious docs-only decisions in docs/design/docs-change.md", async () => {
    const design = await read("docs/design/docs-change.md");
    assert.match(design, /core\/docs-change/);
    assert.match(design, /app\/docs-gate/);
    assert.match(design, /docs\/<name>|docs\/\*/);
    assert.match(design, /executable or prompt Markdown/i);
    assert.match(design, /deterministic/i);
    assert.match(design, /secretScan/);
    assert.match(design, /approval-locked|approval/i);
    assert.match(design, /\/loomcode:approve/);
    assert.match(design, /docs\/backlog\.md` is not approval-locked/i);
    assert.match(design, /not warn or invalidate approval/i);
  });

  it("documents docs push and PR behavior in the push and PR design notes", async () => {
    const push = await read("docs/design/push.md");
    assert.match(push, /docs branch|docs\/\*/i);
    assert.match(push, /getDiff/);
    assert.match(push, /refs\/remotes/);
    assert.match(push, /no state is written|state/i);

    const pr = await read("docs/design/pr.md");
    assert.match(pr, /--docs/);
    assert.match(pr, /openDocsPullRequest/);
    assert.match(pr, /docs-only|docs-only change/i);
    assert.match(pr, /deterministic/i);
    assert.match(pr, /warning/i);
    assert.match(pr, /docs\/backlog\.md` alone does not warn/i);
  });
});
