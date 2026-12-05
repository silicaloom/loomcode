import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import type { CommandContext, InputHandler, PiApi } from "./index.ts";
import type { CoreResult } from "./core.ts";
import { DEFAULT_TIMEOUT_MS, packageRoot } from "./core.ts";
import loom, { HOOK_TIMEOUT_MS, stageThinking } from "./index.ts";

interface Registered {
  description: string;
  handler: (args: string, ctx: CommandContext) => unknown;
}

interface Fixture {
  event: string;
  native: unknown;
  cwd: string;
  protocol: unknown | null;
  decision: unknown | null;
  expected: unknown | null;
  notifications?: string[];
}

function fixtures(): { name: string; fixture: Fixture }[] {
  const directory = resolve(packageRoot(), "tests", "adapters", "fixtures", "pi");
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({
      name,
      fixture: JSON.parse(readFileSync(join(directory, name), "utf8")) as Fixture,
    }));
}

function fakeApi(initialThinking = "medium"): {
  pi: PiApi;
  commands: Map<string, Registered>;
  handlers: Map<string, InputHandler>;
  sent: string[];
  thinking: { level: string; applied: string[] };
} {
  const commands = new Map<string, Registered>();
  const handlers = new Map<string, InputHandler>();
  const sent: string[] = [];
  const thinking = { level: initialThinking, applied: [] as string[] };
  const pi: PiApi = {
    on: (event, handler) => {
      handlers.set(event, handler);
    },
    registerCommand: (name, options) => {
      commands.set(name, options);
    },
    sendUserMessage: (text) => {
      sent.push(text);
    },
    getThinkingLevel: () => thinking.level,
    setThinkingLevel: (level) => {
      thinking.level = level;
      thinking.applied.push(level);
    },
  };
  return { pi, commands, handlers, sent, thinking };
}

function project(root: string): void {
  writeFileSync(join(root, ".loom"), "language: English\nci: yes\nstop-after-slice: yes\n");
  for (const path of ["docs/requirements.md", "docs/architecture.md", "docs/backlog.md"]) {
    const document = join(root, path);
    mkdirSync(dirname(document), { recursive: true });
    writeFileSync(document, "# Document\n\nStatus: Draft\n\nPortion of the document.\n");
  }
}

test("the pi package registers /loom:status, stages, explore, context, review, hooks", () => {
  const { pi, commands, handlers } = fakeApi();
  loom(pi);

  const stageFiles = readdirSync(join(packageRoot(), "stages"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -3))
    .sort();
  const registeredStages = [...commands.keys()]
    .filter(
      (name) =>
        name.startsWith("loom:") &&
        !["loom:status", "loom:explore", "loom:review", "loom:context"].includes(name),
    )
    .map((name) => name.slice("loom:".length));

  assert.deepEqual(stageFiles, ["build", "design", "fix", "release", "spec"]);
  assert.deepEqual(registeredStages.sort(), stageFiles);
  assert.ok(!commands.has("loom:slice"));
  assert.deepEqual([...commands.keys()], [
    "loom:status",
    "loom:spec",
    "loom:design",
    "loom:build",
    "loom:fix",
    "loom:release",
    "loom:explore",
    "loom:context",
    "loom:review",
  ]);
  assert.match(commands.get("loom:status")!.description, /stage and gate/);
  for (const stage of ["spec", "design", "build", "fix", "release"]) {
    assert.ok(commands.get(`loom:${stage}`)!.description.length > 0, stage);
  }
  assert.match(commands.get("loom:explore")!.description, /read-only child/);
  assert.match(commands.get("loom:review")!.description, /read-only review/);
  assert.deepEqual([...handlers.keys()], [
    "input",
    "tool_call",
    "turn_end",
    "agent_settled",
    "session_start",
  ]);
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
    isIdle: () => true,
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.deepEqual(calls, [["status"]]);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].text, "stage: design\ngate docs/requirements.md: Approved");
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
    isIdle: () => true,
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.equal(notifications[0].text, "not a loom project");
  assert.equal(notifications[0].level, "error");
});

