import {
  evaluateShellCommand,
  inspectShellCommand,
  type GuardDecision,
  type ToolCall,
} from "../../core/guard/index.ts";
import type { GitPort } from "../../ports/git.ts";

export interface GuardDependencies {
  readonly git: GitPort;
}

export async function guardToolCall(
  call: ToolCall,
  deps: GuardDependencies,
): Promise<GuardDecision> {
  const initial = inspectShellCommand(call.command);
  if (initial.decision !== "needs-branch") {
    return initial;
  }

  if (!call.cwd) {
    return { decision: "deny", reason: initial.reasonIfMain };
  }

  let currentBranch: string | undefined;
  try {
    currentBranch = await deps.git.getCurrentBranch(call.cwd);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      decision: "deny",
      reason: `${initial.reasonIfMain} (failed to determine current branch: ${detail})`,
    };
  }

  if (currentBranch === undefined) {
    return {
      decision: "deny",
      reason: `${initial.reasonIfMain} (current branch could not be determined)`,
    };
  }

  return evaluateShellCommand(call.command, { currentBranch });
}
