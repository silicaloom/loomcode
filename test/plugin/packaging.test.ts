import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

describe("plugin packaging", () => {
  it("exposes plugin and marketplace manifests for loomcode", async () => {
    const plugin = JSON.parse(await read(".claude-plugin/plugin.json"));
    assert.equal(plugin.name, "loomcode");
    assert.equal(plugin.version, "0.1.0");
    assert.equal(typeof plugin.description, "string");
    assert.ok(plugin.description.length > 0);

    const marketplace = JSON.parse(await read(".claude-plugin/marketplace.json"));
    assert.equal(marketplace.name, "loomcode");
    assert.ok(Array.isArray(marketplace.plugins));
    const entry = marketplace.plugins.find((item: { name?: string }) => item.name === "loomcode");
    assert.ok(entry, "marketplace lists the loomcode plugin");
    assert.equal(resolve(root, entry.source), root);
  });

  it("ships a 512x512 PNG icon", async () => {
    const icon = await readFile(join(root, ".claude-plugin/icon.png"));
    assert.deepEqual([...icon.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(icon.subarray(12, 16).toString("ascii"), "IHDR");
    assert.equal(icon.readUInt32BE(16), 512);
    assert.equal(icon.readUInt32BE(20), 512);
  });

  it("wires the init command to the plugin CLI", async () => {
    const command = await read("commands/init.md");
    assert.match(command, /^---\ndescription: .+\n---\n/);
    assert.match(command, /loomcode:init/);
    const skill = await read("skills/init/SKILL.md");
    assert.match(skill, /\$\{CLAUDE_PLUGIN_ROOT\}\/src\/cli\.ts/);
    assert.match(skill, /\binit\b/);
  });

  it("directs thin command wrappers to read their skill file directly", async () => {
    for (const name of ["init", "plan", "story"]) {
      const command = await read(`commands/${name}.md`);
      assert.match(
        command,
        new RegExp(`\\$\\{CLAUDE_PLUGIN_ROOT\\}/skills/${name}/SKILL\\.md`),
        `commands/${name}.md should point at its skill file`,
      );
      assert.match(command, /Read tool/, `commands/${name}.md should ask for a direct Read`);
      assert.match(
        command,
        /do not invoke the Skill tool/i,
        `commands/${name}.md should not rely on the Skill tool`,
      );
      assert.match(
        command,
        /CLAUDE_PLUGIN_ROOT`? plugin-root placeholder.*plugin root directory/i,
        `commands/${name}.md should explain how to resolve the plugin-root placeholder`,
      );
      assert.match(
        command,
        /resolve relative skill references against/i,
        `commands/${name}.md should replace the skill loader base-directory context`,
      );
      assert.doesNotMatch(
        command,
        new RegExp(
          `\\b(?:follow|use|invoke|launch|call)\\s+the\\s+\\S*loomcode:${name}\\S*\\s+skill\\b`,
          "i",
        ),
        `commands/${name}.md must not ask to load the same-named skill via the Skill tool`,
      );
    }
  });

  it("guides init through repository inspection and developer confirmation", async () => {
    const skill = await read("skills/init/SKILL.md");
    assert.match(skill, /--check/);
    assert.match(skill, /manifest/i);
    assert.match(skill, /CI\b/);
    assert.match(skill, /confirm/i);
    assert.match(skill, /greenfield|empty/i);
    assert.match(skill, /test/);
    assert.match(skill, /do not (?:edit|write)/i);
  });

  it("contains repository foundation docs and license", async () => {
    const readme = await read("README.md");
    assert.match(readme, /loomcode/i);
    assert.match(readme, /claude --plugin-dir \./);
    assert.match(readme, /\/loomcode:init/);
    const license = await read("LICENSE");
    assert.match(license, /MIT License/);
    assert.match(license, /Permission is hereby granted/);
    const claudeMd = await read(".claude/CLAUDE.md");
    assert.match(claudeMd, /npm run verify/);
    assert.match(claudeMd, /src\//);
  });

  it("configures the Node 24 zero-dependency toolchain", async () => {
    const pkg = JSON.parse(await read("package.json"));
    assert.equal(pkg.type, "module");
    assert.match(pkg.engines.node, />=\s*24/);
    assert.ok(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0);
    for (const script of [
      "typecheck",
      "lint",
      "format",
      "test",
      "coverage",
      "validate",
      "verify",
    ]) {
      assert.equal(typeof pkg.scripts[script], "string", `missing script ${script}`);
    }
    assert.match(pkg.scripts.validate, /claude plugin validate --strict --profile directory \./);
    for (const step of [
      "npm run typecheck",
      "npm run lint",
      "npm run format",
      "npm run test",
      "npm run coverage",
      "npm run validate",
    ]) {
      assert.ok(pkg.scripts.verify.includes(step), `verify should include ${step}`);
    }

    const tsconfig = JSON.parse(await read("tsconfig.json"));
    assert.equal(tsconfig.compilerOptions.erasableSyntaxOnly, true);
    assert.equal(tsconfig.compilerOptions.allowImportingTsExtensions, true);
  });
});
