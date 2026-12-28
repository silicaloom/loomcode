import { FsNode } from "./adapters/fs-node.ts";
import { GitCli } from "./adapters/git-cli.ts";
import { initProject } from "./app/init.ts";
import type { CheckInput } from "./core/config.ts";

const USAGE = [
  "Usage: loomcode <command> [options]",
  "",
  "Commands:",
  "  init    Initialize LoomCode in the current repository",
  "",
  "Init options:",
  "  --check <kind>:<name>=<shell command>    Record a confirmed check (repeatable)",
  "                                           kind: test, lint, format, typecheck, coverage",
].join("\n");

type CheckArgResult = { ok: true; check: CheckInput } | { ok: false; error: string };

const CHECK_FORMAT = "<kind>:<name>=<command>";

function invalidCheckArg(raw: string): CheckArgResult {
  return { ok: false, error: `Invalid --check value '${raw}': expected ${CHECK_FORMAT}` };
}

function parseCheckArg(raw: string): CheckArgResult {
  const equalsIndex = raw.indexOf("=");
  if (equalsIndex === -1) {
    return invalidCheckArg(raw);
  }
  const left = raw.slice(0, equalsIndex);
  const command = raw.slice(equalsIndex + 1);
  const colonIndex = left.indexOf(":");
  if (colonIndex === -1) {
    return invalidCheckArg(raw);
  }
  return {
    ok: true,
    check: {
      kind: left.slice(0, colonIndex),
      name: left.slice(colonIndex + 1),
      command,
    },
  };
}

function parseInitArgs(
  args: string[],
): { ok: true; checks: CheckInput[] } | { ok: false; error: string } {
  const checks: CheckInput[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== "--check") {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    const value = args[index + 1];
    if (value === undefined) {
      return { ok: false, error: `Missing value for --check: expected ${CHECK_FORMAT}` };
    }
    const parsed = parseCheckArg(value);
    if (!parsed.ok) {
      return parsed;
    }
    checks.push(parsed.check);
    index += 1;
  }
  return { ok: true, checks };
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command !== "init") {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }

  const parsedArgs = parseInitArgs(args);
  if (!parsedArgs.ok) {
    process.stderr.write(`Error: ${parsedArgs.error}\n${USAGE}\n`);
    return 1;
  }

  try {
    const result = await initProject({ fs: new FsNode(), git: new GitCli() }, process.cwd(), {
      checks: parsedArgs.checks,
    });
    if (!result.ok) {
      process.stderr.write(`Error: ${result.message}\n`);
      return 1;
    }

    const lines = [`Initialized LoomCode at ${result.root}`];
    for (const path of result.created) {
      lines.push(`  created ${path}`);
    }
    for (const path of result.preserved) {
      lines.push(`  preserved ${path}`);
    }
    for (const path of result.updated) {
      lines.push(`  updated ${path}`);
    }
    for (const check of result.recordedChecks) {
      lines.push(`  recorded check ${check.name} (${check.kind}): ${check.command}`);
    }
    lines.push(`  ${result.gitignoreUpdated ? "updated" : "unchanged"} .gitignore`);
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Error: ${detail}\n`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
