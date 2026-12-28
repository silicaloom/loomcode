import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir as fsMkdir,
  readFile as fsReadFile,
  rename as fsRename,
  rm as fsRm,
  stat,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import type { FsEntryKind, FsPort } from "../ports/fs.ts";

export class FsNode implements FsPort {
  async exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return false;
      }
      throw error;
    }
  }

  async entryKind(path: string): Promise<FsEntryKind> {
    try {
      const entry = await lstat(path);
      if (entry.isSymbolicLink()) return "symlink";
      if (entry.isFile()) return "file";
      if (entry.isDirectory()) return "directory";
      return "other";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return "missing";
      throw error;
    }
  }

  async readFile(path: string): Promise<string> {
    return fsReadFile(path, "utf8");
  }

  async writeFile(path: string, content: string): Promise<void> {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await fsWriteFile(temporary, content, { encoding: "utf8", flag: "wx" });
      await fsRename(temporary, path);
    } catch (error) {
      await fsRm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async mkdir(path: string): Promise<void> {
    await fsMkdir(path, { recursive: true });
  }

  async remove(path: string): Promise<void> {
    await fsRm(path, { force: true });
  }
}
