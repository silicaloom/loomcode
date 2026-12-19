#!/usr/bin/env node
import { resolve } from "node:path";

import { checkChangelog, writeChangelog } from "../src/core/changelog.ts";

const USAGE = "Usage: node scripts/changelog.mjs --write|--check [--root <dir>]";

function parseArgs(argv) {
  let mode;
  let root = resolve(import.meta.dirname, "..");
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write" || arg === "--check") {
      if (mode !== undefined) {
        throw new Error("Specify exactly one of --write or --check");
      }
      mode = arg === "--write" ? "write" : "check";
      continue;
    }
    if (arg === "--root") {
      const value = argv[index + 1];
      if (!value) {
        throw new Error("--root requires a directory argument");
      }
      root = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  if (mode === undefined) {
    throw new Error("Specify one of --write or --check");
  }
  return { mode, root };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exit(2);
  }

  try {
    if (options.mode === "write") {
      writeChangelog(options.root);
      console.log("Wrote CHANGELOG.md");
      return;
    }
    const result = checkChangelog(options.root);
    if (result.matches) {
      console.log("CHANGELOG.md is up to date");
      return;
    }
    if (result.actual === null) {
      console.error("CHANGELOG.md is missing; run node scripts/changelog.mjs --write");
    } else {
      console.error(
        "CHANGELOG.md does not match generated release notes; run node scripts/changelog.mjs --write",
      );
    }
    process.exit(1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

main();
