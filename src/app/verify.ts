import { hashConfig, parseConfig, type LoomCodeConfig } from "../core/config.ts";
import {
  isVerificationPassed,
  parseVerificationEvidence,
  serializeVerificationEvidence,
  validateVerificationEvidence,
  type VerificationCheckResult,
  type VerificationEvidence,
} from "../core/evidence.ts";
import type { ClockPort } from "../ports/clock.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";
import type { ProcessPort } from "../ports/process.ts";
import { readRequiredFile, readState } from "./state-file.ts";

export interface VerifyDeps {
  fs: FsPort;
  git: GitPort;
  runner: ProcessPort;
  clock: ClockPort;
}

export interface VerifySuccess {
  ok: true;
  root: string;
  storyId: number;
  evidencePath: string;
  evidence: VerificationEvidence;
  checks: VerificationCheckResult[];
}

export interface VerifyFailure {
  ok: false;
  checks?: VerificationCheckResult[];
  message: string;
}

export type VerifyResult = VerifySuccess | VerifyFailure;

const CONFIG_FILE = "loomcode.config.json";
const STATE_DIR = ".loomcode";
const EVIDENCE_DIR = ".loomcode/evidence";

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string): VerifyFailure {
  return { ok: false, message };
}

function evidenceRelativePath(storyId: number): string {
  return `${EVIDENCE_DIR}/${storyId}/verification.json`;
}

async function readStoryBranch(
  git: GitPort,
  root: string,
  storyBranch: string,
): Promise<{ ok: true } | VerifyFailure> {
  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return fail("Cannot verify on a detached HEAD; check out the active story branch first.");
  }
  if (branch !== storyBranch) {
    return fail(`Current branch '${branch}' is not the active story branch '${storyBranch}'.`);
  }
  return { ok: true };
}

async function checkCleanTree(
  git: GitPort,
  root: string,
  stage: string,
): Promise<{ ok: true } | VerifyFailure> {
  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return fail(`Cannot check working tree status: ${errorDetail(error)}`);
  }
  if (!clean) {
    return fail(
      stage === "before running verification"
        ? "Working tree has uncommitted changes; commit or stash them before running verification."
        : `Working tree is no longer clean ${stage}.`,
    );
  }
  return { ok: true };
}

async function readHead(
  git: GitPort,
  root: string,
  stage = "",
): Promise<{ ok: true; sha: string } | VerifyFailure> {
  const context = stage.length > 0 ? ` ${stage}` : "";
  let sha: string | null;
  try {
    sha = await git.resolveRef(root, "HEAD");
  } catch (error) {
    return fail(`Cannot resolve HEAD${context}: ${errorDetail(error)}`);
  }
  if (sha === null) {
    return fail(
      stage.length > 0
        ? `Cannot resolve HEAD${context}.`
        : "Cannot resolve HEAD commit to bind verification evidence.",
    );
  }
  return { ok: true, sha };
}

async function loadConfig(
  fs: FsPort,
  root: string,
  action: "read" | "re-read",
): Promise<{ ok: true; config: LoomCodeConfig; raw: string } | VerifyFailure> {
  const context = action === "read" ? "Cannot verify" : "Cannot re-read";
  let raw: string;
  try {
    const loadedConfig = await readRequiredFile(fs, root, CONFIG_FILE, context);
    if (!loadedConfig.ok) return fail(loadedConfig.message);
    raw = loadedConfig.content;
  } catch (error) {
    return fail(`${context} ${CONFIG_FILE}: ${errorDetail(error)}`);
  }
  const parsedConfig = parseConfig(raw);
  if (!parsedConfig.ok) {
    return fail(`Cannot verify: invalid ${CONFIG_FILE}: ${parsedConfig.error}`);
  }
  return { ok: true, config: parsedConfig.config, raw };
}

