import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { makeTempDir } from "./temp.ts";

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export async function installFakeGh(): Promise<{
  binDir: string;
  env: NodeJS.ProcessEnv;
}> {
  const binDir = await makeTempDir("loomcode-fake-gh-");
  const script = join(import.meta.dirname, "fake-gh.ts");
  const wrapper = `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(script)} "$@"\n`;
  await writeFile(join(binDir, "gh"), wrapper, { mode: 0o755 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
  };
  return { binDir, env };
}
