import { hashConfig, parseConfig, type LoomCodeConfig } from "../core/config.ts";
import {
  isVerificationPassed,
  parseRedTestEvidence,
  parseVerificationEvidence,
  serializeRedTestEvidence,
  serializeVerificationEvidence,
  validateRedTestEvidence,
  validateVerificationEvidence,
  type RedTestEvidence,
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

export interface RedVerifySuccess {
  ok: true;
  root: string;
  storyId: number;
  evidencePath: string;
  evidence: RedTestEvidence;
  failedChecks: VerificationCheckResult[];
}

export interface VerifyFailure {
  ok: false;
  checks?: VerificationCheckResult[];
  message: string;
}

export type VerifyResult = VerifySuccess | VerifyFailure;
export type RedVerifyResult = RedVerifySuccess | VerifyFailure;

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

function redEvidenceRelativePath(storyId: number): string {
  return `${EVIDENCE_DIR}/${storyId}/red.json`;
}

type GateMode = "verify" | "red";

interface GateWording {
  action: string;
  command: string;
  activity: string;
  evidenceKind: string;
  recheckFailure: string;
  missingChecks: string;
  incompleteReleaseRun: string;
}

function gateWording(mode: GateMode): GateWording {
  if (mode === "verify") {
    return {
      action: "verify",
      command: "loomcode verify",
      activity: "verification",
      evidenceKind: "verification",
      recheckFailure: "verification failed closed",
      missingChecks:
        `Cannot verify: no checks are configured in ${CONFIG_FILE}. ` +
        "Record confirmed checks before verifying.",
      incompleteReleaseRun:
        "An incomplete release run is recorded in .loomcode/state.json; " +
        "finish or recover the release before verifying a story.",
    };
  }
  return {
    action: "record red-test evidence",
    command: "loomcode verify --red",
    activity: "red-test checks",
    evidenceKind: "red-test",
    recheckFailure: "red-test evidence recording failed closed",
    missingChecks:
      `Cannot record red-test evidence: no checks are configured in ${CONFIG_FILE}. ` +
      "Record at least one confirmed test check before recording red-test evidence.",
    incompleteReleaseRun:
      "An incomplete release run is recorded in .loomcode/state.json; " +
      "finish or recover the release before recording red-test evidence.",
  };
}

async function readStoryBranch(
  git: GitPort,
  root: string,
  storyBranch: string,
  wording: GateWording,
): Promise<{ ok: true } | VerifyFailure> {
  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return fail(
      `Cannot ${wording.action} on a detached HEAD; check out the active story branch first.`,
    );
  }
  if (branch !== storyBranch) {
    return fail(`Current branch '${branch}' is not the active story branch '${storyBranch}'.`);
  }
  return { ok: true };
}

async function checkCleanTree(
  git: GitPort,
  root: string,
  failureMessage: string,
): Promise<{ ok: true } | VerifyFailure> {
  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return fail(`Cannot check working tree status: ${errorDetail(error)}`);
  }
  if (!clean) {
    return fail(failureMessage);
  }
  return { ok: true };
}

async function readHead(
  git: GitPort,
  root: string,
  stage = "",
  missingMessage = "Cannot resolve HEAD commit to bind verification evidence.",
): Promise<{ ok: true; sha: string } | VerifyFailure> {
  const context = stage.length > 0 ? ` ${stage}` : "";
  let sha: string | null;
  try {
    sha = await git.resolveRef(root, "HEAD");
  } catch (error) {
    return fail(`Cannot resolve HEAD${context}: ${errorDetail(error)}`);
  }
  if (sha === null) {
    return fail(stage.length > 0 ? `Cannot resolve HEAD${context}.` : missingMessage);
  }
  return { ok: true, sha };
}

async function loadConfig(
  fs: FsPort,
  root: string,
  action: "read" | "re-read",
  wording: GateWording,
): Promise<{ ok: true; config: LoomCodeConfig; raw: string } | VerifyFailure> {
  const context = action === "read" ? `Cannot ${wording.action}` : "Cannot re-read";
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
    return fail(`${context}: invalid ${CONFIG_FILE}: ${parsedConfig.error}`);
  }
  return { ok: true, config: parsedConfig.config, raw };
}

