const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const APPROVAL_FILE = "loomcode.approvals.json";
const STATE_DIR = ".loomcode";
const CLAUDE_SETTINGS_FILE = ".claude/settings.json";
const CLAUDE_SETTINGS_LOCAL_FILE = ".claude/settings.local.json";
const PATH_KEYS = ["file_path", "notebook_path"] as const;

export interface GuardContext {
  cwd: string;
  repoRoot: string;
}

export interface GuardDecision {
  decision: "deny";
  reason: string;
}

interface NormalizedPath {
  root: string;
  segments: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toPosixPath(path: string): string {
  let normalized = path.replace(/\\/g, "/");
  if (/^\/\/\?\/UNC\//i.test(normalized)) {
    normalized = `//${normalized.slice(8)}`;
  } else if (normalized.startsWith("//?/")) {
    normalized = normalized.slice(4);
  }
  return normalized;
}

function isWindowsRoot(root: string): boolean {
  return /^[A-Za-z]:\/$/.test(root) || root.startsWith("//");
}

function normalizeWindowsSegment(segment: string): string {
  const streamIndex = segment.indexOf(":");
  const base = streamIndex === -1 ? segment : segment.slice(0, streamIndex);
  if (base === "." || base === "..") {
    return base;
  }
  return base.replace(/[. ]+$/g, "");
}

function normalizeSegments(segments: string[], absolute: boolean, windows = false): string[] {
  const result: string[] = [];
  for (const rawSegment of segments) {
    const segment = windows ? normalizeWindowsSegment(rawSegment) : rawSegment;
    if (segment.length === 0 || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (result.length === 0 || result[result.length - 1] === "..") {
        if (!absolute) {
          result.push("..");
        }
      } else {
        result.pop();
      }
      continue;
    }
    result.push(segment);
  }
  return result;
}

function parsePath(path: string): NormalizedPath {
  const normalized = toPosixPath(path);
  const drive = /^([A-Za-z]):(?:\/|$)/.exec(normalized);
  if (drive !== null) {
    return {
      root: `${(drive[1] as string).toUpperCase()}:/`,
      segments: normalizeSegments(normalized.slice(3).split("/"), true, true),
    };
  }
  const unc = /^\/\/([^/]+)\/([^/]+)(?:\/|$)/.exec(normalized);
  if (unc !== null) {
    return {
      root: `//${unc[1]}/${unc[2]}/`,
      segments: normalizeSegments(normalized.slice(unc[0].length).split("/"), true, true),
    };
  }
  if (normalized.startsWith("/")) {
    return {
      root: "/",
      segments: normalizeSegments(normalized.slice(1).split("/"), true),
    };
  }
  return {
    root: "",
    segments: normalizeSegments(normalized.split("/"), false),
  };
}

function resolvePath(rawPath: string, cwd: string): NormalizedPath {
  const normalized = toPosixPath(rawPath);
  const windowsRootRelative = /^\\(?!\\)/.test(rawPath);
  if (windowsRootRelative) {
    const base = parsePath(cwd);
    if (/^[A-Za-z]:\/$/.test(base.root)) {
      return {
        root: base.root,
        segments: normalizeSegments(toPosixPath(rawPath).slice(1).split("/"), true, true),
      };
    }
  }
  const driveRelative = /^([A-Za-z]):(?!\/)/.exec(normalized);
  if (driveRelative !== null) {
    const root = `${(driveRelative[1] as string).toUpperCase()}:/`;
    const rest = normalized.slice(2).split("/");
    const base = parsePath(cwd);
    const prefix = base.root.toLowerCase() === root.toLowerCase() ? base.segments : [];
    return {
      root,
      segments: normalizeSegments([...prefix, ...rest], true, true),
    };
  }

  const raw = parsePath(normalized);
  if (raw.root !== "") {
    return raw;
  }
  const base = parsePath(cwd);
  if (base.root === "") {
    return {
      root: "",
      segments: normalizeSegments([...base.segments, ...raw.segments], false),
    };
  }
  return {
    root: base.root,
    segments: normalizeSegments(
      [...base.segments, ...raw.segments],
      true,
      isWindowsRoot(base.root),
    ),
  };
}

function relativeWithin(base: NormalizedPath, target: NormalizedPath): string | null {
  if (
    base.root === "" ||
    target.root === "" ||
    base.root.toLowerCase() !== target.root.toLowerCase()
  ) {
    return null;
  }
  if (target.segments.length < base.segments.length) {
    return null;
  }
  for (let index = 0; index < base.segments.length; index += 1) {
    const baseSegment = base.segments[index] as string;
    const targetSegment = target.segments[index] as string;
    if (baseSegment.toLowerCase() !== targetSegment.toLowerCase()) {
      return null;
    }
  }
  return target.segments.slice(base.segments.length).join("/");
}

export function extractWritePaths(toolName: string, toolInput: unknown): string[] {
  if (!WRITE_TOOLS.has(toolName) || !isRecord(toolInput)) {
    return [];
  }
  const paths: string[] = [];
  for (const key of PATH_KEYS) {
    const value = toolInput[key];
    if (typeof value === "string" && value.trim().length > 0 && !paths.includes(value)) {
      paths.push(value);
    }
  }
  return paths;
}

export function isProtectedRelativePath(relativePath: string): boolean {
  const normalized = toPosixPath(relativePath).toLowerCase();
  return (
    normalized === APPROVAL_FILE ||
    normalized === CLAUDE_SETTINGS_FILE ||
    normalized === CLAUDE_SETTINGS_LOCAL_FILE ||
    normalized === STATE_DIR ||
    normalized.startsWith(`${STATE_DIR}/`)
  );
}

export function resolveGuardRelativePath(targetPath: string, context: GuardContext): string | null {
  const target = resolvePath(targetPath, context.cwd);
  const base = parsePath(context.repoRoot);
  return relativeWithin(base, target);
}

export function isProtectedGuardTarget(targetPath: string, context: GuardContext): boolean {
  const relativePath = resolveGuardRelativePath(targetPath, context);
  return relativePath !== null && isProtectedRelativePath(relativePath);
}

export function guardDenyDecision(): GuardDecision {
  return {
    decision: "deny",
    reason: `LoomCode protects ${APPROVAL_FILE}, ${STATE_DIR}/, ${CLAUDE_SETTINGS_FILE}, and ${CLAUDE_SETTINGS_LOCAL_FILE} from AI file-tool writes.`,
  };
}

export function evaluatePreToolUse(
  toolName: string,
  toolInput: unknown,
  context: GuardContext | string,
): GuardDecision | null {
  const guardContext: GuardContext =
    typeof context === "string" ? { cwd: context, repoRoot: context } : context;
  for (const rawPath of extractWritePaths(toolName, toolInput)) {
    if (isProtectedGuardTarget(rawPath, guardContext)) {
      return guardDenyDecision();
    }
  }
  return null;
}
