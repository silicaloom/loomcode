import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
  timedOut?: boolean;
}

export interface ExecOptions {
  cwd: string;
  timeoutMs: number;
  input?: string;
}

export type CoreExec = (
  file: string,
  args: string[],
  options: ExecOptions,
) => Promise<ExecResult>;

export interface CoreOptions {
  cwd: string;
  exec?: CoreExec;
  timeoutMs?: number;
  input?: string;
}

export interface CoreResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  decision?: unknown;
  error?: string;
}

export const DEFAULT_TIMEOUT_MS = 10_000;

const DECISIONS = new Set(["allow", "block", "transform", "inject"]);
const DECISION_FIELDS: Record<string, Set<string>> = {
  allow: new Set(["decision", "report"]),
  block: new Set(["decision", "reason", "report"]),
  transform: new Set(["decision", "text", "report"]),
  inject: new Set(["decision", "text", "report"]),
};

/** Whether a parsed hook payload is one well-formed protocol decision. */
export function isDecision(value: unknown): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const body = value as Record<string, unknown>;
  if (typeof body.decision !== "string" || !DECISIONS.has(body.decision)) {
    return false;
  }
  const allowed = DECISION_FIELDS[body.decision];
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    return false;
  }
  if (body.decision === "block" && typeof body.reason !== "string") {
    return false;
  }
  if (
    (body.decision === "transform" || body.decision === "inject") &&
    typeof body.text !== "string"
  ) {
    return false;
  }
  if (
    (body.decision === "block" && body.reason === "") ||
    ((body.decision === "transform" || body.decision === "inject") && body.text === "")
  ) {
    return false;
  }
  return body.report === undefined || typeof body.report === "string";
}

/** The package root that contains `scripts/loom.py` and `loom/`. */
export function packageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

const defaultExec: CoreExec = (file, args, options) =>
  new Promise((settle) => {
    const child = execFile(
      file,
      args,
      { cwd: options.cwd, timeout: options.timeoutMs },
      (error, stdout, stderr) => {
        const failure = error as
          | (Error & { code?: unknown; killed?: boolean; signal?: string })
          | null;
        const timedOut = Boolean(
          failure && (failure.killed === true || failure.code === "ETIMEDOUT"),
        );
        let code = 0;
        if (failure) {
          code = timedOut ? 124 : typeof failure.code === "number" ? failure.code : 1;
        }
        settle({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          code,
          timedOut,
        });
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(options.input ?? "");
  });

function describeTimeout(timeoutMs: number): string {
  return timeoutMs % 1000 === 0 ? `${timeoutMs / 1000}s` : `${timeoutMs}ms`;
}

/**
 * Run one core subcommand against `cwd` and return a structured result.
 * Timeouts, non-zero exits, and malformed output never throw into a session.
 */
export async function runCore(args: string[], options: CoreOptions): Promise<CoreResult> {
  const exec = options.exec ?? defaultExec;
  const script = resolve(packageRoot(), "scripts", "loom.py");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let result: ExecResult;
  try {
    result = await exec(process.env.PYTHON ?? "python3", [script, ...args], {
      cwd: options.cwd,
      timeoutMs,
      input: options.input,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, code: 1, stdout: "", stderr: message, error: `core invocation failed: ${message}` };
  }

  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  let decision: unknown;
  if (stdout.length > 0) {
    try {
      decision = JSON.parse(stdout);
    } catch {
      decision = undefined;
    }
  }

  let ok = result.code === 0 && result.timedOut !== true;
  let error: string | undefined = ok
    ? undefined
    : result.timedOut === true
      ? `core timed out after ${describeTimeout(timeoutMs)}`
      : stderr || `core exited ${result.code}`;
  if (ok && args[0] === "hook" && !isDecision(decision)) {
    ok = false;
    error = "malformed core output: expected one JSON decision";
  }
  return { ok, code: result.code, stdout, stderr, decision, error };
}
