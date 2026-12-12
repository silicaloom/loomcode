import { Agent, Plugin, Skill } from "@opencode/plugin";
import { Schema } from "effect";

/** Skill id: architecture SS7 is its single normative home (DEC-11). */
export const SKILL_ID = "loomcode-design-principles";
/** Initial skill version (architecture SS7); bump on every skill content change. */
export const SKILL_VERSION = "0.1.0";

export interface SkillRegistration {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Resolved absolute package SKILL.md path. */
  readonly path: string;
  /** SKILL.md content, read as data by the composition root (architecture SS3.1 rule 5). */
  readonly content: string;
}

export interface LoomcodeDeps {
  /** True once a managed project has been initialized (state store exists). Full state access arrives with US-06. */
  readonly isInitialized: () => boolean;
  readonly skill: SkillRegistration;
}

interface ToolResultShape {
  readonly output?: unknown;
  readonly content?: string;
}

interface ToolDef {
  readonly name: string;
  readonly description: string;
  readonly input: unknown;
  readonly output?: unknown;
  readonly execute: (input: unknown) => Promise<ToolResultShape>;
}

const subjectSchema = Schema.Union([
  Schema.Struct({ subjectKind: Schema.Literal("task"), taskId: Schema.String }),
  Schema.Struct({
    subjectKind: Schema.Literal("release"),
    version: Schema.String,
  }),
]);

const approvalKindSchema = Schema.Literals(["requirements", "architecture"]);

/** Skeleton refusal: later stories replace these executors with gated implementations. */
function notImplemented(name: string): ToolDef["execute"] {
  return async () => {
    throw new Error(
      `loomcode: NOT_FOUND: loomcode_${name} is not implemented yet (skeleton registers the surface; behavior lands per-story)`,
    );
  };
}

function stub(
  name: string,
  description: string,
  input: ToolDef["input"],
): ToolDef {
  return { name, description, input, execute: notImplemented(name) };
}

function buildTools(deps: LoomcodeDeps): ToolDef[] {
  const statusExecute: ToolDef["execute"] = async () => {
    const output = { initialized: deps.isInitialized() };
    return { output, content: JSON.stringify(output) };
  };

  return [
    stub(
      "init",
      "Initialize LoomCode for this project (release branch, story registry, verification set).",
      Schema.Struct({
        releaseBranch: Schema.String,
        stories: Schema.Array(Schema.String),
        verification: Schema.Struct({
          commands: Schema.Record(Schema.String, Schema.String),
          timeoutSecondsPerCommand: Schema.optionalKey(Schema.Number),
          coverage: Schema.Struct({
            target: Schema.Struct({ lines: Schema.Number }),
          }),
        }),
      }),
    ),
    stub(
      "record_approval",
      "Bind a developer approval (requirements or architecture) to the exact merged PR revision.",
      Schema.Struct({ kind: approvalKindSchema, sourcePr: Schema.Number }),
    ),
    stub(
      "begin_change",
      "Start a Stage-6 change: clear one approval binding and re-enter its gate.",
      Schema.Struct({ kind: approvalKindSchema, reason: Schema.String }),
    ),
    {
      name: "status",
      description:
        "Report LoomCode stage, active task, story progress, PR and gate states (read-only).",
      input: Schema.Struct({}),
      output: Schema.Struct({ initialized: Schema.Boolean }),
      execute: statusExecute,
    },
    stub(
      "start_task",
      "Start the single active task for a registered story in its own worktree.",
      Schema.Struct({
        taskId: Schema.String,
        story: Schema.String,
        title: Schema.String,
        implementer: Schema.Literals(["main", "subagent"]),
        delegationRationale: Schema.String,
      }),
    ),
    stub(
      "record_evidence",
      "Move an evidence file into the canonical store bound to the current commit.",
      Schema.Struct({
        kind: Schema.Literals([
          "tdd-red",
          "tdd-green",
          "developer-direction",
          "note",
          "spike",
        ]),
        sourcePath: Schema.String,
        taskId: Schema.optionalKey(Schema.String),
      }),
    ),
    stub(
      "record_tdd",
      "Bind recorded TDD red/green evidence to the active task.",
      Schema.Struct({ taskId: Schema.String }),
    ),
    stub(
      "run_verification",
      "Run the declared verification set for a task or release subject and record the result.",
      Schema.Struct({ subject: subjectSchema }),
    ),
    stub(
      "open_pr",
      "Open (or reuse) the task PR from the verified latest commit.",
      Schema.Struct({ taskId: Schema.String }),
    ),
    stub(
      "request_review",
      "Spawn the fresh-context reviewer for a subject and await its verdict.",
      Schema.Struct({
        subject: subjectSchema,
        resolutions: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              findingId: Schema.String,
              resolution: Schema.String,
            }),
          ),
        ),
        developerDirection: Schema.optionalKey(Schema.String),
      }),
    ),
    stub(
      "submit_review",
      "Reviewer-only: submit exactly one pass/changes-requested/failed verdict with findings.",
      Schema.Struct({
        roundId: Schema.String,
        verdict: Schema.Literals(["pass", "changes_requested", "failed"]),
        findings: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            severity: Schema.Literals(["blocking", "non_blocking"]),
            summary: Schema.String,
            refs: Schema.Array(Schema.String),
          }),
        ),
      }),
    ),
    stub(
      "record_resolution",
      "Record how one review finding was resolved.",
      Schema.Struct({
        subject: subjectSchema,
        findingId: Schema.String,
        resolution: Schema.String,
      }),
    ),
    stub(
      "merge",
      "Merge a subject through the gate (latest-commit review, verification, mergeable).",
      Schema.Struct({ subject: subjectSchema }),
    ),
    stub(
      "open_release_pr",
      "Open the release PR (release branch to main) once every registered story merged.",
      Schema.Struct({ version: Schema.String }),
    ),
    stub(
      "create_tag",
      "Create the release tag at the merge commit after GitHub confirms the release merge.",
      Schema.Struct({ version: Schema.String }),
    ),
  ];
}

