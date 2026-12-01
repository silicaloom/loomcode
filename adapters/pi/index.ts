import type { CoreExec, CoreOptions, CoreResult, ExecResult } from "./core.ts";
import { runCore } from "./core.ts";

export type InputHandler = (event: unknown, ctx: unknown) => unknown;

export interface CommandContext {
  cwd: string;
  ui: { notify: (text: string, level?: string) => void };
}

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

/**
 * Register loom's command surface with pi. Hooks for the approval, safety,
 * and usage rules are added in later slices; the walking skeleton proves the
 * package loads and `/loom:status` reports stage and gates from the core.
 */
export default function loom(pi: PiApi, deps: LoomDeps = { runCore }): void {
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
