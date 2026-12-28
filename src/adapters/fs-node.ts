import {
  mkdir as fsMkdir,
  readFile as fsReadFile,
  rm as fsRm,
  stat,
  writeFile as fsWriteFile,
} from "node:fs/promises";
import type { FsPort } from "../ports/fs.ts";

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

  async readFile(path: string): Promise<string> {
    return fsReadFile(path, "utf8");
  }

  async writeFile(path: string, content: string): Promise<void> {
    await fsWriteFile(path, content, "utf8");
  }

  async mkdir(path: string): Promise<void> {
    await fsMkdir(path, { recursive: true });
  }

  async remove(path: string): Promise<void> {
    await fsRm(path, { force: true });
  }
}
