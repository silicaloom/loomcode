import type { CoreExec, CoreOptions, CoreResult, ExecResult } from "./core.ts";
import { isDecision, runCore } from "./core.ts";

export interface HookContext {
  cwd: string;
  ui: { notify: (text: string, level?: string) => void };
}

export type InputHandler = (event: unknown, ctx: HookContext) => unknown;

export interface CommandContext extends HookContext {
  isIdle: () => boolean;
}

export interface PiApi {
  on: (event: string, handler: InputHandler) => void;
  registerCommand: (
    name: string,
    options: { description: string; handler: (args: string, ctx: CommandContext) => unknown },
  ) => void;
  sendUserMessage: (text: string) => unknown;
}

export interface LoomDeps {
  runCore: (args: string[], options: CoreOptions) => Promise<CoreResult>;
}

export type { CoreExec, ExecResult };

type ProtocolSource = "interactive" | "agent" | "rpc";
type ProtocolTool = "edit" | "write" | "bash";

const STAGE_COMMANDS = [
  ["spec", "Clarify user-visible requirements before design or code"],
  ["design", "Turn approved requirements into architecture and a slice backlog"],
  ["build", "Implement one slice with red-before-green TDD and one review"],
  ["fix", "Triage reported issues and add prioritized fix slices"],
  ["release", "Prepare a versioned release and its human-approved release report"],
] as const;

/** The structured discovery tools the review and explore children may use. */
export const READ_ONLY_TOOLS = "read,grep,find";

/** The read-only reviewer child command the build stage feeds to `loom review`. */
export function reviewerCommand(): string {
  return `pi --mode json --no-session --no-extensions --tools ${READ_ONLY_TOOLS}`;
}

/** The bounded read-only explorer child command the core runs behind `loom explore`. */
export function exploreCommand(): string {
  return `pi --mode json --no-session --no-extensions --tools ${READ_ONLY_TOOLS}`;
}

export type ProtocolEvent =
  | {
      protocol: 1;
      kind: "human_prompt";
      cwd: string;
      text: string;
      source: ProtocolSource;
    }
  | {
      protocol: 1;
      kind: "tool_call";
      cwd: string;
      tool: ProtocolTool;
      input: Record<string, unknown>;
    }
  | {
      protocol: 1;
      kind: "turn_end";
      cwd: string;
      final: boolean;
      usage?: Record<string, number>;
    }
  | {
      protocol: 1;
      kind: "session_start";
      cwd: string;
    };

