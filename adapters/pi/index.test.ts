import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import type { CommandContext, PiApi } from "./index.ts";
import type { CoreResult } from "./core.ts";
import loom from "./index.ts";

interface Registered {
  description: string;
  handler: (args: string, ctx: CommandContext) => unknown;
}

function fakeApi(): { pi: PiApi; commands: Map<string, Registered> } {
  const commands = new Map<string, Registered>();
  const pi: PiApi = {
    on: () => {},
    registerCommand: (name, options) => {
      commands.set(name, options);
    },
  };
  return { pi, commands };
}

test("the pi package registers /loom:status", () => {
  const { pi, commands } = fakeApi();
  loom(pi);

  assert.deepEqual([...commands.keys()], ["loom:status"]);
  assert.match(commands.get("loom:status")!.description, /stage and gate/);
});

test("/loom:status prints the core's stage and gates to the human", async () => {
  const { pi, commands } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  const calls: string[][] = [];
  const runCore = async (args: string[], _options: { cwd: string }): Promise<CoreResult> => {
    calls.push(args);
    return {
      ok: true,
      code: 0,
      stdout: "stage: design\ngate docs/requirements.md: Approved",
      stderr: "",
    };
  };

  loom(pi, { runCore });
  await commands.get("loom:status")!.handler("", {
    cwd: "/tmp/project",
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.deepEqual(calls, [["status"]]);
  assert.equal(notifications.length, 1);
  assert.equal(
    notifications[0].text,
    "stage: design\ngate docs/requirements.md: Approved",
  );
  assert.equal(notifications[0].level, "info");
});

test("/loom:status surfaces a core failure instead of crashing", async () => {
  const { pi, commands } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  loom(pi, {
    runCore: async () => ({
      ok: false,
      code: 1,
      stdout: "",
      stderr: "not a loom project",
      error: "not a loom project",
    }),
  });
  await commands.get("loom:status")!.handler("", {
    cwd: "/tmp",
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.equal(notifications[0].text, "not a loom project");
  assert.equal(notifications[0].level, "error");
});

test("/loom:status drives the registered handler through the real core", async () => {
  const root = mkdtempSync(join(tmpdir(), "loom-handler-"));
  try {
    writeFileSync(join(root, ".loom"), "language: English\nci: yes\nstop-after-slice: yes\n");
    for (const path of ["docs/requirements.md", "docs/architecture.md", "docs/backlog.md"]) {
      const document = join(root, path);
      mkdirSync(dirname(document), { recursive: true });
      writeFileSync(document, "# Document\n\nStatus: Approved\n");
    }

    const { pi, commands } = fakeApi();
    const notifications: { text: string; level?: string }[] = [];
    loom(pi);
    await commands.get("loom:status")!.handler("", {
      cwd: root,
      ui: { notify: (text, level) => notifications.push({ text, level }) },
    });

    assert.equal(notifications.length, 1);
    assert.match(notifications[0].text, /^stage: build/m);
    assert.match(notifications[0].text, /gate docs\/requirements.md: Approved/);
    assert.equal(notifications[0].level, "info");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
