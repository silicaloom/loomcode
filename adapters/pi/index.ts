import type { CoreExec, CoreOptions, CoreResult, ExecResult } from "./core.ts";
import { isDecision, runCore } from "./core.ts";

export interface HookContext {
  cwd: string;
  ui: { notify: (text: string, level?: string) => void };
}

export type InputHandler = (event: unknown, ctx: HookContext) => unknown;

export type CommandContext = HookContext;

export interface PiApi {
  on: (event: string, handler: InputHandler) => void;
  registerCommand: (
    name: string,
    options: { description: string; handler: (args: string, ctx: CommandContext) => unknown },
  ) => void;
}

export interface LoomDeps {
  runCore: (args: string[], options: CoreOptions) => Promise<CoreResult>;
}

export type { CoreExec, ExecResult };

type ProtocolSource = "interactive" | "agent" | "rpc";
type ProtocolTool = "edit" | "write" | "bash";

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
  return undefined;
}

function asDecision(value: unknown): ProtocolDecision | undefined {
  return isDecision(value) ? (value as ProtocolDecision) : undefined;
}

/**
 * Surface one protocol decision through the native pi event result. The core
 * decides; the adapter only translates.
 */
export function surfaceDecision(name: string, value: unknown, ctx: HookContext): unknown {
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
    return surfaceDecision(name, result.decision, ctx);
  };

  pi.on("input", (event, ctx) => runHook("input", event, ctx));
  pi.on("tool_call", (event, ctx) => runHook("tool_call", event, ctx));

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
}