interface VerifyGate {
  ok: true;
  wording: GateWording;
  root: string;
  storyId: number;
  storyType: "behavior" | "refactor" | "docs";
  storyBranch: string;
  headSha: string;
  config: LoomCodeConfig;
  configHash: string;
  dirs: string[];
}

async function loadGate(
  deps: VerifyDeps,
  cwd: string,
  mode: GateMode,
): Promise<VerifyGate | VerifyFailure> {
  const { fs, git } = deps;
  const wording = gateWording(mode);

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      `Not a Git repository (or any parent directory). Run ${wording.command} inside the target repository.`,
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
    return fail(wording.incompleteReleaseRun);
  }
  const storyId = state.activeStory.id;
  const storyType = state.activeStory.type;
  const storyBranch = state.activeStory.branch;

  const branch = await readStoryBranch(git, root, storyBranch, wording);
  if (!branch.ok) return branch;

  const clean = await checkCleanTree(
    git,
    root,
    `Working tree has uncommitted changes; commit or stash them before running ${wording.activity}.`,
  );
  if (!clean.ok) return clean;

  const head = await readHead(
    git,
    root,
    "",
    `Cannot resolve HEAD commit to bind ${wording.evidenceKind} evidence.`,
  );
  if (!head.ok) return head;

  const loaded = await loadConfig(fs, root, "read", wording);
  if (!loaded.ok) return loaded;
  const { config, raw: configText } = loaded;
  if (config.checks.length === 0) {
    return fail(wording.missingChecks);
  }
  const configHash = hashConfig(configText);

  const evidenceDir = `${root}/${EVIDENCE_DIR}/${storyId}`;
  const dirs = [`${root}/${STATE_DIR}`, `${root}/${EVIDENCE_DIR}`, evidenceDir];
  return {
    ok: true,
    wording,
    root,
    storyId,
    storyType,
    storyBranch,
    headSha: head.sha,
    config,
    configHash,
    dirs,
  };
}

async function inspectEvidencePaths(
  deps: VerifyDeps,
  gate: VerifyGate,
  relativePath: string,
  parse: (text: string) => { ok: true } | { ok: false; error: string },
): Promise<VerifyFailure | null> {
  const { fs } = deps;
  try {
    for (const dir of gate.dirs) {
      const kind = await fs.entryKind(dir);
      if (kind !== "missing" && kind !== "directory") {
        return fail(`Invalid evidence path ${dir}: expected a directory but found ${kind}.`);
      }
    }
    const fileKind = await fs.entryKind(`${gate.root}/${relativePath}`);
    if (fileKind !== "missing" && fileKind !== "file") {
      return fail(
        `Invalid existing evidence ${relativePath}: expected a regular file but found ${fileKind}.`,
      );
    }
    if (fileKind === "file") {
      const existing = parse(await fs.readFile(`${gate.root}/${relativePath}`));
      if (!existing.ok) {
        return fail(
          `Existing evidence ${relativePath} is corrupted: ${existing.error}. Remove it manually before re-verifying.`,
        );
      }
    }
  } catch (error) {
    return fail(`Cannot inspect evidence path ${relativePath}: ${errorDetail(error)}`);
  }
  return null;
}

async function recheckAfterChecks(
  deps: VerifyDeps,
  gate: VerifyGate,
): Promise<VerifyFailure | null> {
  const { fs, git } = deps;
  const wording = gate.wording;
  const headAfter = await readHead(git, gate.root, "after running checks");
  if (!headAfter.ok) return headAfter;
  if (headAfter.sha !== gate.headSha) {
    return fail(
      `HEAD changed while checks were running (${gate.headSha} -> ${headAfter.sha}); ${wording.recheckFailure}.`,
    );
  }
  const branchAfter = await readStoryBranch(git, gate.root, gate.storyBranch, wording);
  if (!branchAfter.ok) return branchAfter;
  const cleanAfter = await checkCleanTree(
    git,
    gate.root,
    `Working tree is no longer clean after running checks; ${wording.recheckFailure}.`,
  );
  if (!cleanAfter.ok) return cleanAfter;
  const loadedAfter = await loadConfig(fs, gate.root, "re-read", wording);
  if (!loadedAfter.ok) return loadedAfter;
  if (hashConfig(loadedAfter.raw) !== gate.configHash) {
    return fail(`${CONFIG_FILE} changed while checks were running; ${wording.recheckFailure}.`);
  }
  try {
    const stateAfter = await readState(fs, gate.root);
    if (
      !stateAfter.ok ||
      stateAfter.state.activeStory === null ||
      stateAfter.state.activeStory.id !== gate.storyId ||
      stateAfter.state.activeStory.branch !== gate.storyBranch ||
      stateAfter.state.activeStory.type !== gate.storyType ||
      stateAfter.state.releaseRun?.status === "in-progress"
    ) {
      return fail(
        `The active story state changed while checks were running; ${wording.recheckFailure}.`,
      );
    }
  } catch (error) {
    return fail(`Cannot re-read .loomcode/state.json: ${errorDetail(error)}`);
  }
  return null;
}

