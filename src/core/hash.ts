import { createHash } from "node:crypto";

export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function normalizeLineEndings(content: string): string {
  return content.replace(/\r\n/g, "\n");
}

export function sha256NormalizedHex(content: string): string {
  return sha256Hex(normalizeLineEndings(content));
}
