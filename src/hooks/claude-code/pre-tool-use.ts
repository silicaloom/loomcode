import { GitCli } from "../../adapters/git-cli.ts";
import { evaluatePreToolUse } from "../../core/approval-guard.ts";

interface HookPayload {
  cwd?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<number> {
  const raw = await readStdin();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!isRecord(parsed)) {
    return 0;
  }

  const payload = parsed as HookPayload;
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const toolInput: unknown = payload.tool_input;
  const cwd =
    typeof payload.cwd === "string" && payload.cwd.length > 0 ? payload.cwd : process.cwd();
  const repoRoot = await new GitCli().getRepositoryRoot(cwd).catch(() => null);
  const decision = evaluatePreToolUse(toolName, toolInput, repoRoot ?? cwd);
  if (decision === null) {
    return 0;
  }

  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision.decision,
        permissionDecisionReason: decision.reason,
      },
    })}\n`,
  );
  return 0;
}

process.exitCode = await main();
