import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { ProcessPort, ProcessResult } from "../ports/process.ts";

const EMPTY_DIGEST = createHash("sha256").update("").digest("hex");

export class ProcessNode implements ProcessPort {
  run(cwd: string, command: string): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const stdoutHash = createHash("sha256");
      const stderrHash = createHash("sha256");
      let settled = false;
      const finish = (result: ProcessResult): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      let child;
      try {
        child = spawn(command, {
          cwd,
          shell: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (error) {
        reject(error);
        return;
      }

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutHash.update(chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrHash.update(chunk);
      });
      child.on("error", () => {
        finish({ exitCode: null, stdoutDigest: EMPTY_DIGEST, stderrDigest: EMPTY_DIGEST });
      });
      child.on("close", (code) => {
        finish({
          exitCode: code,
          stdoutDigest: stdoutHash.digest("hex"),
          stderrDigest: stderrHash.digest("hex"),
        });
      });
    });
  }
}
