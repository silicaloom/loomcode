const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const APPROVAL_FILE = "loomcode.approvals.json";
const STATE_DIR = ".loomcode";

export interface GuardDecision {
  decision: "deny";
  reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toPosixPath(path: string): string {
  return path.replace(/\\/g, "/");
}

function extractWritePath(toolName: string, toolInput: unknown): string | null {
  if (!WRITE_TOOLS.has(toolName) || !isRecord(toolInput)) {
    return null;
  }
  for (const key of ["file_path", "notebook_path"]) {
    const value = toolInput[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  return null;
}

interface NormalizedPath {
  root: string;
  segments: string[];
}

function splitAbsolute(path: string): NormalizedPath | null {
  const drive = /^[A-Za-z]:\//.exec(path);
  if (drive !== null) {
    return { root: drive[0].toUpperCase(), segments: path.slice(3).split("/") };
  }
  if (path.startsWith("/")) {
    return { root: "/", segments: path.slice(1).split("/") };
  }
  return null;
}

function normalizeSegments(segments: string[], base: string[] = []): string[] {
  const result = [...base];
  for (const segment of segments) {
    if (segment.length === 0 || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (result.length === 0 || result[result.length - 1] === "..") {
        result.push("..");
      } else {
        result.pop();
      }
      continue;
    }
    result.push(segment);
  }
  return result;
}

function resolveNormalized(baseDir: string, rawPath: string): NormalizedPath {
  const baseText = toPosixPath(baseDir);
  const rawText = toPosixPath(rawPath);
  const rawAbsolute = splitAbsolute(rawText);
  if (rawAbsolute !== null) {
    return {
      root: rawAbsolute.root,
      segments: normalizeSegments(rawAbsolute.segments),
    };
  }
  const baseAbsolute = splitAbsolute(baseText);
  if (baseAbsolute !== null) {
    const baseSegments = normalizeSegments(baseAbsolute.segments);
    const combined = normalizeSegments([...baseSegments, ...rawText.split("/")]);
    return { root: baseAbsolute.root, segments: combined };
  }
  return { root: "", segments: normalizeSegments(rawText.split("/")) };
}

function relativeInsideBase(baseDir: string, rawPath: string): string | null {
  const base = resolveNormalized("/", baseDir);
  const target = resolveNormalized(baseDir, rawPath);
  if (base.root.toUpperCase() !== target.root.toUpperCase()) {
    return null;
  }
  if (target.segments.length < base.segments.length) {
    return null;
  }
  for (let index = 0; index < base.segments.length; index += 1) {
    const baseSegment = base.segments[index];
    const targetSegment = target.segments[index];
    if (baseSegment !== targetSegment) {
      return null;
    }
  }
  return target.segments.slice(base.segments.length).join("/");
}

export function isProtectedRelativePath(relativePath: string): boolean {
  const normalized = toPosixPath(relativePath);
  return (
    normalized === APPROVAL_FILE ||
    normalized === STATE_DIR ||
    normalized.startsWith(`${STATE_DIR}/`)
  );
}

export function evaluatePreToolUse(
  toolName: string,
  toolInput: unknown,
  baseDir: string,
): GuardDecision | null {
  const rawPath = extractWritePath(toolName, toolInput);
  if (rawPath === null) {
    return null;
  }
  const relativePath = relativeInsideBase(baseDir, rawPath);
  if (relativePath === null || !isProtectedRelativePath(relativePath)) {
    return null;
  }
  return {
    decision: "deny",
    reason: `LoomCode protects ${APPROVAL_FILE} and ${STATE_DIR}/ from AI file-tool writes.`,
  };
}
