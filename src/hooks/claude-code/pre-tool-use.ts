import { realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { GitCli } from "../../adapters/git-cli.ts";
import {
  evaluatePreToolUse,
  extractWritePaths,
  guardDenyDecision,
  isProtectedGuardTarget,
  resolveGuardRelativePath,
  type GuardDecision,
} from "../../core/approval-guard.ts";

interface HookPayload {
  cwd?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function canonicalExisting(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

async function canonicalizeTarget(target: string): Promise<string> {
  const absolute = resolve(target);
  const existing = await canonicalExisting(absolute);
  if (existing !== null) {
    return existing;
  }
  let parent = dirname(absolute);
  const tail = [basename(absolute)];
  for (;;) {
    try {
      const realParent = await realpath(parent);
      return resolve(realParent, ...tail);
    } catch (error) {
      if (!isMissingPathError(error)) {
        return absolute;
      }
      const up = dirname(parent);
      if (up === parent) {
        return absolute;
      }
      tail.unshift(basename(parent));
      parent = up;
    }
  }
}

async function nearestExistingDirectory(path: string): Promise<string | null> {
  let current = path;
  for (;;) {
    const existing = await canonicalExisting(current);
    if (existing !== null) {
      return existing;
    }
    const up = dirname(current);
    if (up === current) {
      return null;
    }
    current = up;
  }
}

function emitDecision(decision: GuardDecision): void {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision.decision,
        permissionDecisionReason: decision.reason,
      },
    })}\n`,
  );
}

async function main(): Promise<number> {
  const raw = await readStdin();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!isRecord(parsed)) {
    return 0;
  }

  const payload = parsed as HookPayload;
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const toolInput: unknown = payload.tool_input;
  const rawPaths = extractWritePaths(toolName, toolInput);
  if (rawPaths.length === 0) {
    return 0;
  }
  const cwd =
    typeof payload.cwd === "string" && payload.cwd.length > 0 ? payload.cwd : process.cwd();

  const git = new GitCli();
  let repoRoot: string | null;
  try {
    repoRoot = await git.getRepositoryRoot(cwd);
  } catch {
    emitDecision(guardDenyDecision());
    return 0;
  }
  const guardRoot = repoRoot ?? cwd;

  const lexicalDecision = evaluatePreToolUse(toolName, toolInput, {
    cwd,
    repoRoot: guardRoot,
  });
  if (lexicalDecision !== null) {
    emitDecision(lexicalDecision);
    return 0;
  }

  const canonicalRoot = (await canonicalExisting(guardRoot)) ?? resolve(guardRoot);
  const canonicalCwd = (await canonicalExisting(cwd)) ?? resolve(cwd);
  for (const rawPath of rawPaths) {
    const canonicalTarget = await canonicalizeTarget(resolve(cwd, rawPath));
    if (
      isProtectedGuardTarget(canonicalTarget, {
        cwd: canonicalCwd,
        repoRoot: canonicalRoot,
      })
    ) {
      emitDecision(guardDenyDecision());
      return 0;
    }
    const insideGuardRoot =
      resolveGuardRelativePath(canonicalTarget, {
        cwd: canonicalRoot,
        repoRoot: canonicalRoot,
      }) !== null;
    if (repoRoot === null || !insideGuardRoot) {
      const targetRoot = await nearestExistingDirectory(dirname(canonicalTarget));
      if (targetRoot !== null) {
        let nestedRoot: string | null;
        try {
          nestedRoot = await git.getRepositoryRoot(targetRoot);
        } catch {
          emitDecision(guardDenyDecision());
          return 0;
        }
        if (nestedRoot !== null) {
          const canonicalNestedRoot = (await canonicalExisting(nestedRoot)) ?? resolve(nestedRoot);
          if (
            isProtectedGuardTarget(canonicalTarget, {
              cwd: canonicalNestedRoot,
              repoRoot: canonicalNestedRoot,
            })
          ) {
            emitDecision(guardDenyDecision());
            return 0;
          }
        }
      }
    }
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch {
  try {
    emitDecision(guardDenyDecision());
  } catch {
    process.exitCode = 2;
  }
}
