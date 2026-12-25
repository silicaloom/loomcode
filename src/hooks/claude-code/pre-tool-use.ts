import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createGitCliAdapter } from "../../adapters/git-cli.ts";
import {
  guardToolCall,
  type GuardDependencies,
} from "../../app/guard/index.ts";

function formatDeny(reason: string): string {
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function handlePreToolUseRaw(
  rawInput: string,
  deps: GuardDependencies,
): Promise<string> {
  try {
    if (rawInput.trim() === "") {
      return formatDeny("PreToolUse hook received empty input.");
    }

    const parsed: unknown = JSON.parse(rawInput);
    if (!isRecord(parsed)) {
      return formatDeny("PreToolUse hook payload must be a JSON object.");
    }

    const toolName = parsed.tool_name;
    if (typeof toolName !== "string" || toolName.length === 0) {
      return formatDeny("PreToolUse hook payload is missing tool_name.");
    }

    if (toolName !== "Bash") {
      return "";
    }

    const toolInput = parsed.tool_input;
    if (!isRecord(toolInput) || typeof toolInput.command !== "string") {
      return formatDeny(
        "PreToolUse Bash payload is missing a string tool_input.command.",
      );
    }

    const cwd = typeof parsed.cwd === "string" ? parsed.cwd : undefined;
    const result = await guardToolCall(
      { kind: "shell", command: toolInput.command, cwd },
      deps,
    );

    if (result.decision === "deny") {
      return formatDeny(result.reason);
    }
    return "";
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return formatDeny(`PreToolUse hook failed closed: ${detail}`);
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  try {
    const raw = await readStdin();
    const output = await handlePreToolUseRaw(raw, {
      git: createGitCliAdapter(),
    });
    if (output.length > 0) {
      process.stdout.write(`${output}\n`);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      `${formatDeny(`PreToolUse hook failed closed: ${detail}`)}\n`,
    );
  }
}

if (process.argv[1] !== undefined) {
  let isEntrypoint = false;
  try {
    isEntrypoint =
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    process.stdout.write(
      `${formatDeny("PreToolUse hook failed closed: unable to resolve entrypoint path.")}\n`,
    );
  }
  if (isEntrypoint) {
    await main();
  }
}