async function runChecks(
  deps: VerifyDeps,
  root: string,
  checks: readonly { name: string; kind: VerificationCheckResult["kind"]; command: string }[],
): Promise<{ ok: true; checks: VerificationCheckResult[] } | VerifyFailure> {
  const results: VerificationCheckResult[] = [];
  for (const check of checks) {
    let result;
    try {
      result = await deps.runner.run(root, check.command);
    } catch (error) {
      return fail(`Check '${check.name}' could not be executed: ${errorDetail(error)}`);
    }
    results.push({
      name: check.name,
      kind: check.kind,
      command: check.command,
      exitCode: result.exitCode,
      stdoutDigest: result.stdoutDigest,
      stderrDigest: result.stderrDigest,
    });
  }
  return { ok: true, checks: results };
}

async function writeEvidence(
  deps: VerifyDeps,
  root: string,
  dirs: readonly string[],
  relativePath: string,
  text: string,
): Promise<VerifyFailure | null> {
  try {
    for (const dir of dirs) {
      if ((await deps.fs.entryKind(dir)) === "missing") {
        await deps.fs.mkdir(dir);
      }
    }
    await deps.fs.writeFile(`${root}/${relativePath}`, text);
  } catch (error) {
    return fail(`Failed to write evidence ${relativePath}: ${errorDetail(error)}`);
  }
  return null;
}

async function validateRedEvidenceForVerification(
  deps: VerifyDeps,
  gate: VerifyGate,
): Promise<VerifyFailure | null> {
  const { fs, git } = deps;
  const redPath = redEvidenceRelativePath(gate.storyId);
  try {
    const fileKind = await fs.entryKind(`${gate.root}/${redPath}`);
    if (fileKind === "missing") {
      return fail(
        `Behavior story ${gate.storyId} requires red-test evidence at ${redPath}; record it with loomcode verify --red before verification.`,
      );
    }
    if (fileKind !== "file") {
      return fail(
        `Invalid red-test evidence ${redPath}: expected a regular file but found ${fileKind}.`,
      );
    }
    const parsed = parseRedTestEvidence(await fs.readFile(`${gate.root}/${redPath}`));
    if (!parsed.ok) {
      return fail(`Red-test evidence ${redPath} is corrupted: ${parsed.error}.`);
    }
    let isAncestor: boolean;
    if (parsed.evidence.commit === gate.headSha) {
      isAncestor = true;
    } else {
      try {
        isAncestor = await git.isAncestor(gate.root, parsed.evidence.commit, gate.headSha);
      } catch (error) {
        return fail(
          `Cannot check whether red-test commit ${parsed.evidence.commit} is an ancestor of ${gate.headSha}: ${errorDetail(error)}`,
        );
      }
    }
    const validated = validateRedTestEvidence(parsed.evidence, {
      storyId: gate.storyId,
      configHash: gate.configHash,
      checks: gate.config.checks,
      redCommitIsAncestor: isAncestor,
    });
    if (!validated.ok) {
      return fail(`Red-test evidence ${redPath} is invalid: ${validated.message}`);
    }
  } catch (error) {
    return fail(`Cannot inspect red-test evidence ${redPath}: ${errorDetail(error)}`);
  }
  return null;
}