test("recorded native payloads translate to the protocol and surface the decision", async () => {
  for (const { name, fixture } of fixtures()) {
    const { pi, handlers } = fakeApi();
    const notifications: { text: string; level?: string }[] = [];
    const calls: { args: string[]; input?: string }[] = [];
    let decision: unknown;
    let result: unknown;

    loom(pi, {
      runCore: async (args, options) => {
        calls.push({ args, input: options.input });
        decision = fixture.decision;
        result = {
          ok: true,
          code: 0,
          stdout: JSON.stringify(fixture.decision),
          stderr: "",
          decision: fixture.decision,
        };
        return result as CoreResult;
      },
    });

    const handler = handlers.get(fixture.event);
    assert.ok(handler, `${name}: no handler for ${fixture.event}`);
    const surfaced = await handler(fixture.native, {
      cwd: fixture.cwd,
      ui: { notify: (text, level) => notifications.push({ text, level }) },
    });

    if (fixture.protocol === null) {
      assert.equal(calls.length, 0, `${name}: core must not run for unmapped events`);
    } else {
      assert.equal(calls.length, 1, name);
      assert.deepEqual(calls[0].args, ["hook"], name);
      assert.deepEqual(JSON.parse(calls[0].input ?? "null"), fixture.protocol, name);
      assert.deepEqual(decision, fixture.decision, name);
    }
    assert.deepEqual(surfaced ?? null, fixture.expected, name);
    assert.deepEqual(
      notifications.map((notification) => notification.text),
      fixture.notifications ?? [],
      name,
    );
  }
});

