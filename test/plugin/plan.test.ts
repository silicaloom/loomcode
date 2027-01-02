import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("plan command and skill", () => {
  it("exposes /loomcode:plan as a command wired to the plan skill", async () => {
    const command = await read("commands/plan.md");
    assert.match(command, /^---\ndescription: .+\n---\n/);
    assert.match(command, /loomcode:plan/);
    assert.match(command, /\$ARGUMENTS/);
    assert.match(command, /ask the developer for the idea/i);
    assert.doesNotMatch(command, /disable-model-invocation:\s*true/);

    const skill = await read("skills/plan/SKILL.md");
    assert.match(skill, /^---\nname: plan\ndescription: .+\n---\n/);
  });

  it("writes out the grill-me clarification method directly", async () => {
    const skill = await read("skills/plan/SKILL.md");
    assert.match(skill, /brainstorm/i);
    assert.match(skill, /functional/i);
    assert.match(skill, /non-functional/i);
    assert.match(skill, /alternative/i);
    assert.match(skill, /tradeoff|trade-off/i);
    assert.match(skill, /out-of-scope|out of scope/i);
    assert.match(skill, /lean/i);
    assert.match(skill, /prerequisite/i);
    assert.match(skill, /recommended answer/i);
    assert.match(skill, /design tree/i);
    assert.match(skill, /frontier/i);
    assert.match(skill, /rounds?/i);
    assert.match(skill, /numbered/i);
    assert.match(skill, /"yes" accepts/i);
    assert.match(skill, /wait for the developer/i);
    assert.match(skill, /recompute the frontier/i);
    assert.match(skill, /facts[^\n]*AI's job/i);
    assert.match(skill, /decisions belong to the developer/i);
    assert.match(skill, /I don't know/i);
    assert.match(skill, /prototype/i);
    assert.match(skill, /shared understanding/i);
    assert.match(skill, /frontier is empty/i);
    assert.match(skill, /silently assumed/i);
    assert.match(skill, /challenge/i);
    assert.match(skill, /assumption/i);
    assert.match(skill, /observable acceptance criteria/i);
    assert.match(skill, /grill-me/i);
    assert.match(skill, /confirm/i);
    assert.match(skill, /inspect/i);
  });

  it("reuses the idempotent init flow when the layout is missing", async () => {
    const plan = await read("skills/plan/SKILL.md");
    assert.match(plan, /loomcode\.config\.json/);
    assert.match(plan, /init/i);
    assert.match(plan, /idempotent/i);
    assert.match(plan, /loomcode:init/);
    assert.match(plan, /preserv|untouched/i);
    assert.match(plan, /\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/init\/SKILL\.md/);
    assert.match(plan, /do not invoke the Skill tool/i);
    assert.match(plan, /CLAUDE_PLUGIN_ROOT` plugin-root placeholder/i);
    assert.doesNotMatch(plan, /following the `loomcode:init` skill/i);

    const initSkill = await read("skills/init/SKILL.md");
    assert.match(initSkill, /^---\nname: init\ndescription: .+\n---\n/);

    const command = await read("commands/init.md");
    assert.match(command, /^---\ndescription: .+\n---\n/);
    assert.match(command, /loomcode:init/);
  });

  it("ships requirements, thin architecture, and vertical backlog templates", async () => {
    const skill = await read("skills/plan/SKILL.md");
    for (const template of [
      "references/requirements-template.md",
      "references/architecture-template.md",
      "references/backlog-template.md",
    ]) {
      assert.ok(
        skill.includes(`\${CLAUDE_PLUGIN_ROOT}/skills/plan/${template}`),
        `plan skill should reference ${template} under the plugin root`,
      );
    }

    const requirements = await read("skills/plan/references/requirements-template.md");
    assert.match(requirements, /acceptance criteria/i);
    assert.match(requirements, /functional/i);
    assert.match(requirements, /non-functional/i);
    assert.match(requirements, /in scope/i);
    assert.match(requirements, /out of scope/i);
    assert.match(requirements, /requirement id/i);
    assert.doesNotMatch(requirements, /^\s*Status\s*:/im);

    const architecture = await read("skills/plan/references/architecture-template.md");
    assert.match(architecture, /thin architecture/i);
    assert.match(architecture, /hard-to-reverse|hard to reverse/i);
    assert.match(architecture, /runtime and stack/i);
    assert.match(architecture, /module skeleton|layered design/i);
    assert.match(architecture, /## System boundaries/);
    assert.match(architecture, /state location/i);
    assert.match(architecture, /packaging/i);
    assert.match(architecture, /security/i);
    assert.match(architecture, /docs\/design\/<module>\.md/);
    assert.match(architecture, /not (?:their )?internals/i);
    assert.doesNotMatch(architecture, /^\s*Status\s*:/im);

    const backlog = await read("skills/plan/references/backlog-template.md");
    assert.match(backlog, /vertical/i);
    assert.match(backlog, /Walking Skeleton/i);
    assert.match(backlog, /Scenario:/);
    assert.match(backlog, /Acceptance criteria:/);
    assert.match(backlog, /requirements? i|requirement references/i);
    assert.match(backlog, /focused PR|one PR/i);
    assert.match(backlog, /behavior/i);
    assert.match(backlog, /refactor/i);
    assert.match(backlog, /docs/i);
    assert.match(backlog, /greenfield/i);
    assert.match(backlog, /toolchain/i);
    assert.match(backlog, /confirmed check commands/i);
    assert.match(backlog, /LoomCode CLI `init`/i);
    assert.match(backlog, /red-test/i);
    assert.doesNotMatch(backlog, /^\s*Status\s*:/im);
  });

  it("never approves its own output and keeps status out of documents", async () => {
    const skill = await read("skills/plan/SKILL.md");
    assert.doesNotMatch(skill, /src\/cli\.ts"?\s+approve\b/);
    assert.match(skill, /never (?:call|invoke)[^\n]*approve/i);
    assert.match(skill, /loomcode\.approvals\.json/);
    assert.match(skill, /status field/i);
    assert.match(skill, /derived/i);
    assert.match(skill, /hash/i);
    assert.match(skill, /draft/i);
    assert.match(skill, /stale/i);
  });

  it("documents that docs/backlog.md is not approval-locked and can change without re-approval", async () => {
    const skill = await read("skills/plan/SKILL.md");
    assert.match(skill, /three locked files/i);
    assert.match(skill, /docs\/backlog\.md` is not approval-locked/i);
    assert.match(skill, /editing or splitting stories there does not make approval stale/i);
    assert.match(skill, /Editing only `docs\/backlog\.md` does not invalidate approval/i);
    assert.match(skill, /docs\/\*` PR/i);

    const backlog = await read("skills/plan/references/backlog-template.md");
    assert.match(backlog, /docs\/backlog\.md` is not approval-locked/i);
    assert.match(backlog, /developer-merged `docs\/\*` PR/i);
    assert.match(backlog, /without invalidating approval/i);
  });

  it("handles unapproved revisions and approved requirements changes", async () => {
    const skill = await read("skills/plan/SKILL.md");
    assert.match(skill, /re-run|re-running/i);
    assert.match(skill, /proposed changes/i);
    assert.match(skill, /never silently overwrite|silently overwrite/i);
    assert.match(skill, /requirements change/i);
    assert.match(skill, /impact/i);
    assert.match(skill, /\/loomcode:approve/);
    assert.match(skill, /story is in progress/i);
    assert.match(skill, /working tree is dirty/i);
  });
});