export async function verifyStory(deps: VerifyDeps, cwd: string): Promise<VerifyResult> {
  const { fs, clock } = deps;

  const gate = await loadGate(deps, cwd, "verify");
  if (!("root" in gate)) return gate;

  const evidencePath = evidenceRelativePath(gate.storyId);
  const inspected = await inspectEvidencePaths(deps, gate, evidencePath, parseVerificationEvidence);
  if (inspected !== null) return inspected;

  if (gate.storyType === "behavior") {
    const redError = await validateRedEvidenceForVerification(deps, gate);
    if (redError !== null) return redError;
  }

  const ran = await runChecks(deps, gate.root, gate.config.checks);
  if (!("checks" in ran)) return ran;
  const checks = ran.checks;

  const afterError = await recheckAfterChecks(deps, gate);
  if (afterError !== null) return afterError;

  if (gate.storyType === "behavior") {
    const redAfter = await validateRedEvidenceForVerification(deps, gate);
    if (redAfter !== null) return redAfter;
  }

  const evidence: VerificationEvidence = {
    schemaVersion: 1,
    storyId: gate.storyId,
    commit: gate.headSha,
    configHash: gate.configHash,
    recordedAt: clock.now(),
    checks,
  };
  const writeError = await writeEvidence(
    deps,
    gate.root,
    gate.dirs,
    evidencePath,
    serializeVerificationEvidence(evidence),
  );
  if (writeError !== null) return writeError;

  try {
    const readBack = parseVerificationEvidence(await fs.readFile(`${gate.root}/${evidencePath}`));
    if (!readBack.ok) {
      return fail(
        `Verification evidence ${evidencePath} failed validation after writing: ${readBack.error}`,
      );
    }
    const validated = validateVerificationEvidence(readBack.evidence, {
      storyId: gate.storyId,
      commit: gate.headSha,
      configHash: gate.configHash,
      checks: gate.config.checks,
    });
    if (!validated.ok && validated.reason !== "failed-checks") {
      return fail(
        `Verification evidence ${evidencePath} failed validation after writing: ${validated.message}`,
      );
    }
  } catch (error) {
    return fail(`Cannot read back verification evidence ${evidencePath}: ${errorDetail(error)}`);
  }

  if (!isVerificationPassed(evidence)) {
    const failed = checks.filter((check) => check.exitCode !== 0);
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
    root: gate.root,
    storyId: gate.storyId,
    evidencePath,
    evidence,
    checks,
  };
}

export async function verifyRedStory(deps: VerifyDeps, cwd: string): Promise<RedVerifyResult> {
  const { fs, clock } = deps;

  const gate = await loadGate(deps, cwd, "red");
  if (!("root" in gate)) return gate;

  const testChecks = gate.config.checks.filter((check) => check.kind === "test");

  const redPath = redEvidenceRelativePath(gate.storyId);
  const inspected = await inspectEvidencePaths(deps, gate, redPath, parseRedTestEvidence);
  if (inspected !== null) return inspected;

  const ran = await runChecks(deps, gate.root, testChecks);
  if (!("checks" in ran)) return ran;
  const results = ran.checks;

  const afterError = await recheckAfterChecks(deps, gate);
  if (afterError !== null) return afterError;

  const failedChecks = results.filter((check) => check.exitCode !== 0);
  if (failedChecks.length === 0) {
    return fail(
      "Red-test run failed: every configured test check passed, so no red-test evidence was recorded. Add a failing test for the story acceptance criteria and re-run.",
    );
  }

  const evidence: RedTestEvidence = {
    schemaVersion: 1,
    storyId: gate.storyId,
    commit: gate.headSha,
    configHash: gate.configHash,
    recordedAt: clock.now(),
    failedChecks,
  };
  const writeError = await writeEvidence(
    deps,
    gate.root,
    gate.dirs,
    redPath,
    serializeRedTestEvidence(evidence),
  );
  if (writeError !== null) return writeError;

  try {
    const readBack = parseRedTestEvidence(await fs.readFile(`${gate.root}/${redPath}`));
    if (!readBack.ok) {
      return fail(
        `Red-test evidence ${redPath} failed validation after writing: ${readBack.error}`,
      );
    }
    const validated = validateRedTestEvidence(readBack.evidence, {
      storyId: gate.storyId,
      configHash: gate.configHash,
      checks: gate.config.checks,
      redCommitIsAncestor: true,
    });
    if (!validated.ok) {
      return fail(
        `Red-test evidence ${redPath} failed validation after writing: ${validated.message}`,
      );
    }
  } catch (error) {
    return fail(`Cannot read back red-test evidence ${redPath}: ${errorDetail(error)}`);
  }

  return {
    ok: true,
    root: gate.root,
    storyId: gate.storyId,
    evidencePath: redPath,
    evidence,
    failedChecks,
  };
}
