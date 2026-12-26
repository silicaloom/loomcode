import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { createFsNodeAdapter } from "../../src/adapters/fs-node.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("fs-node adapter", () => {
  const adapter = createFsNodeAdapter();

  it("reports true for files, directories and dangling symlinks via lstat", async () => {
    const dir = makeTempDir("loomcode-fs-exists-");
    const file = path.join(dir, "file.txt");
    const subdir = path.join(dir, "sub");
    const dangling = path.join(dir, "dangling");

    await adapter.writeText(file, "hello\n");
    await adapter.ensureDir(subdir);
    fs.symlinkSync(path.join(dir, "missing-target"), dangling);

    assert.equal(await adapter.exists(file), true);
    assert.equal(await adapter.exists(subdir), true);
    assert.equal(await adapter.exists(dangling), true);
    assert.equal(await adapter.exists(path.join(dir, "missing")), false);
    assert.equal(await adapter.readText(file), "hello\n");
  });

  it("rethrows non-ENOENT errors from exists()", async () => {
    const dir = makeTempDir("loomcode-fs-err-");
    const file = path.join(dir, "file.txt");
    await adapter.writeText(file, "content");

    await assert.rejects(
      () => adapter.exists(path.join(file, "child")),
      (error: NodeJS.ErrnoException) => error.code === "ENOTDIR",
    );
  });

  it("creates directories idempotently and rejects regular files and dangling symlinks", async () => {
    const dir = makeTempDir("loomcode-fs-mkdir-");
    const nested = path.join(dir, "a", "b");
    const file = path.join(dir, "regular");
    const dangling = path.join(dir, "dangling");

    await adapter.ensureDir(nested);
    await adapter.ensureDir(nested);
    assert.equal(fs.statSync(nested).isDirectory(), true);

    await adapter.writeText(file, "not a dir");
    await assert.rejects(
      () => adapter.ensureDir(file),
      (error: NodeJS.ErrnoException) => error.code === "EEXIST",
    );

    fs.symlinkSync(path.join(dir, "missing-target"), dangling);
    await assert.rejects(
      () => adapter.ensureDir(dangling),
      (error: NodeJS.ErrnoException) =>
        error.code === "EEXIST" || error.code === "ENOENT",
    );
  });
});
