import { createEmptyState, parseState, serializeState, type LoomCodeState } from "../core/state.ts";
import type { FsPort } from "../ports/fs.ts";
import { errorDetail } from "./errors.ts";

export interface FileFailure {
  ok: false;
  message: string;
}

const STATE_DIR = ".loomcode";
const STATE_FILE = ".loomcode/state.json";

export async function readOptionalFile(
  fs: FsPort,
  root: string,
  relativePath: string,
  context: string,
): Promise<{ ok: true; content: string | null } | FileFailure> {
  const segments = relativePath.split("/");
  let prefix = root;
  for (const segment of segments.slice(0, -1)) {
    prefix = `${prefix}/${segment}`;
    const kind = await fs.entryKind(prefix);
    if (kind === "missing") {
      return { ok: true, content: null };
    }
    if (kind !== "directory") {
      return {
        ok: false,
        message: `${context}: ${relativePath} must be a regular file (found ${kind} in directory component).`,
      };
    }
  }
  const path = `${root}/${relativePath}`;
  const kind = await fs.entryKind(path);
  if (kind === "missing") {
    return { ok: true, content: null };
  }
  if (kind !== "file") {
    return {
      ok: false,
      message: `${context}: ${relativePath} must be a regular file (found ${kind}).`,
    };
  }
  return { ok: true, content: await fs.readFile(path) };
}

export async function readRequiredFile(
  fs: FsPort,
  root: string,
  relativePath: string,
  context: string,
): Promise<{ ok: true; content: string } | FileFailure> {
  const loaded = await readOptionalFile(fs, root, relativePath, context);
  if (!loaded.ok) {
    return loaded;
  }
  if (loaded.content === null) {
    return { ok: false, message: `${context}: missing required file ${relativePath}.` };
  }
  return { ok: true, content: loaded.content };
}

export async function readState(
  fs: FsPort,
  root: string,
): Promise<{ ok: true; state: LoomCodeState } | FileFailure> {
  const dirKind = await fs.entryKind(`${root}/${STATE_DIR}`);
  if (dirKind === "missing") {
    return { ok: true, state: createEmptyState() };
  }
  if (dirKind !== "directory") {
    return {
      ok: false,
      message: `Invalid ${STATE_DIR}: expected a directory but found ${dirKind}.`,
    };
  }
  const path = `${root}/${STATE_FILE}`;
  const fileKind = await fs.entryKind(path);
  if (fileKind === "missing") {
    return { ok: true, state: createEmptyState() };
  }
  if (fileKind !== "file") {
    return {
      ok: false,
      message: `Invalid ${STATE_FILE}: expected a regular file but found ${fileKind}.`,
    };
  }
  const parsed = parseState(await fs.readFile(path));
  if (!parsed.ok) {
    return { ok: false, message: `Invalid ${STATE_FILE}: ${parsed.error}` };
  }
  return { ok: true, state: parsed.state };
}

export async function writeState(
  fs: FsPort,
  root: string,
  state: LoomCodeState,
): Promise<{ ok: true } | FileFailure> {
  const dirPath = `${root}/${STATE_DIR}`;
  try {
    const dirKind = await fs.entryKind(dirPath);
    if (dirKind === "missing") {
      await fs.mkdir(dirPath);
    } else if (dirKind !== "directory") {
      return {
        ok: false,
        message: `Invalid ${STATE_DIR}: expected a directory but found ${dirKind}.`,
      };
    }
    await fs.writeFile(`${root}/${STATE_FILE}`, serializeState(state));
  } catch (error) {
    return { ok: false, message: `Failed to write ${STATE_FILE}: ${errorDetail(error)}` };
  }
  return { ok: true };
}