test("an interactive approval hook approves draft documents through the real core", async () => {
  const root = mkdtempSync(join(tmpdir(), "loom-hook-"));
  try {
    project(root);
    const { pi, handlers } = fakeApi();
    const notifications: { text: string; level?: string }[] = [];
    loom(pi);

    const result = await handlers.get("input")!(
      { text: "approve", source: "interactive" },
      { cwd: root, ui: { notify: (text, level) => notifications.push({ text, level }) } },
    );

    assert.deepEqual(result, {
      action: "transform",
      text: (
        "approve\n\n[Loom] Approved: docs/requirements.md, " +
        "docs/architecture.md, docs/backlog.md"
      ),
    });
    assert.equal(notifications.length, 0);
    for (const path of ["docs/requirements.md", "docs/architecture.md", "docs/backlog.md"]) {
      assert.match(readFileSync(join(root, path), "utf8"), /Status: Approved/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a tool_call hook blocks an approval write through the real core", async () => {
  const root = mkdtempSync(join(tmpdir(), "loom-tool-"));
  try {
    project(root);
    const { pi, handlers } = fakeApi();
    loom(pi);

    const result = await handlers.get("tool_call")!(
      {
        toolName: "write",
        toolCallId: "call-1",
        input: { path: "docs/requirements.md", content: "Status: Approved\n" },
      },
      { cwd: root, ui: { notify: () => {} } },
    );

    assert.equal((result as { block: boolean }).block, true);
    assert.match((result as { reason: string }).reason, /only the human approves/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
      isIdle: () => true,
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

const STAGES = ["spec", "design", "build", "fix", "release"] as const;

test("every stage command runs the core and injects the returned prompt", async () => {
  const { pi, commands, sent } = fakeApi();
  const calls: string[][] = [];
  loom(pi, {
    runCore: async (args) => {
      calls.push(args);
      return { ok: true, code: 0, stdout: `rendered ${args[1]}`, stderr: "" };
    },
  });

  for (const stage of STAGES) {
    await commands.get(`loom:${stage}`)!.handler(`free text for ${stage}`, {
      cwd: "/tmp/project",
      isIdle: () => true,
      ui: { notify: () => {} },
    });
  }

  assert.deepEqual(
    calls,
    STAGES.map((stage) => ["stage", stage, `free text for ${stage}`]),
  );
  assert.deepEqual(
    sent,
    STAGES.map((stage) => `rendered ${stage}`),
  );
});

test("a stage command refuses while the agent is busy", async () => {
  const { pi, commands, sent } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  let calls = 0;
  loom(pi, {
    runCore: async () => {
      calls += 1;
      return { ok: true, code: 0, stdout: "prompt", stderr: "" };
    },
  });

  for (const stage of STAGES) {
    await commands.get(`loom:${stage}`)!.handler("focus", {
      cwd: "/tmp/project",
      isIdle: () => false,
      ui: { notify: (text, level) => notifications.push({ text, level }) },
    });
  }

  assert.equal(calls, 0);
  assert.equal(sent.length, 0);
  assert.equal(notifications.length, STAGES.length);
  for (const notification of notifications) {
    assert.match(notification.text, /busy/);
    assert.equal(notification.level, "error");
  }
});

test("a closed prerequisite gate is shown to the human and injects nothing", async () => {
  const { pi, commands, sent } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  const message =
    "the build stage requires docs/architecture.md: Status is Draft; " +
    "run the design stage and approve docs/architecture.md first";
  loom(pi, {
    runCore: async () => ({
      ok: false,
      code: 1,
      stdout: "",
      stderr: message,
      error: message,
    }),
  });

  await commands.get("loom:build")!.handler("", {
    cwd: "/tmp/project",
    isIdle: () => true,
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.equal(sent.length, 0);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].text, message);
  assert.equal(notifications[0].level, "error");
});

test("a turn_end inject surfaces the stage block as a hidden custom message", async () => {
  const { pi, handlers } = fakeApi();
  loom(pi, {
    runCore: async () => ({
      ok: true,
      code: 0,
      stdout: '{"decision":"inject","text":"[Loom] stage: build"}',
      stderr: "",
      decision: { decision: "inject", text: "[Loom] stage: build" },
    }),
  });

  const entries = [
    { type: "custom_message", customType: "existing", content: "keep", display: false },
  ];
  const result = await handlers.get("turn_end")!(
    { turnIndex: 1, message: {}, toolResults: [], entries, outcome: "completed" },
    { cwd: "/tmp/project", ui: { notify: () => {} } },
  );

  assert.deepEqual(result, {
    entries: [
      ...entries,
      {
        type: "custom_message",
        customType: "loom-stage",
        content: "[Loom] stage: build",
        display: false,
      },
    ],
  });
});

test("the completion hook runs with the long guard budget, not the quick command budget", async () => {
  const { pi, handlers } = fakeApi();
  const budgets: (number | undefined)[] = [];
  loom(pi, {
    runCore: async (_args, options): Promise<CoreResult> => {
      budgets.push(options.timeoutMs);
      return {
        ok: true,
        code: 0,
        stdout: '{"decision":"inject","text":"[Loom] stage: build"}',
        stderr: "",
        decision: { decision: "inject", text: "[Loom] stage: build" },
      };
    },
  });

  await handlers.get("turn_end")!(
    { entries: [] },
    { cwd: "/tmp/project", ui: { notify: () => {} } },
  );

  assert.deepEqual(budgets, [HOOK_TIMEOUT_MS]);
  assert.ok(HOOK_TIMEOUT_MS >= 600_000);
  assert.ok(DEFAULT_TIMEOUT_MS < HOOK_TIMEOUT_MS);
});

test("a quick command keeps the short budget and fails promptly", async () => {
  const { pi, commands } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  const budgets: (number | undefined)[] = [];
  loom(pi, {
    runCore: async (_args, options): Promise<CoreResult> => {
      budgets.push(options.timeoutMs);
      return {
        ok: false,
        code: 1,
        stdout: "",
        stderr: "not a loom project",
        error: "not a loom project",
      };
    },
  });

  await commands.get("loom:status")!.handler("", {
    cwd: "/tmp/project",
    isIdle: () => true,
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.deepEqual(budgets, [DEFAULT_TIMEOUT_MS]);
  assert.ok(DEFAULT_TIMEOUT_MS < HOOK_TIMEOUT_MS);
  assert.deepEqual(notifications, [{ text: "not a loom project", level: "error" }]);
});

test("a timed-out completion guard is named to the human and blocks the turn", async () => {
  const { pi, handlers } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  loom(pi, {
    runCore: async (): Promise<CoreResult> => ({
      ok: false,
      code: 124,
      stdout: "",
      stderr: "",
      error: `core timed out after ${HOOK_TIMEOUT_MS / 1000}s`,
    }),
  });

  const result = await handlers.get("turn_end")!(
    { entries: [] },
    { cwd: "/tmp/project", ui: { notify: (text, level) => notifications.push({ text, level }) } },
  );

  assert.deepEqual(notifications, [
    { text: `core timed out after ${HOOK_TIMEOUT_MS / 1000}s`, level: "error" },
  ]);
  assert.deepEqual(result, {
    block: true,
    reason: `core timed out after ${HOOK_TIMEOUT_MS / 1000}s`,
  });
});

test("a failing completion check blocks with its tail instead of a bare core error", async () => {
  const { pi, handlers } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  const reason = "[Loom] make check failed during S18\n\nmake: *** [check] Error 2";
  loom(pi, {
    runCore: async (): Promise<CoreResult> => ({
      ok: true,
      code: 0,
      stdout: JSON.stringify({ decision: "block", reason }),
      stderr: "",
      decision: { decision: "block", reason },
    }),
  });

  const result = await handlers.get("turn_end")!(
    { entries: [] },
    { cwd: "/tmp/project", ui: { notify: (text, level) => notifications.push({ text, level }) } },
  );

  assert.deepEqual(result, { block: true, reason });
  assert.deepEqual(notifications, []);
});

test("a failed hook outside the completion guard stays inert", async () => {
  const { pi, handlers } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  loom(pi, {
    runCore: async (): Promise<CoreResult> => ({
      ok: false,
      code: 124,
      stdout: "",
      stderr: "",
      error: "core timed out after 10s",
    }),
  });
  const ctx = {
    cwd: "/tmp/project",
    ui: { notify: (text: string, level?: string) => notifications.push({ text, level }) },
  };

  assert.deepEqual(
    await handlers.get("input")!({ text: "approve", source: "interactive" }, ctx),
    { action: "continue" },
  );
  assert.equal(
    await handlers.get("tool_call")!({ toolName: "write", input: {} }, ctx),
    undefined,
  );
  assert.deepEqual(notifications, [
    { text: "core timed out after 10s", level: "error" },
    { text: "core timed out after 10s", level: "error" },
  ]);
});

test("/loom:spec injects the real stage prompt with package root and free text", async () => {
  const root = mkdtempSync(join(tmpdir(), "loom-stage-"));
  try {
    project(root);
    const { pi, commands, sent } = fakeApi();
    loom(pi);
    await commands.get("loom:spec")!.handler("Focus on the login flow.", {
      cwd: root,
      isIdle: () => true,
      ui: { notify: () => {} },
    });

    assert.equal(sent.length, 1);
    assert.match(sent[0], /# Spec stage/);
    assert.ok(sent[0].includes(packageRoot()));
    assert.ok(!sent[0].includes("{{PACKAGE_ROOT}}"));
    assert.ok(sent[0].trimEnd().endsWith("Focus on the login flow."));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the declared reviewer and explorer commands use the preferred tool surface", async () => {
  const { reviewerCommand, exploreCommand } = await import("./index.ts");
  const surface = "read,grep,find";

  for (const command of [reviewerCommand(), exploreCommand()]) {
    assert.match(command, /--no-session/);
    assert.match(command, /--no-extensions/);
    assert.ok(command.includes(`--tools ${surface}`), command);
    assert.ok(!command.includes("edit"), command);
    assert.ok(!command.includes(" write"), command);
  }
});

test("the review command runs the read-only reviewer and leaves child tool calls alone", async () => {
  const { pi, commands, handlers, sent } = fakeApi();
  const calls: string[][] = [];
  const notifications: { text: string; level?: string }[] = [];
  const { reviewerCommand } = await import("./index.ts");
  loom(pi, {
    runCore: async (args) => {
      calls.push(args);
      return { ok: true, code: 0, stdout: "VERDICT: approved", stderr: "1200 characters" };
    },
  });

  await commands.get("loom:review")!.handler("S01", {
    cwd: "/tmp/project",
    isIdle: () => true,
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.deepEqual(calls, [["review", "S01", "--command", reviewerCommand()]]);
  assert.match(reviewerCommand(), /read,grep,find/);
  assert.ok(sent.includes("VERDICT: approved"));

  const childCall = await handlers.get("tool_call")!(
    { toolName: "agent", input: { prompt: "read one file" } },
    { cwd: "/tmp/project", ui: { notify: () => {} } },
  );
  assert.equal(childCall, undefined);
  assert.equal(calls.length, 1);
});

test("/loom:explore runs the bounded helper through the core", async () => {
  const { pi, commands } = fakeApi();
  const calls: string[][] = [];
  const notifications: { text: string; level?: string }[] = [];
  loom(pi, {
    runCore: async (args) => {
      calls.push(args);
      return { ok: true, code: 0, stdout: "SUMMARY", stderr: "read-only" };
    },
  });

  await commands.get("loom:explore")!.handler("where is the ledger", {
    cwd: "/tmp/project",
    isIdle: () => true,
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.deepEqual(calls, [["explore", "--", "where is the ledger"]]);
  assert.equal(notifications[0].text, "SUMMARY");
});

test("/loom:explore refuses while the agent is busy", async () => {
  const { pi, commands } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  loom(pi, { runCore: async () => ({ ok: true, code: 0, stdout: "", stderr: "" }) });

  await commands.get("loom:explore")!.handler("find", {
    cwd: "/tmp/project",
    isIdle: () => false,
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.match(notifications[0].text, /wait for it to settle/);
});

test("a build in a fresh session injects the prompt without asking to replace the session", async () => {
  const { pi, commands, sent } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  let confirmations = 0;
  loom(pi, {
    runCore: async () => ({ ok: true, code: 0, stdout: "build prompt", stderr: "" }),
  });

  await commands.get("loom:build")!.handler("focus", {
    cwd: "/tmp/project",
    isIdle: () => true,
    ui: {
      notify: (text, level) => notifications.push({ text, level }),
      confirm: async () => {
        confirmations += 1;
        return true;
      },
    },
  });

  assert.equal(confirmations, 0);
  assert.deepEqual(sent, ["build prompt"]);
  assert.equal(notifications.length, 0);
});

test("a build after a prior step confirms and starts a replacement session", async () => {
  const { pi, commands, handlers, sent } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  const calls: string[][] = [];
  let confirmations = 0;
  let sessions = 0;
  let kickoff = "";
  loom(pi, {
    runCore: async (args) => {
      calls.push(args);
      if (args[0] === "hook") {
        return { ok: true, code: 0, stdout: '{"decision":"allow"}', decision: { decision: "allow" } };
      }
      if (args[0] === "status") {
        return { ok: true, code: 0, stdout: "gate docs/requirements.md: Approved", stderr: "" };
      }
      return { ok: true, code: 0, stdout: "build prompt", stderr: "" };
    },
  });
  await handlers.get("turn_end")!(
    {},
    { cwd: "/tmp/project", ui: { notify: () => {} } },
  );

  await commands.get("loom:build")!.handler("focus", {
    cwd: "/tmp/project",
    isIdle: () => true,
    ui: {
      notify: (text, level) => notifications.push({ text, level }),
      confirm: async () => {
        confirmations += 1;
        return true;
      },
    },
    newSession: async ({ withSession }) => {
      sessions += 1;
      await withSession({
        cwd: "/tmp/project",
        isIdle: () => true,
        ui: { notify: () => {} },
        sendUserMessage: async (value: string) => {
          kickoff = value;
        },
      });
      return {};
    },
  });

  assert.equal(confirmations, 1);
  assert.equal(sessions, 1);
  assert.equal(sent.length, 0);
  assert.match(kickoff, /build prompt/);
  assert.match(kickoff, /gate docs\/requirements.md: Approved/);
  assert.deepEqual(calls, [["hook"], ["stage", "build", "focus"], ["status"]]);
});

test("a build never starts a replacement session without human confirmation", async () => {
  const { pi, commands, handlers, sent } = fakeApi();
  const notifications: { text: string; level?: string }[] = [];
  let sessions = 0;
  loom(pi, {
    runCore: async (args) =>
      args[0] === "hook"
        ? { ok: true, code: 0, stdout: '{"decision":"allow"}', decision: { decision: "allow" } }
        : { ok: true, code: 0, stdout: "build prompt", stderr: "" },
  });
  await handlers.get("turn_end")!(
    {},
    { cwd: "/tmp/project", ui: { notify: () => {} } },
  );

  await commands.get("loom:build")!.handler("", {
    cwd: "/tmp/project",
    isIdle: () => true,
    ui: {
      notify: (text, level) => notifications.push({ text, level }),
      confirm: async () => false,
    },
    newSession: async () => {
      sessions += 1;
      return {};
    },
  });

  assert.equal(sessions, 0);
  assert.equal(sent.length, 0);
  assert.match(notifications.at(-1)!.text, /cancelled/);
});

test("/loom:context resolves against the selected model window and only writes on request", async () => {
  const { pi, commands } = fakeApi();
  const root = mkdtempSync(join(tmpdir(), "loom-context-"));
  const settingsPath = join(root, ".pi", "settings.json");
  const notifications: { text: string; level?: string }[] = [];
  const calls: string[][] = [];
  const policy = {
    window: 200000,
    trigger: 20000,
    keep_recent: 20000,
    trigger_source: ".loom",
    keep_source: "default",
    free: 180000,
  };
  try {
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({ defaultTools: ["+grep"], compaction: { keepRecentTokens: 20000 } }),
    );
    loom(pi, {
      runCore: async (args) => {
        calls.push(args);
        return {
          ok: true,
          code: 0,
          stdout: JSON.stringify(policy),
          stderr: "",
          decision: policy,
        };
      },
    });

    const ctx = {
      cwd: root,
      isIdle: () => true,
      model: { contextWindow: 200000 },
      ui: {
        notify: (text: string, level?: string) => notifications.push({ text, level }),
      },
    };

    await commands.get("loom:context")!.handler("", ctx);
    assert.deepEqual(calls, [["context", "--window", "200000", "--json"]]);
    assert.match(notifications[0].text, /window 200000/);
    assert.match(notifications[0].text, /trigger 20000/);
    assert.equal(
      JSON.parse(readFileSync(settingsPath, "utf8")).compaction.reserveTokens,
      undefined,
    );

    await commands.get("loom:context")!.handler("--apply", ctx);
    const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
    assert.deepEqual(settings.defaultTools, ["+grep"]);
    assert.equal(settings.compaction.reserveTokens, 180000);
    assert.equal(settings.compaction.keepRecentTokens, 20000);
    assert.match(notifications.at(-1)!.text, /applied/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("/loom:context never writes harness settings on session start", async () => {
  const { pi, handlers } = fakeApi();
  const root = mkdtempSync(join(tmpdir(), "loom-context-"));
  try {
    loom(pi, {
      runCore: async () => ({ ok: true, code: 0, stdout: '{"decision":"allow"}', decision: { decision: "allow" } }),
    });
    await handlers.get("session_start")!(
      {},
      { cwd: root, ui: { notify: () => {} } },
    );
    assert.equal(existsSync(join(root, ".pi", "settings.json")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("stageThinking exposes the resolved level and strips the core report line (R16)", () => {
  assert.deepEqual(stageThinking("thinking: high (.loom)\n\n# Spec stage\n"), {
    level: "high",
    source: ".loom",
    prompt: "# Spec stage\n",
  });
  assert.deepEqual(stageThinking("plain prompt"), { prompt: "plain prompt" });
});

test("a stage command applies the resolved level and informs before a startup difference (R16)", async () => {
  const { pi, commands, sent, thinking } = fakeApi("low");
  const notifications: { text: string; level?: string }[] = [];
  const order: string[] = [];
  const apply = pi.setThinkingLevel!;
  pi.setThinkingLevel = (level: string) => {
    order.push(`apply:${level}`);
    apply(level);
  };
  loom(pi, {
    runCore: async () => ({
      ok: true,
      code: 0,
      stdout: "thinking: high (.loom)\n\n# Build stage\n",
      stderr: "",
    }),
  });

  await commands.get("loom:build")!.handler("", {
    cwd: "/tmp/project",
    isIdle: () => true,
    thinkingLevel: "low",
    ui: {
      notify: (text, level) => {
        order.push(`notify:${text}`);
        notifications.push({ text, level });
      },
    },
  });

  assert.deepEqual(thinking.applied, ["high"]);
  assert.deepEqual(sent, ["# Build stage\n"]);
  assert.match(notifications[0].text, /thinking high \(\.loom\)/);
  assert.match(notifications[0].text, /startup low/);
  assert.match(order[0], /^notify:/);
  assert.equal(order[1], "apply:high");
});

test("a stage command keeps a level the human set during the session (R16)", async () => {
  const { pi, commands, handlers, sent, thinking } = fakeApi("medium");
  const notifications: { text: string; level?: string }[] = [];
  loom(pi, {
    runCore: async (args) =>
      args[0] === "hook"
        ? { ok: true, code: 0, stdout: '{"decision":"allow"}', decision: { decision: "allow" } }
        : { ok: true, code: 0, stdout: "thinking: high (.loom)\n\n# Spec stage\n", stderr: "" },
  });
  await handlers.get("session_start")!(
    {},
    { cwd: "/tmp/project", thinkingLevel: "medium", ui: { notify: () => {} } },
  );
  thinking.level = "high";

  await commands.get("loom:spec")!.handler("", {
    cwd: "/tmp/project",
    isIdle: () => true,
    thinkingLevel: "high",
    ui: { notify: (text, level) => notifications.push({ text, level }) },
  });

  assert.deepEqual(thinking.applied, []);
  assert.equal(thinking.level, "high");
  assert.match(notifications[0].text, /keeping your thinking level high/);
  assert.deepEqual(sent, ["# Spec stage\n"]);
});

test("a stage command replaces a level loom applied earlier (R16)", async () => {
  const { pi, commands, thinking } = fakeApi("medium");
  loom(pi, {
    runCore: async (args) => ({
      ok: true,
      code: 0,
      stdout: `thinking: ${args[1] === "build" ? "high" : "low"} (.loom)\n\n# Stage\n`,
      stderr: "",
    }),
  });

  await commands.get("loom:build")!.handler("", {
    cwd: "/tmp/project",
    isIdle: () => true,
    thinkingLevel: "medium",
    ui: { notify: () => {} },
  });
  await commands.get("loom:spec")!.handler("", {
    cwd: "/tmp/project",
    isIdle: () => true,
    thinkingLevel: "high",
    ui: { notify: () => {} },
  });

  assert.deepEqual(thinking.applied, ["high", "low"]);
});