/**
 * Registers the LoomCode surface with the host: tools (namespace `loomcode`),
 * agents, commands, and the design-principles skill (detailed design SS2).
 * Called by the composition root with injected dependencies.
 */
export async function register(
  ctx: Plugin.Context,
  deps: LoomcodeDeps,
): Promise<void> {
  const tools = buildTools(deps);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  await ctx.tool.transform((editor) => {
    editor.namespace({
      name: "loomcode",
      description:
        "LoomCode seven-stage workflow tools (gated, evidence-bound).",
    });
    for (const tool of tools) {
      editor.add({
        name: tool.name,
        description: tool.description,
        input: tool.input as never,
        ...(tool.output === undefined ? {} : { output: tool.output as never }),
        options: { codemode: false },
        execute: tool.execute as never,
      });
    }
  });

  await ctx.agent.transform((editor) => {
    editor.update("loomcode-reviewer", (agent) => {
      agent.name = "loomcode-reviewer" as Agent.Name;
      agent.mode = "subagent";
      agent.description =
        "Fresh-context independent reviewer spawned by LoomCode; read-only, submits one verdict per round.";
      agent.system =
        "You are the LoomCode reviewer. Review only; make no edits. Submit exactly one loomcode_submit_review verdict applying the design-principles skill.";
      agent.hidden = false;
      // Empty permissions would inherit host defaults allowing edit/shell;
      // deny both explicitly (exact tool-permission spellings are US-03's pin).
      agent.permissions = [
        { action: "edit", resource: "*", effect: "deny" },
        { action: "shell", resource: "*", effect: "deny" },
      ];
    });
    editor.update("loomcode-implementer", (agent) => {
      agent.name = "loomcode-implementer" as Agent.Name;
      agent.mode = "subagent";
      agent.description =
        "Implementer for a delegated LoomCode task running in its own worktree.";
      agent.system =
        "You are implementing one LoomCode task. Follow TDD and the design-principles skill; record evidence through LoomCode tools.";
      agent.hidden = false;
      agent.permissions = [];
    });
  });

  await ctx.skill.transform((editor) => {
    editor.add({
      id: deps.skill.id as Skill.ID,
      name: deps.skill.name as Skill.Name,
      description: deps.skill.description,
      path: deps.skill.path as Skill.Info["path"],
      content: deps.skill.content,
    });
  });

  await ctx.command.transform((editor) => {
    editor.add({
      name: "loomcode-status",
      description: "Report LoomCode workflow status for this project.",
      execute: async (input) => {
        const status = byName.get("status");
        if (!status)
          throw new Error("loomcode: NOT_FOUND: status tool missing");
        const result = await status.execute({});
        await ctx.session.synthetic({
          sessionID: input.sessionID,
          text: result.content ?? "",
        });
      },
    });
    editor.add({
      name: "loomcode-init",
      description: "Initialize LoomCode for this project.",
      execute: async () => {
        const init = byName.get("init");
        if (!init) throw new Error("loomcode: NOT_FOUND: init tool missing");
        await init.execute({});
      },
    });
    editor.add({
      name: "loomcode-release",
      description: "Initiate a LoomCode release (developer-invoked).",
      execute: async () => {
        const openReleasePr = byName.get("open_release_pr");
        if (!openReleasePr) {
          throw new Error("loomcode: NOT_FOUND: open_release_pr tool missing");
        }
        await openReleasePr.execute({});
      },
    });
  });
}
