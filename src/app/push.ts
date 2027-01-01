import { APPROVAL_TARGETS } from "../core/approval.ts";
import { hashConfig, parseConfig, type LoomCodeConfig } from "../core/config.ts";
import { scanDiff, type Finding } from "../core/secret-scan.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";
import { checkApproval } from "./approve.ts";
import { selectGitHubRemote } from "./github-remote.ts";
import { readRequiredFile, readState } from "./state-file.ts";

export interface PushDeps {
  fs: FsPort;
  git: GitPort;
}

export interface PushSuccess {
  ok: true;
  root: string;
  remote: string;
  branch: string;
  scan: "enabled" | "disabled";
}

export interface PushFailure {
  ok: false;
  message: string;
  findings?: Finding[];
}

export type PushResult = PushSuccess | PushFailure;

const CONFIG_FILE = "loomcode.config.json";

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(message: string, findings?: Finding[]): PushFailure {
  return findings === undefined ? { ok: false, message } : { ok: false, message, findings };
}

async function loadConfig(
  fs: FsPort,
  root: string,
): Promise<{ ok: true; config: LoomCodeConfig } | PushFailure> {
  let raw: string;
  try {
    const loaded = await readRequiredFile(fs, root, CONFIG_FILE, "Cannot push");
    if (!loaded.ok) return fail(loaded.message);
    raw = loaded.content;
  } catch (error) {
    return fail(`Cannot read ${CONFIG_FILE}: ${errorDetail(error)}`);
  }
  const parsed = parseConfig(raw);
  if (!parsed.ok) {
    return fail(`Cannot push: invalid ${CONFIG_FILE}: ${parsed.error}`);
  }
  return { ok: true, config: parsed.config };
}

function safePath(path: string): string {
  let result = "";
  for (const char of path) {
    const code = char.codePointAt(0) as number;
    if (code >= 0x20 && code !== 0x7f) {
      result += char;
    } else if (char === "\n") {
      result += "\\n";
    } else if (char === "\r") {
      result += "\\r";
    } else if (char === "\t") {
      result += "\\t";
    } else {
      result += `\\x${code.toString(16).padStart(2, "0")}`;
    }
  }
  return result;
}

function formatFindings(findings: readonly Finding[]): string {
  return findings
    .map((finding) => `${finding.ruleId} ${safePath(finding.path)}:${finding.line}`)
    .join(", ");
}

function isGreenfieldCheckProvisioning(
  baseConfig: LoomCodeConfig,
  currentConfig: LoomCodeConfig,
): boolean {
  return (
    baseConfig.checks.length === 0 &&
    currentConfig.checks.length > 0 &&
    baseConfig.secretScan === false &&
    currentConfig.secretScan === false &&
    baseConfig.coverageTarget === currentConfig.coverageTarget &&
    baseConfig.initialVersion === currentConfig.initialVersion &&
    baseConfig.versionFiles.length === currentConfig.versionFiles.length &&
    baseConfig.versionFiles.every((entry, index) => entry === currentConfig.versionFiles[index])
  );
}

