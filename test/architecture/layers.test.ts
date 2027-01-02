import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { layerOf, validateSourceFiles } from "../helpers/architecture.ts";

const root = resolve(import.meta.dirname, "../..");

async function collectSourceFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.name.endsWith(".ts")) {
        const key = relative(root, path).split(sep).join("/");
        files.set(key, await readFile(path, "utf8"));
      }
    }
  }
  await walk(join(root, "src"));
  return files;
}

function single(entries: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(entries));
}

describe("architecture layer rules", () => {
  it("scans all source modules and finds zero violations", async () => {
    const files = await collectSourceFiles();
    for (const required of [
      "src/core/config.ts",
      "src/core/github-remote.ts",
      "src/core/hash.ts",
      "src/core/approval.ts",
      "src/core/version.ts",
      "src/core/state.ts",
      "src/ports/fs.ts",
      "src/ports/git.ts",
      "src/ports/github.ts",
      "src/ports/process.ts",
      "src/ports/clock.ts",
      "src/adapters/fs-node.ts",
      "src/adapters/git-cli.ts",
      "src/adapters/gh-cli.ts",
      "src/adapters/process-node.ts",
      "src/adapters/clock-system.ts",
      "src/app/init.ts",
      "src/app/errors.ts",
      "src/app/approve.ts",
      "src/app/story.ts",
      "src/app/story-completion.ts",
      "src/app/story-gate.ts",
      "src/app/merge.ts",
      "src/app/verify.ts",
      "src/app/state-file.ts",
      "src/app/github-remote.ts",
      "src/app/evidence-gate.ts",
      "src/core/evidence.ts",
      "src/core/approval-guard.ts",
      "src/core/secret-scan.ts",
      "src/core/secret-rules.ts",
      "src/app/push.ts",
      "src/core/docs-change.ts",
      "src/app/docs-gate.ts",
      "src/core/pr-body.ts",
      "src/app/pr.ts",
      "src/core/review-packet.ts",
      "src/app/review.ts",
      "src/hooks/claude-code/pre-tool-use.ts",
      "src/hooks/claude-code/subagent-stop.ts",
      "src/hosts/claude-code/settings.ts",
      "src/cli.ts",
    ]) {
      assert.ok(files.has(required), `expected ${required} to exist`);
    }
    assert.notEqual(layerOf("src/cli.ts"), null);
    assert.equal(layerOf("src/hosts/claude-code/settings.ts"), "host");
    assert.deepEqual(validateSourceFiles(files), []);
  });

  it("rejects outward and layer-violating imports", () => {
    const cases: Array<[Record<string, string>, RegExp | "ok"]> = [
      [{ "src/core/a.ts": 'import { x } from "../ports/fs.ts";' }, /layer-dependency/],
      [{ "src/core/a.ts": 'import fs from "node:fs";' }, /node-builtin/],
      [{ "src/core/a.ts": "export const x = process.env.FOO;" }, /process-usage/],
      [
        {
          "src/ports/a.ts": 'import { Config } from "../core/config.ts";\nexport type X = Config;',
        },
        /ports-type-only/,
      ],
      [
        {
          "src/ports/a.ts":
            'import type { Config } from "../core/config.ts";\nexport type X = Config;',
        },
        "ok",
      ],
      [{ "src/adapters/a.ts": 'import { app } from "../app/init.ts";' }, /layer-dependency/],
      [{ "src/app/a.ts": 'import { FsNode } from "../adapters/fs-node.ts";' }, /layer-dependency/],
      [
        {
          "src/core/a.ts": 'import { settings } from "../hosts/claude-code/settings.ts";',
          "src/hosts/claude-code/settings.ts": "export const settings = 1;",
        },
        /layer-dependency/,
      ],
      [
        {
          "src/ports/a.ts":
            'import type { Settings } from "../hosts/claude-code/settings.ts";\nexport type S = Settings;',
          "src/hosts/claude-code/settings.ts": "export type Settings = 1;",
        },
        /layer-dependency/,
      ],
      [
        {
          "src/adapters/a.ts": 'import { settings } from "../hosts/claude-code/settings.ts";',
          "src/hosts/claude-code/settings.ts": "export const settings = 1;",
        },
        /layer-dependency/,
      ],
      [
        {
          "src/app/a.ts": 'import { settings } from "../hosts/claude-code/settings.ts";',
          "src/hosts/claude-code/settings.ts": "export const settings = 1;",
        },
        /layer-dependency/,
      ],
      [
        { "src/hosts/claude-code/a.ts": 'import { initProject } from "../../app/init.ts";' },
        /layer-dependency/,
      ],
      [
        {
          "src/hosts/claude-code/a.ts": 'import { FsNode } from "../../adapters/fs-node.ts";',
        },
        /layer-dependency/,
      ],
      [
        {
          "src/hosts/claude-code/a.ts": 'import { main } from "../../cli.ts";',
          "src/cli.ts": "export const main = 1;",
        },
        /layer-dependency/,
      ],
      [{ "src/hosts/claude-code/a.ts": "export const x = process.env.FOO;" }, /process-usage/],
      [
        {
          "src/hosts/claude-code/a.ts":
            'import { posix } from "node:path";\n' +
            'import type { FsPort } from "../../ports/fs.ts";\n' +
            'import { parseState } from "../../core/state.ts";\n' +
            "export const x = [posix, parseState];\n" +
            "export type P = FsPort;\n",
        },
        "ok",
      ],
      [{ "src/app/a.ts": 'import { exec } from "node:child_process";' }, /node-builtin/],
      [{ "src/adapters/a.ts": "export const x = process.env.FOO;" }, /process-usage/],
      [
        {
          "src/adapters/a.ts": 'import { b } from "./b.ts";',
          "src/adapters/b.ts": "export const b = 1;",
        },
        /layer-dependency/,
      ],
      [{ "src/core/a.ts": 'import lodash from "lodash";' }, /runtime-dependency/],
      [{ "src/core/a.ts": 'import { b } from "./b";\nexport const x = b;' }, /explicit-extension/],
      [{ "src/entry/a.ts": "export const x = 1;" }, /unknown-layer/],
      [
        {
          "src/core/a.ts": 'import { x } from "../b.ts";',
          "src/b.ts": "export const x = 1;",
        },
        /unknown-layer/,
      ],
    ];

    for (const [files, pattern] of cases) {
      const violations = validateSourceFiles(single(files));
      if (pattern === "ok") {
        assert.deepEqual(violations, []);
      } else {
        assert.ok(
          violations.some((violation) => pattern.test(`${violation.rule} ${violation.detail}`)),
          `expected ${String(pattern)} in ${JSON.stringify(violations)}`,
        );
      }
    }
  });

  it("allows entrypoints to import inward layers, adapters, and Node built-ins", () => {
    const violations = validateSourceFiles(
      single({
        "src/cli.ts":
          'import { initProject } from "./app/init.ts";\n' +
          'import { FsNode } from "./adapters/fs-node.ts";\n' +
          'import type { FsPort } from "./ports/fs.ts";\n' +
          'import { createDefaultConfig } from "./core/config.ts";\n' +
          'import { ensureClaudeSettings } from "./hosts/claude-code/settings.ts";\n' +
          'import { readFile } from "node:fs/promises";\n' +
          "export const x = [initProject, FsNode, createDefaultConfig, ensureClaudeSettings, readFile, process.argv];\n" +
          "export type P = FsPort;\n",
      }),
    );
    assert.deepEqual(violations, []);
  });

  it("keeps the package free of runtime dependencies", async () => {
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    assert.ok(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0);
  });
});
