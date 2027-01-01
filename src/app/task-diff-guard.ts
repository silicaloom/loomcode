import { evaluateTaskProtectedDiff, isLoomCodeConfigPath } from "../core/protected-paths.ts";
import type { GitPort } from "../ports/git.ts";
import { errorDetail } from "./errors.ts";
import { CONFIG_FILE } from "./evidence-gate.ts";

export type TaskDiffGuardResult = { ok: true } | { ok: false; message: string };

export async function enforceTaskProtectedDiff(
  git: GitPort,
  root: string,
  baseRef: string,
  headSha: string,
  changedPaths: readonly string[],
): Promise<TaskDiffGuardResult> {
  let baseConfigText: string | null = null;
  let headConfigText: string | null = null;
  if (changedPaths.some((path) => isLoomCodeConfigPath(path))) {
    try {
      baseConfigText = await git.readFileAtRef(root, baseRef, CONFIG_FILE);
      headConfigText = await git.readFileAtRef(root, headSha, CONFIG_FILE);
    } catch (error) {
      return {
        ok: false,
        message: `Cannot read ${CONFIG_FILE} for the protected-path guard: ${errorDetail(error)}`,
      };
    }
  }

  const evaluated = evaluateTaskProtectedDiff({ changedPaths, baseConfigText, headConfigText });
  if (evaluated.ok) {
    return { ok: true };
  }
  return { ok: false, message: evaluated.error };
}
