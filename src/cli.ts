import { FsNode } from "./adapters/fs-node.ts";
import { GitCli } from "./adapters/git-cli.ts";
import { initProject } from "./app/init.ts";

const USAGE = [
  "Usage: loomcode <command>",
  "",
  "Commands:",
  "  init    Initialize LoomCode in the current repository",
].join("\n");

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command !== "init") {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  if (args.length > 0) {
    process.stderr.write(`Unexpected arguments: ${args.join(" ")}\n${USAGE}\n`);
    return 1;
  }

  try {
    const result = await initProject({ fs: new FsNode(), git: new GitCli() }, process.cwd());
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
