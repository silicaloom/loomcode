import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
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
    assert.equal(await fs.exists(file), false);
    assert.equal(await fs.exists(nested), false);

    await fs.mkdir(nested);
    assert.equal(await fs.exists(nested), true);

    await fs.writeFile(file, "hello\n");
    assert.equal(await fs.exists(file), true);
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
    assert.equal(await fs.exists(file), false);
    await fs.remove(file);
  });
});
