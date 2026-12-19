import { createHash } from "node:crypto";

export function isEvidencePath(path: string): boolean {
  return path.startsWith(".loom/evidence/");
}

export function releaseNotesPath(version: string): string {
  return `.loom/releases/${version}/release-notes.md`;
}

export function isReleaseNotesPath(path: string, version: string): boolean {
  return path === releaseNotesPath(version);
}

export function contentSha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}
