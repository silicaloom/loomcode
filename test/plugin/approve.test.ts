import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

async function markdownFiles(dir: string): Promise<string[]> {
  const entries = await readdir(join(root, dir), { recursive: true });
  return entries
    .filter((entry) => entry.endsWith(".md"))
    .map((entry) => `${dir}/${entry.split("\\").join("/")}`);
}

describe("approve command and guard surfaces", () => {
  it("exposes /loomcode:approve as a developer-only command with confirmation", async () => {
    const command = await read("commands/approve.md");
    assert.match(command, /^---\ndescription: .+\ndisable-model-invocation: true\n---\n/);
    assert.match(command, /src\/cli\.ts"\s+approve/);
    assert.match(command, /confirm/i);
    assert.match(command, /loomcode\.approvals\.json/);
    assert.match(command, /three locked files/i);
    assert.match(command, /docs\/requirements\.md/);
    assert.match(command, /docs\/architecture\.md/);
    assert.match(command, /loomcode\.config\.json/);
    assert.match(command, /docs\/backlog\.md` is not approval-locked/i);
    assert.match(command, /allowlist/i);
    assert.match(command, /docs\/backlog\.md/);
    assert.match(command, /\.gitignore/);
    assert.match(command, /\.claude\/settings\.json/);
    assert.match(command, /pending allowlisted local edits/i);
    assert.doesNotMatch(command, /four files/i);
  });

  it("registers a path-based PreToolUse hook without shell parsing", async () => {
    const hooks = JSON.parse(await read("hooks/hooks.json")) as {
      hooks: {
        PreToolUse: Array<{
          matcher: string;
          hooks: Array<{
            type: string;
            command: string;
            args?: string[];
            timeout?: number;
            onFailure?: string;
          }>;
        }>;
      };
    };
    assert.equal(hooks.hooks.PreToolUse.length, 1);
    const entry = hooks.hooks.PreToolUse[0];
    assert.ok(entry);
    const matcher = new RegExp(entry.matcher);
    for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit"]) {
      assert.equal(matcher.test(tool), true, `matcher should match ${tool}`);
    }
    assert.equal(matcher.test("Bash"), false);
    assert.equal(matcher.test("Read"), false);
    const hook = entry.hooks[0];
    assert.ok(hook);
    assert.equal(hook.type, "command");
    assert.equal(hook.command, "node");
    assert.deepEqual(hook.args, ["${CLAUDE_PLUGIN_ROOT}/src/hooks/claude-code/pre-tool-use.ts"]);
    assert.equal(hook.timeout, 10);
    assert.equal(hook.onFailure, "block");
  });

  it("documents recommended ask permission rules in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /\|\s*`\/loomcode:approve`\s*\|\s*Available\s*\|/);
    assert.match(readme, /"permissions"/);
    assert.match(readme, /"ask"/);
    assert.match(readme, /Bash\(node \*src\/cli\.ts\*approve\*\)/);
    assert.match(readme, /Bash\(node \*src\/cli\.ts\*release\*\)/);
    assert.match(readme, /confirm|prompt|ask/i);
    assert.match(readme, /loomcode\.approvals\.json/);
    assert.match(readme, /docs\/backlog\.md` is not approval-locked/i);
    assert.match(readme, /bundl/i);
    assert.match(readme, /\.claude\/settings\.json/);
  });

  it("keeps agent-invoked skills and commands away from approve/release CLI subcommands", async () => {
    const files = [...(await markdownFiles("skills")), ...(await markdownFiles("commands"))].filter(
      (file) => file !== "commands/approve.md",
    );
    for (const file of files) {
      const text = await read(file);
      assert.doesNotMatch(
        text,
        /src\/cli\.ts"?\s+(?:approve|release)\b/,
        `${file} must not invoke developer-only CLI subcommands`,
      );
    }

    const plan = await read("skills/plan/SKILL.md");
    assert.match(plan, /approval-status/);
    assert.match(plan, /read-only/i);
    assert.match(plan, /approved/);
    assert.match(plan, /draft/);
    assert.match(plan, /stale/);
  });

  it("records the non-obvious approval decisions in docs/design/approval.md", async () => {
    const design = await read("docs/design/approval.md");
    assert.match(design, /sha-256/i);
    assert.match(design, /loomcode\.approvals\.json/);
    assert.match(design, /release\/vX\.Y\.Z/);
    assert.match(design, /clean working tree/i);
    assert.match(design, /PreToolUse/);
    assert.match(design, /approval-status/);
    assert.match(design, /three approval targets/i);
    assert.match(design, /docs\/backlog\.md` is not approval-locked/i);
    assert.match(design, /legacy four-key/i);
    assert.match(design, /fails closed as invalid/i);
    assert.match(design, /allowlist/i);
    assert.match(design, /docs\/backlog\.md/);
    assert.match(design, /\.gitignore/);
    assert.match(design, /\.claude\/settings\.json/);
    assert.match(design, /rollback/i);
    assert.match(design, /pending approval branch/i);
    assert.match(design, /updatePullRequest/);
  });
});
