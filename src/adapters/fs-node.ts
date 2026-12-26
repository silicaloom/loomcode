import fs from "node:fs";
import type { FsPort } from "../ports/fs.ts";

export function createFsNodeAdapter(): FsPort {
  return {
    async exists(target: string): Promise<boolean> {
      try {
        await fs.promises.lstat(target);
        return true;
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          return false;
        }
        throw error;
      }
    },

    async readText(target: string): Promise<string> {
      return fs.promises.readFile(target, "utf8");
    },

    async writeText(target: string, content: string): Promise<void> {
      await fs.promises.writeFile(target, content, "utf8");
    },

    async ensureDir(target: string): Promise<void> {
      await fs.promises.mkdir(target, { recursive: true });
    },
  };
}
