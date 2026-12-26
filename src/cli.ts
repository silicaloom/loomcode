import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createFsNodeAdapter } from "./adapters/fs-node.ts";
import { createGitCliAdapter } from "./adapters/git-cli.ts";
import { initializeProject } from "./app/init/index.ts";

const USAGE = "Usage: loomcode <command> [options]\nCommands: init";

function formatInitReport(
  result: Extract<Awaited<ReturnType<typeof initializeProject>>, { ok: true }>,
): string {
  const configLine = result.configCreated
    ? `created ${result.configPath}`
    : `kept existing ${result.configPath}`;
  const stateLine = result.stateCreated
    ? `created ${result.stateDir}`
    : `kept existing ${result.stateDir}`;
  const gitignoreLine = result.gitignoreUpdated
    ? "updated .gitignore"
    : "kept existing .gitignore";

  return [
    `Initialized LoomCode in ${result.repositoryRoot}`,
    `  ${configLine}`,
    `  ${stateLine}`,
    `  ${gitignoreLine}`,
    "",
  ].join("\n");
}

async function run(argv: readonly string[]): Promise<number> {
  const command = argv[0];
  if (command === undefined) {
    process.stderr.write(`Missing command.\n${USAGE}\n`);
    return 2;
  }
  if (command !== "init") {
    process.stderr.write(`Unknown command: ${command}\n${USAGE}\n`);
    return 2;
  }
  if (argv.length > 1) {
    process.stderr.write(
      `Unexpected arguments for init: ${argv.slice(1).join(" ")}\n${USAGE}\n`,
    );
    return 2;
  }

  const result = await initializeProject(
    { cwd: process.cwd() },
    { git: createGitCliAdapter(), fs: createFsNodeAdapter() },
  );
  if (!result.ok) {
    process.stderr.write(`LoomCode init failed: ${result.error}\n`);
    return 1;
  }
  process.stdout.write(formatInitReport(result));
  return 0;
}

if (process.argv[1] !== undefined) {
  let isEntrypoint = false;
  try {
    isEntrypoint =
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    process.stderr.write(
      "LoomCode CLI failed: unable to resolve entrypoint path.\n",
    );
    process.exitCode = 1;
  }
  if (isEntrypoint) {
    try {
      process.exitCode = await run(process.argv.slice(2));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      process.stderr.write(`LoomCode CLI failed: ${detail}\n`);
      process.exitCode = 1;
    }
  }
}
