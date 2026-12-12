import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const REPO_ROOT = new URL("../../", import.meta.url).pathname;
const DEPCRUISE = join(REPO_ROOT, "node_modules/.bin/depcruise");

async function runBoundaries(
  cwd: string,
): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      DEPCRUISE,
      ["src", "--config", ".dependency-cruiser.cjs"],
      { cwd },
    );
    return { code: 0, output: `${stdout}\n${stderr}` };
  } catch (error) {
    const err = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: err.code ?? 1,
      output: `${err.stdout ?? ""}\n${err.stderr ?? ""}`,
    };
  }
}

describe("AC-2.5 boundary proof (detailed design SS11.2)", () => {
  it("clean skeleton passes; a scratch core->adapter import fails the boundaries command", async () => {
    const dir = await mkdtemp(join(tmpdir(), "loomcode-boundaries-"));
    await cp(join(REPO_ROOT, "src"), join(dir, "src"), { recursive: true });
    await cp(
      join(REPO_ROOT, ".dependency-cruiser.cjs"),
      join(dir, ".dependency-cruiser.cjs"),
    );

    const clean = await runBoundaries(dir);
    expect(clean.code).toBe(0);

    await mkdir(join(dir, "src/adapters"), { recursive: true });
    await mkdir(join(dir, "src/core"), { recursive: true });
    await writeFile(
      join(dir, "src/adapters/scratch-adapter.ts"),
      "export const scratch = 1;\n",
    );
    await writeFile(
      join(dir, "src/core/violation.ts"),
      'import { scratch } from "../adapters/scratch-adapter.js";\nexport const violation = scratch;\n',
    );

    const violated = await runBoundaries(dir);
    expect(violated.code).not.toBe(0);
    expect(violated.output).toContain("core-no-host-or-adapter");
  }, 120_000);
});
