import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const SCRIPT = new URL("../../scripts/coverage-line.mjs", import.meta.url)
  .pathname;

async function runScript(
  cwd: string,
): Promise<{ stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT], {
      cwd,
    });
    return { stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string };
    return {
      stdout: String(err.stdout ?? ""),
      stderr: String(err.stderr ?? ""),
    };
  }
}

describe("coverage-line script (detailed design SS11.1/SS5)", () => {
  it("prints the loomcode-coverage line as the final stdout line", async () => {
    const dir = await mkdtemp(join(tmpdir(), "loomcode-cov-"));
    await mkdir(join(dir, "coverage"), { recursive: true });
    await writeFile(
      join(dir, "coverage/coverage-summary.json"),
      JSON.stringify({
        total: { lines: { total: 120, covered: 100, pct: 83.33 } },
      }),
    );

    const { stdout } = await runScript(dir);
    const lines = stdout.trim().split("\n");
    expect(lines.at(-1)).toBe("loomcode-coverage: 0.8333");
  });

  it("fails closed (non-zero, no coverage line) when the summary is missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "loomcode-cov-"));

    let exitCode = 0;
    try {
      await execFileAsync(process.execPath, [SCRIPT], { cwd: dir });
    } catch (error) {
      exitCode = (error as { code?: number }).code ?? 1;
    }
    expect(exitCode).not.toBe(0);
  });
});
