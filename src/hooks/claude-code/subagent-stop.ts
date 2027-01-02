import { ClockSystem } from "../../adapters/clock-system.ts";
import { FsNode } from "../../adapters/fs-node.ts";
import { GhCli } from "../../adapters/gh-cli.ts";
import { GitCli } from "../../adapters/git-cli.ts";
import { recordReviewVerdict } from "../../app/review.ts";
import { errorDetail } from "../../app/errors.ts";

interface SubagentStopPayload {
  cwd?: unknown;
  agent_id?: unknown;
  agent_type?: unknown;
  last_assistant_message?: unknown;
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
  const payload = parsed as SubagentStopPayload;
  const agentId = payload.agent_id;
  const agentType = payload.agent_type;
  const message = payload.last_assistant_message;
  if (typeof agentId !== "string" || typeof agentType !== "string" || typeof message !== "string") {
    return 0;
  }
  const cwd =
    typeof payload.cwd === "string" && payload.cwd.length > 0 ? payload.cwd : process.cwd();

  try {
    const result = await recordReviewVerdict(
      { fs: new FsNode(), git: new GitCli(), clock: new ClockSystem(), github: new GhCli() },
      cwd,
      { agentId, agentType, message },
    );
    if (!result.ok) {
      process.stderr.write(`LoomCode review verdict not recorded: ${result.message}\n`);
      return 0;
    }
    if (!result.recorded) {
      process.stderr.write(`LoomCode review verdict ignored: ${result.reason}\n`);
      return 0;
    }
    process.stdout.write(
      `Recorded review verdict for story ${result.storyId} round ${result.round}: ${result.verdict}\n`,
    );
  } catch (error) {
    process.stderr.write(`LoomCode review verdict not recorded: ${errorDetail(error)}\n`);
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`LoomCode review verdict not recorded: ${errorDetail(error)}\n`);
  process.exitCode = 0;
}
