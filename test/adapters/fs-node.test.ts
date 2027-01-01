import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { readFile as readFileNode, readdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { FsNode } from "../../src/adapters/fs-node.ts";
import { makeTempDir, removeTempDir } from "../helpers/temp.ts";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

describe("adapters/fs-node", () => {
  it("checks existence, reads, writes, and creates nested directories", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const fs = new FsNode();

    const file = join(dir, "file.txt");
    const nested = join(dir, "a", "b");
    assert.equal(await fs.entryKind(file), "missing");
    assert.equal(await fs.entryKind(nested), "missing");

    await fs.mkdir(nested);
    assert.equal(await fs.entryKind(nested), "directory");

    await fs.writeFile(file, "hello\n");
    assert.equal(await fs.entryKind(file), "file");
    assert.equal(await fs.readFile(file), "hello\n");

    await fs.writeFile(file, "replaced");
    assert.equal(await fs.readFile(file), "replaced");
  });

  it("rejects reading missing files", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const fs = new FsNode();
    await assert.rejects(fs.readFile(join(dir, "missing.txt")));
  });

  it("removes existing and missing files without failing", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const fs = new FsNode();
    const file = join(dir, "temporary.txt");
    await fs.writeFile(file, "bye\n");
    await fs.remove(file);
    assert.equal(await fs.entryKind(file), "missing");
    await fs.remove(file);
  });

  it("reports entry kinds without following symlinks", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const fs = new FsNode();
    const file = join(dir, "file.txt");
    const link = join(dir, "link.txt");
    await fs.writeFile(file, "content\n");
    await symlink(file, link);
    assert.equal(await fs.entryKind(file), "file");
    assert.equal(await fs.entryKind(dir), "directory");
    assert.equal(await fs.entryKind(link), "symlink");
    assert.equal(await fs.entryKind(join(dir, "missing.txt")), "missing");
    assert.equal(await fs.entryKind(join(file, "child.txt")), "missing");
  });

  it("removes the temporary file when replacement fails", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const fs = new FsNode();
    const target = join(dir, "target");
    await fs.mkdir(target);
    await fs.writeFile(join(target, "child.txt"), "keep\n");

    await assert.rejects(fs.writeFile(target, "replacement\n"));
    assert.deepEqual(await readdir(dir), ["target"]);
    assert.equal(await fs.readFile(join(target, "child.txt")), "keep\n");
  });

  it(
    "atomically replaces a symlink target without writing through it",
    { skip: process.platform === "win32" },
    async () => {
      const dir = await makeTempDir();
      dirs.push(dir);
      const fs = new FsNode();
      const outside = join(dir, "outside.txt");
      const link = join(dir, "link.txt");
      await fs.writeFile(outside, "safe\n");
      await symlink(outside, link);

      await fs.writeFile(link, "replacement\n");
      assert.equal(await readFileNode(outside, "utf8"), "safe\n");
      assert.equal(await fs.entryKind(link), "file");
      assert.equal(await fs.readFile(link), "replacement\n");
    },
  );
});
