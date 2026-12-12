import { describe, expect, it } from "vitest";
import { SKILL_ID, register } from "../../src/host/opencode.js";
import { makeFakeCtx, type CapturedTool } from "./fake-ctx.js";

const EXPECTED_TOOLS = [
  "init",
  "record_approval",
  "begin_change",
  "status",
  "start_task",
  "record_evidence",
  "record_tdd",
  "run_verification",
  "open_pr",
  "request_review",
  "submit_review",
  "record_resolution",
  "merge",
  "open_release_pr",
  "create_tag",
];

function deps(isInitialized: () => boolean) {
  return {
    isInitialized,
    skill: {
      id: SKILL_ID,
      name: "LoomCode Design Principles",
      description:
        "Design-principles rubric for LoomCode authors and reviewers.",
      path: "/repo/skills/design-principles/SKILL.md",
      content: "# Design Principles\nVersion: 0.1.0\n",
    },
  };
}

function toolNamed(tools: CapturedTool[], name: string): CapturedTool {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`tool ${name} not registered`);
  return tool;
}

describe("host registration (US-01 skeleton)", () => {
  it("registers every detailed-design SS2.2 tool under the loomcode namespace", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    expect(fake.toolNamespace).toBe("loomcode");
    expect(fake.tools.map((t) => t.name).sort()).toEqual(
      [...EXPECTED_TOOLS].sort(),
    );
    expect(fake.tools.map((t) => `loomcode_${t.name}`)).toContain(
      "loomcode_status",
    );
  });

  it("loomcode_status answers {initialized:false} before init", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    const result = (await toolNamed(fake.tools, "status").execute({}, {})) as {
      output?: { initialized: boolean };
      content?: string;
    };
    expect(result.output).toEqual({ initialized: false });
    expect(JSON.parse(result.content ?? "{}")).toEqual({ initialized: false });
  });

  it("loomcode_status answers {initialized:true} once state exists", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => true),
    );

    const result = (await toolNamed(fake.tools, "status").execute({}, {})) as {
      output?: { initialized: boolean };
    };
    expect(result.output).toEqual({ initialized: true });
  });

  it("unimplemented tools refuse with a loomcode NOT_FOUND tool error, not success text", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    await expect(toolNamed(fake.tools, "init").execute({}, {})).rejects.toThrow(
      /^loomcode: NOT_FOUND:/,
    );
    await expect(
      toolNamed(fake.tools, "merge").execute({}, {}),
    ).rejects.toThrow(/^loomcode: NOT_FOUND:/);
  });

  it("registers loomcode-reviewer and loomcode-implementer as subagents", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    expect(fake.agents.map((a) => a.id).sort()).toEqual([
      "loomcode-implementer",
      "loomcode-reviewer",
    ]);
    for (const agent of fake.agents) {
      expect(agent.mode).toBe("subagent");
    }
    // Reviewer independence must be permission-enforced, not prompt-only (SS6.2):
    // empty permissions would inherit host defaults that allow edit and shell.
    const reviewer = fake.agents.find((a) => a.id === "loomcode-reviewer");
    expect(reviewer?.permissions).toContainEqual({
      action: "edit",
      resource: "*",
      effect: "deny",
    });
    expect(reviewer?.permissions).toContainEqual({
      action: "shell",
      resource: "*",
      effect: "deny",
    });
    const implementer = fake.agents.find(
      (a) => a.id === "loomcode-implementer",
    );
    expect(implementer?.permissions).not.toContainEqual(
      expect.objectContaining({ action: "edit", effect: "deny" }),
    );
  });

  it("registers the design-principles skill under its architecture SS7 id", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    expect(SKILL_ID).toBe("loomcode-design-principles");
    expect(fake.skills).toHaveLength(1);
    expect(fake.skills[0]?.id).toBe("loomcode-design-principles");
    expect(fake.skills[0]?.path).toBe(
      "/repo/skills/design-principles/SKILL.md",
    );
    expect(fake.skills[0]?.content).toContain("Version: 0.1.0");
  });

  it("registers the SS2.3 commands; /loomcode-status surfaces the status reply in-session", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    expect(fake.commands.map((c) => c.name).sort()).toEqual([
      "loomcode-init",
      "loomcode-release",
      "loomcode-status",
    ]);

    const status = fake.commands.find((c) => c.name === "loomcode-status");
    if (!status) throw new Error("loomcode-status command not registered");
    await status.execute({ sessionID: "ses_example" });
    expect(fake.syntheticCalls).toEqual([
      {
        sessionID: "ses_example",
        text: JSON.stringify({ initialized: false }),
      },
    ]);
  });

  it("/loomcode-release refuses while release initiation is unimplemented", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    const release = fake.commands.find((c) => c.name === "loomcode-release");
    if (!release) throw new Error("loomcode-release command not registered");
    await expect(release.execute({ sessionID: "ses_example" })).rejects.toThrow(
      /^loomcode: NOT_FOUND:/,
    );
  });

  it("/loomcode-init refuses while its executor is unimplemented", async () => {
    const fake = makeFakeCtx("/repo");
    await register(
      fake.ctx as never,
      deps(() => false),
    );

    const init = fake.commands.find((c) => c.name === "loomcode-init");
    if (!init) throw new Error("loomcode-init command not registered");
    await expect(init.execute({ sessionID: "ses_example" })).rejects.toThrow(
      /^loomcode: NOT_FOUND:/,
    );
    expect(fake.syntheticCalls).toHaveLength(0);
  });
});
