import { APPROVAL_TARGETS } from "../core/approval.ts";
import { hashConfig, parseConfig, type LoomCodeConfig } from "../core/config.ts";
import { scanDiff, type Finding } from "../core/secret-scan.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";
import { checkApproval } from "./approve.ts";
import { errorDetail } from "./errors.ts";
import { CONFIG_FILE } from "./evidence-gate.ts";
import { selectGitHubRemote } from "./github-remote.ts";
import { loadActiveStoryGate } from "./story-gate.ts";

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

function fail(message: string, findings?: Finding[]): PushFailure {
  return findings === undefined ? { ok: false, message } : { ok: false, message, findings };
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
        baseConfigText = await deps.git.readFileAtRef(
          root,
          `refs/heads/${releaseBranch}`,
          CONFIG_FILE,
        );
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
  const { git } = deps;

  const gate = await loadActiveStoryGate(deps, cwd, {
    command: "loomcode push",
    action: "push",
    beforeReleaseRun: "pushing",
    beforeCleanTree: "pushing the story branch",
  });
  if (!gate.ok) return gate;

  const { root, story, releaseBranch, config } = gate;
  const storyBranch = story.branch;

  if (!config.secretScan) {
    const approvalGate = await verifyDisabledScanApproval(deps, root, releaseBranch, config);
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
  if (config.secretScan) {
    scan = "enabled";
    if (releaseBranch === null) {
      return fail(
        "Cannot scan the branch diff: no release branch is recorded in .loomcode/state.json.",
      );
    }
    let diff: string;
    try {
      diff = await git.getDiff(root, `refs/heads/${releaseBranch}`, `refs/heads/${storyBranch}`);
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