export async function verifyStory(deps: VerifyDeps, cwd: string): Promise<VerifyResult> {
  const { fs, git, runner, clock } = deps;

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      "Not a Git repository (or any parent directory). Run loomcode verify inside the target repository.",
    );
  }

  let stateResult: Awaited<ReturnType<typeof readState>>;
  try {
    stateResult = await readState(fs, root);
  } catch (error) {
    return fail(`Cannot read .loomcode/state.json: ${errorDetail(error)}`);
  }
  if (!stateResult.ok) {
    return fail(stateResult.message);
  }
  const state = stateResult.state;
  if (state.activeStory === null) {
    return fail(
      "No active story is recorded in .loomcode/state.json; start a story with /loomcode:story first.",
    );
  }
  if (state.releaseRun?.status === "in-progress") {
    return fail(
      "An incomplete release run is recorded in .loomcode/state.json; finish or recover the release before verifying a story.",
    );
  }
  const storyId = state.activeStory.id;
  const storyBranch = state.activeStory.branch;

  const branch = await readStoryBranch(git, root, storyBranch);
  if (!branch.ok) return branch;

  const clean = await checkCleanTree(git, root, "before running verification");
  if (!clean.ok) return clean;

  const head = await readHead(git, root);
  if (!head.ok) return head;

  const loaded = await loadConfig(fs, root, "read");
  if (!loaded.ok) return loaded;
  const { config, raw: configText } = loaded;
  if (config.checks.length === 0) {
    return fail(
      `Cannot verify: no checks are configured in ${CONFIG_FILE}. Record confirmed checks before verifying.`,
    );
  }
  const configHash = hashConfig(configText);

  const evidencePath = evidenceRelativePath(storyId);
  const evidenceDir = `${root}/${EVIDENCE_DIR}/${storyId}`;
  const dirs = [`${root}/${STATE_DIR}`, `${root}/${EVIDENCE_DIR}`, evidenceDir];
  try {
    for (const dir of dirs) {
      const kind = await fs.entryKind(dir);
      if (kind !== "missing" && kind !== "directory") {
        return fail(`Invalid evidence path ${dir}: expected a directory but found ${kind}.`);
      }
    }
    const fileKind = await fs.entryKind(`${root}/${evidencePath}`);
    if (fileKind !== "missing" && fileKind !== "file") {
      return fail(
        `Invalid existing evidence ${evidencePath}: expected a regular file but found ${fileKind}.`,
      );
    }
    if (fileKind === "file") {
      const existing = parseVerificationEvidence(await fs.readFile(`${root}/${evidencePath}`));
      if (!existing.ok) {
        return fail(
          `Existing verification evidence ${evidencePath} is corrupted: ${existing.error}. Remove it manually before re-verifying.`,
        );
      }
    }
  } catch (error) {
    return fail(`Cannot inspect evidence path ${evidencePath}: ${errorDetail(error)}`);
  }

  const checks: VerificationCheckResult[] = [];
  for (const check of config.checks) {
    let result;
    try {
      result = await runner.run(root, check.command);
    } catch (error) {
      return fail(`Check '${check.name}' could not be executed: ${errorDetail(error)}`);
    }
    checks.push({
      name: check.name,
      kind: check.kind,
      command: check.command,
      exitCode: result.exitCode,
      stdoutDigest: result.stdoutDigest,
      stderrDigest: result.stderrDigest,
    });
  }

  const headAfter = await readHead(git, root, "after running checks");
  if (!headAfter.ok) return headAfter;
  if (headAfter.sha !== head.sha) {
    return fail(
      `HEAD changed while checks were running (${head.sha} -> ${headAfter.sha}); verification failed closed.`,
    );
  }
  const branchAfter = await readStoryBranch(git, root, storyBranch);
  if (!branchAfter.ok) return branchAfter;
  const cleanAfter = await checkCleanTree(
    git,
    root,
    "after running checks; verification failed closed",
  );
  if (!cleanAfter.ok) return cleanAfter;
  const loadedAfter = await loadConfig(fs, root, "re-read");
  if (!loadedAfter.ok) return loadedAfter;
  if (hashConfig(loadedAfter.raw) !== configHash) {
    return fail(`${CONFIG_FILE} changed while checks were running; verification failed closed.`);
  }
  try {
    const stateAfter = await readState(fs, root);
    if (
      !stateAfter.ok ||
      stateAfter.state.activeStory === null ||
      stateAfter.state.activeStory.id !== storyId ||
      stateAfter.state.activeStory.branch !== storyBranch ||
      stateAfter.state.releaseRun?.status === "in-progress"
    ) {
      return fail(
        "The active story state changed while checks were running; verification failed closed.",
      );
    }
  } catch (error) {
    return fail(`Cannot re-read .loomcode/state.json: ${errorDetail(error)}`);
  }

  const evidence: VerificationEvidence = {
    schemaVersion: 1,
    storyId,
    commit: head.sha,
    configHash,
    recordedAt: clock.now(),
    checks,
  };
  const evidenceText = serializeVerificationEvidence(evidence);
  try {
    for (const dir of dirs) {
      if ((await fs.entryKind(dir)) === "missing") {
        await fs.mkdir(dir);
      }
    }
    await fs.writeFile(`${root}/${evidencePath}`, evidenceText);
  } catch (error) {
    return fail(`Failed to write verification evidence ${evidencePath}: ${errorDetail(error)}`);
  }

  try {
    const readBack = parseVerificationEvidence(await fs.readFile(`${root}/${evidencePath}`));
    if (!readBack.ok) {
      return fail(
        `Verification evidence ${evidencePath} failed validation after writing: ${readBack.error}`,
      );
    }
    const validated = validateVerificationEvidence(readBack.evidence, {
      storyId,
      commit: head.sha,
      configHash,
      checks: config.checks,
    });
    if (!validated.ok && validated.reason !== "failed-checks") {
      return fail(
        `Verification evidence ${evidencePath} failed validation after writing: ${validated.message}`,
      );
    }
  } catch (error) {
    return fail(`Cannot read back verification evidence ${evidencePath}: ${errorDetail(error)}`);
  }

  const failed = checks.filter((check) => check.exitCode !== 0);
  if (!isVerificationPassed(evidence)) {
    const summary = failed
      .map((check) =>
        check.exitCode === null
          ? `${check.name} (terminated by signal)`
          : `${check.name} (exit ${check.exitCode})`,
      )
      .join(", ");
    return {
      ok: false,
      checks,
      message: `Verification failed: ${summary}. Failing evidence was recorded at ${evidencePath}.`,
    };
  }

  return {
    ok: true,
    root,
    storyId,
    evidencePath,
    evidence,
    checks,
  };
}
