import type { LoomCodeConfig } from "../core/config.ts";
import {
  parseRedTestEvidence,
  parseVerificationEvidence,
  validateRedTestEvidence,
  validateVerificationEvidence,
  type VerificationEvidence,
} from "../core/evidence.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";

export const CONFIG_FILE = "loomcode.config.json";
export const STATE_DIR = ".loomcode";
export const EVIDENCE_DIR = ".loomcode/evidence";

export interface EvidenceGateDeps {
  fs: FsPort;
  git: GitPort;
}

export interface EvidenceGate {
  root: string;
  storyId: number;
  headSha: string;
  configHash: string;
  config: LoomCodeConfig;
  dirs: readonly string[];
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function evidenceRelativePath(storyId: number): string {
  return `${EVIDENCE_DIR}/${storyId}/verification.json`;
}

export function redEvidenceRelativePath(storyId: number): string {
  return `${EVIDENCE_DIR}/${storyId}/red.json`;
}

export function evidenceDirs(root: string, storyId: number): string[] {
  return [`${root}/${STATE_DIR}`, `${root}/${EVIDENCE_DIR}`, `${root}/${EVIDENCE_DIR}/${storyId}`];
}

export async function validateRedEvidence(
  deps: EvidenceGateDeps,
  gate: EvidenceGate,
): Promise<string | null> {
  const { fs, git } = deps;
  const redPath = redEvidenceRelativePath(gate.storyId);
  try {
    for (const dir of gate.dirs) {
      const kind = await fs.entryKind(dir);
      if (kind !== "missing" && kind !== "directory") {
        return `Invalid evidence path ${dir}: expected a directory but found ${kind}.`;
      }
    }
    const fileKind = await fs.entryKind(`${gate.root}/${redPath}`);
    if (fileKind === "missing") {
      return `Behavior story ${gate.storyId} requires red-test evidence at ${redPath}; record it with loomcode verify --red before verification.`;
    }
    if (fileKind !== "file") {
      return `Invalid red-test evidence ${redPath}: expected a regular file but found ${fileKind}.`;
    }
    const parsed = parseRedTestEvidence(await fs.readFile(`${gate.root}/${redPath}`));
    if (!parsed.ok) {
      return `Red-test evidence ${redPath} is corrupted: ${parsed.error}.`;
    }
    let isAncestor: boolean;
    if (parsed.evidence.commit === gate.headSha) {
      isAncestor = true;
    } else {
      try {
        isAncestor = await git.isAncestor(gate.root, parsed.evidence.commit, gate.headSha);
      } catch (error) {
        return `Cannot check whether red-test commit ${parsed.evidence.commit} is an ancestor of ${gate.headSha}: ${errorDetail(error)}`;
      }
    }
    const validated = validateRedTestEvidence(parsed.evidence, {
      storyId: gate.storyId,
      configHash: gate.configHash,
      checks: gate.config.checks,
      redCommitIsAncestor: isAncestor,
    });
    if (!validated.ok) {
      return `Red-test evidence ${redPath} is invalid: ${validated.message}`;
    }
  } catch (error) {
    return `Cannot inspect red-test evidence ${redPath}: ${errorDetail(error)}`;
  }
  return null;
}

export async function loadVerificationEvidence(
  deps: EvidenceGateDeps,
  gate: EvidenceGate,
): Promise<{ ok: true; evidence: VerificationEvidence } | { ok: false; message: string }> {
  const { fs } = deps;
  const relativePath = evidenceRelativePath(gate.storyId);
  try {
    for (const dir of gate.dirs) {
      const kind = await fs.entryKind(dir);
      if (kind !== "missing" && kind !== "directory") {
        return {
          ok: false,
          message: `Invalid evidence path ${dir}: expected a directory but found ${kind}.`,
        };
      }
    }
    const fileKind = await fs.entryKind(`${gate.root}/${relativePath}`);
    if (fileKind === "missing") {
      return {
        ok: false,
        message: `Story ${gate.storyId} requires verification evidence at ${relativePath}; record it with loomcode verify before opening a pull request.`,
      };
    }
    if (fileKind !== "file") {
      return {
        ok: false,
        message: `Invalid verification evidence ${relativePath}: expected a regular file but found ${fileKind}.`,
      };
    }
    const parsed = parseVerificationEvidence(await fs.readFile(`${gate.root}/${relativePath}`));
    if (!parsed.ok) {
      return {
        ok: false,
        message: `Verification evidence ${relativePath} is corrupted: ${parsed.error}.`,
      };
    }
    const validated = validateVerificationEvidence(parsed.evidence, {
      storyId: gate.storyId,
      commit: gate.headSha,
      configHash: gate.configHash,
      checks: gate.config.checks,
    });
    if (!validated.ok) {
      return {
        ok: false,
        message: `Verification evidence ${relativePath} is invalid: ${validated.message}`,
      };
    }
    return { ok: true, evidence: parsed.evidence };
  } catch (error) {
    return {
      ok: false,
      message: `Cannot inspect verification evidence ${relativePath}: ${errorDetail(error)}`,
    };
  }
}