interface ProtocolDecision {
  decision: "allow" | "block" | "transform" | "inject";
  reason?: string;
  text?: string;
  report?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function promptSource(source: unknown): ProtocolSource {
  if (source === "interactive" || source === "rpc") {
    return source;
  }
  return "agent";
}

function normalizeTool(toolName: unknown): ProtocolTool | undefined {
  if (toolName === "edit" || toolName === "write" || toolName === "bash") {
    return toolName;
  }
  return undefined;
}

const USAGE_FIELDS = ["input", "output", "cacheRead", "cacheWrite", "reasoning"] as const;

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Extract pi's native message usage, keeping token classes and cost separate. */
export function nativeUsage(native: unknown): Record<string, number> | undefined {
  const event = asRecord(native);
  const message = event ? asRecord(event.message) : undefined;
  const raw = (event ? asRecord(event.usage) : undefined) ?? (message ? asRecord(message.usage) : undefined);
  if (!raw) {
    return undefined;
  }

  const usage: Record<string, number> = {};
  for (const field of USAGE_FIELDS) {
    const value = nonNegative(raw[field]);
    if (value !== undefined) {
      usage[field] = value;
    }
  }

  const cost = raw.cost;
  const total = typeof cost === "number" ? nonNegative(cost) : nonNegative(asRecord(cost)?.total);
  if (total !== undefined) {
    usage.cost = total;
  }
  return Object.keys(usage).length > 0 ? usage : undefined;
}

/**
 * Translate one native pi event into the protocol event the core understands.
 * Unknown events and tools return undefined so the adapter stays inert.
 */
export function toProtocolEvent(
  name: string,
  native: unknown,
  cwd: string,
): ProtocolEvent | undefined {
  const event = asRecord(native);
  if (!event) {
    return undefined;
  }
  if (name === "input") {
    if (typeof event.text !== "string" || event.text.length === 0) {
      return undefined;
    }
    return {
      protocol: 1,
      kind: "human_prompt",
      cwd,
      text: event.text,
      source: promptSource(event.source),
    };
  }
  if (name === "tool_call") {
    const tool = normalizeTool(event.toolName);
    if (!tool) {
      return undefined;
    }
    return {
      protocol: 1,
      kind: "tool_call",
      cwd,
      tool,
      input: asRecord(event.input) ?? {},
    };
  }
  if (name === "turn_end" || name === "agent_settled") {
    const usage = nativeUsage(event);
    const turnEnd: ProtocolEvent = {
      protocol: 1,
      kind: "turn_end",
      cwd,
      final: name === "agent_settled",
    };
    return usage ? { ...turnEnd, usage } : turnEnd;
  }
  if (name === "session_start") {
    return { protocol: 1, kind: "session_start", cwd };
  }
  return undefined;
}

function asDecision(value: unknown): ProtocolDecision | undefined {
  return isDecision(value) ? (value as ProtocolDecision) : undefined;
}

/**
 * Surface one protocol decision through the native pi event result. The core
 * decides; the adapter only translates.
 */
export function surfaceDecision(
  name: string,
  value: unknown,
  ctx: HookContext,
  native?: unknown,
): unknown {
  const decision = asDecision(value);
  if (!decision) {
    return undefined;
  }
  if (decision.report) {
    ctx.ui.notify(decision.report, "info");
  }
  if (name === "input") {
    if (decision.decision === "transform" || decision.decision === "inject") {
      return { action: "transform", text: decision.text };
    }
    if (decision.decision === "block") {
      ctx.ui.notify(decision.reason ?? "loom blocked this prompt", "error");
      return { action: "handled" };
    }
    return { action: "continue" };
  }
  if (decision.decision === "block") {
    return { block: true, reason: decision.reason ?? "loom blocked this tool call" };
  }
  if (decision.decision === "inject" && name === "turn_end") {
    const event = asRecord(native);
    const entries = event && Array.isArray(event.entries) ? event.entries : [];
    return {
      entries: [
        ...entries,
        {
          type: "custom_message",
          customType: "loom-stage",
          content: decision.text,
          display: false,
        },
      ],
    };
  }
  return undefined;
}

/**
 * Register loom's command surface with pi. Every hook delegates the workflow
 * rules to the core through `protocol: 1`; the adapter adds none of its own.
 */
export default function loom(pi: PiApi, deps: LoomDeps = { runCore }): void {
  const runHook = async (name: string, event: unknown, ctx: HookContext): Promise<unknown> => {
    const protocolEvent = toProtocolEvent(name, event, ctx.cwd);
    const inert = name === "input" ? { action: "continue" } : undefined;
    if (!protocolEvent) {
      return inert;
    }
    const result = await deps.runCore(["hook"], {
      cwd: ctx.cwd,
      input: JSON.stringify(protocolEvent),
    });
    if (!result.ok) {
      ctx.ui.notify(result.error ?? "loom hook failed", "error");
      return inert;
    }
    return surfaceDecision(name, result.decision, ctx, event);
  };

  pi.on("input", (event, ctx) => runHook("input", event, ctx));
  pi.on("tool_call", (event, ctx) => runHook("tool_call", event, ctx));
  pi.on("turn_end", (event, ctx) => runHook("turn_end", event, ctx));
  pi.on("agent_settled", (event, ctx) => runHook("agent_settled", event, ctx));
  pi.on("session_start", (event, ctx) => runHook("session_start", event, ctx));

  pi.registerCommand("loom:status", {
    description: "Show the loom stage and gate statuses",
    handler: async (_args: string, ctx: CommandContext) => {
      const result = await deps.runCore(["status"], { cwd: ctx.cwd });
      if (!result.ok) {
        ctx.ui.notify(result.error ?? "loom status failed", "error");
        return;
      }
      ctx.ui.notify(result.stdout, "info");
    },
  });

  for (const [stage, description] of STAGE_COMMANDS) {
    pi.registerCommand(`loom:${stage}`, {
      description,
      handler: async (args: string, ctx: CommandContext) => {
        if (!ctx.isIdle()) {
          ctx.ui.notify(
            "loom: the agent is busy; wait for it to settle before starting a stage",
            "error",
          );
          return;
        }
        const request = args.trim();
        const coreArgs: string[] = request ? ["stage", stage, request] : ["stage", stage];
        const result = await deps.runCore(coreArgs, { cwd: ctx.cwd });
        if (!result.ok) {
          ctx.ui.notify(result.error ?? `loom ${stage} failed`, "error");
          return;
        }
        pi.sendUserMessage(result.stdout);
      },
    });
  }

  pi.registerCommand("loom:explore", {
    description: "Explore one slice in a bounded read-only child and keep only its summary",
    handler: async (args: string, ctx: CommandContext) => {
      if (!ctx.isIdle()) {
        ctx.ui.notify(
          "loom: the agent is busy; wait for it to settle before exploring",
          "error",
        );
        return;
      }
      const request = args.trim();
      if (!request) {
        ctx.ui.notify("loom:explore needs a bounded prompt", "error");
        return;
      }
      const result = await deps.runCore(["explore", "--", request], { cwd: ctx.cwd });
      if (!result.ok) {
        ctx.ui.notify(result.error ?? "loom explore failed", "error");
        return;
      }
      ctx.ui.notify(result.stdout, "info");
    },
  });
  pi.registerCommand("loom:review", {
    description: "Run one independent read-only review for a slice",
    handler: async (args: string, ctx: CommandContext) => {
      if (!ctx.isIdle()) {
        ctx.ui.notify(
          "loom: the agent is busy; wait for it to settle before reviewing",
          "error",
        );
        return;
      }
      const request = args.trim();
      if (!request) {
        ctx.ui.notify("loom:review needs a slice id (Snn)", "error");
        return;
      }
      const result = await deps.runCore(
        ["review", ...request.split(/\s+/), "--command", reviewerCommand()],
        { cwd: ctx.cwd, timeoutMs: 900_000 },
      );
      if (!result.ok) {
        ctx.ui.notify(result.error ?? "loom review failed", "error");
        return;
      }
      if (result.stderr) {
        ctx.ui.notify(result.stderr, "info");
      }
      pi.sendUserMessage(result.stdout);
    },
  });

}
