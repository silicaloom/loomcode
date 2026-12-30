import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { join } from "node:path";
import { realpath } from "node:fs/promises";
import { ProcessNode } from "../../src/adapters/process-node.ts";
import { makeTempDir, removeTempDir } from "../helpers/temp.ts";

const EMPTY_DIGEST = createHash("sha256").update("").digest("hex");

function digest(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

describe("adapters/process-node", () => {
  it("captures exit codes and output digests for passing commands", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const runner = new ProcessNode();

    const result = await runner.run(dir, "printf 'hello\\n'; printf 'warn\\n' >&2");
    assert.deepEqual(result, {
      exitCode: 0,
      stdoutDigest: digest("hello\n"),
      stderrDigest: digest("warn\n"),
    });
  });

  it("returns non-zero exit codes and empty-output digests", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const runner = new ProcessNode();

    const failed = await runner.run(dir, "printf 'out'; printf 'err' >&2; exit 3");
    assert.deepEqual(failed, {
      exitCode: 3,
      stdoutDigest: digest("out"),
      stderrDigest: digest("err"),
    });

    const quiet = await runner.run(dir, "true");
    assert.deepEqual(quiet, {
      exitCode: 0,
      stdoutDigest: EMPTY_DIGEST,
      stderrDigest: EMPTY_DIGEST,
    });

    const missingCommand = await runner.run(dir, "loomcode-command-that-does-not-exist-xyz");
    assert.equal(missingCommand.exitCode, 127);
  });

  it("runs commands in the requested working directory", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const runner = new ProcessNode();
    const result = await runner.run(dir, "pwd");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdoutDigest, digest(`${await realpath(dir)}\n`));
  });

  it("digests large outputs without buffering them whole", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const runner = new ProcessNode();
    const node = process.execPath;
    const repeated = "a".repeat(200000);
    const result = await runner.run(
      dir,
      `${JSON.stringify(node)} -e "process.stdout.write('a'.repeat(200000))"`,
    );
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdoutDigest, digest(repeated));
  });

  it(
    "reports signal termination as a null exit code",
    { skip: process.platform === "win32" },
    async () => {
      const dir = await makeTempDir();
      dirs.push(dir);
      const runner = new ProcessNode();
      const result = await runner.run(dir, "kill -TERM $$");
      assert.equal(result.exitCode, null);
      assert.equal(result.stderrDigest, EMPTY_DIGEST);
    },
  );

  it("reports a missing working directory as a failed run", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const runner = new ProcessNode();
    const result = await runner.run(join(dir, "missing"), "true");
    assert.equal(result.exitCode, null);
    assert.equal(result.stdoutDigest, EMPTY_DIGEST);
    assert.equal(result.stderrDigest, EMPTY_DIGEST);
  });
});