async function verifyDisabledScanApproval(
  deps: PushDeps,
  root: string,
  releaseBranch: string | null,
  currentConfig: LoomCodeConfig,
): Promise<{ ok: true } | PushFailure> {
  let approval;
  try {
    approval = await checkApproval(deps, root);
  } catch (error) {
    return fail(`Cannot check approval: ${errorDetail(error)}`);
  }
  if (!approval.ok) {
    return fail(approval.message);
  }
  if (approval.status === "approved") {
    return { ok: true };
  }
  if (
    approval.status === "stale" &&
    approval.drifted.length === 1 &&
    approval.drifted[0] === CONFIG_FILE &&
    releaseBranch !== null
  ) {
    for (const target of APPROVAL_TARGETS) {
      let clean: boolean;
      try {
        clean = await deps.git.isFileCommittedClean(root, target);
      } catch (error) {
        return fail(`Cannot verify committed state of ${target}: ${errorDetail(error)}`);
      }
      if (!clean) {
        return fail(
          `${target} is not committed to the current branch; commit it before pushing with secretScan disabled.`,
        );
      }
    }
    const recordedHash =
      approval.files.find((file) => file.path === CONFIG_FILE)?.recordedHash ?? null;
    if (recordedHash !== null) {
      let baseConfigText: string | null;
      try {
        baseConfigText = await deps.git.readFileAtRef(root, releaseBranch, CONFIG_FILE);
      } catch (error) {
        return fail(`Cannot read ${CONFIG_FILE} from ${releaseBranch}: ${errorDetail(error)}`);
      }
      if (baseConfigText !== null && hashConfig(baseConfigText) === recordedHash) {
        const baseConfig = parseConfig(baseConfigText);
        if (baseConfig.ok && isGreenfieldCheckProvisioning(baseConfig.config, currentConfig)) {
          return { ok: true };
        }
      }
    }
  }
  const drifted = approval.drifted.length > 0 ? ` (drifted: ${approval.drifted.join(", ")})` : "";
  return fail(
    `Cannot push with secretScan disabled: approval is ${approval.status}${drifted}; run /loomcode:approve before pushing with secretScan disabled.`,
  );
}

export async function pushBranch(deps: PushDeps, cwd: string): Promise<PushResult> {
  const { fs, git } = deps;

  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      "Not a Git repository (or any parent directory). Run loomcode push inside the target repository.",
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
  const storyBranch = state.activeStory.branch;
  if (state.releaseRun?.status === "in-progress") {
    return fail(
      "An incomplete release run is recorded in .loomcode/state.json; finish or recover the release before pushing.",
    );
  }

  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return fail("Cannot push on a detached HEAD; check out the active story branch first.");
  }
  if (branch !== storyBranch) {
    return fail(`Current branch '${branch}' is not the active story branch '${storyBranch}'.`);
  }

  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return fail(`Cannot check working tree status: ${errorDetail(error)}`);
  }
  if (!clean) {
    return fail(
      "Working tree has uncommitted changes; commit or stash them before pushing the story branch.",
    );
  }

  const loaded = await loadConfig(fs, root);
  if (!loaded.ok) return loaded;

  if (!loaded.config.secretScan) {
    const approvalGate = await verifyDisabledScanApproval(
      deps,
      root,
      state.releaseBranch,
      loaded.config,
    );
    if (!approvalGate.ok) {
      return approvalGate;
    }
  }

  let remotes;
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return fail(`Cannot read Git remotes: ${errorDetail(error)}`);
  }
  const selectedRemote = selectGitHubRemote(remotes);
  if (!selectedRemote.ok) {
    return fail(selectedRemote.message);
  }
  const remoteName = selectedRemote.remote.name;

  let scan: "enabled" | "disabled" = "disabled";
  if (loaded.config.secretScan) {
    scan = "enabled";
    if (state.releaseBranch === null) {
      return fail(
        "Cannot scan the branch diff: no release branch is recorded in .loomcode/state.json.",
      );
    }
    let diff: string;
    try {
      diff = await git.getDiff(root, state.releaseBranch, storyBranch);
    } catch (error) {
      return fail(`Cannot scan the branch diff: ${errorDetail(error)}`);
    }
    const findings = scanDiff(diff);
    if (findings.length > 0) {
      return fail(
        `Push blocked: secret scan found ${findings.length} potential secret(s) in added lines: ${formatFindings(findings)}. Remove the secret or disable secretScan in ${CONFIG_FILE}.`,
        findings,
      );
    }
  }

  try {
    await git.pushBranch(root, remoteName, storyBranch);
  } catch (error) {
    return fail(`git push ${remoteName} ${storyBranch} failed: ${errorDetail(error)}`);
  }

  return { ok: true, root, remote: remoteName, branch: storyBranch, scan };
}
