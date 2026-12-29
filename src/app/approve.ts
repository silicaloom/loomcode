import {
  APPROVAL_FILE,
  APPROVAL_TARGETS,
  createApprovalRecord,
  deriveApprovalState,
  parseApprovalRecord,
  serializeApprovalRecord,
  type ApprovalFileState,
  type ApprovalRecord,
  type ApprovalStatus,
  type ApprovalTarget,
} from "../core/approval.ts";
import { parseConfig } from "../core/config.ts";
import { normalizeLineEndings } from "../core/hash.ts";
import { parseReleaseBranch } from "../core/version.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitHubPort, PullRequestRef } from "../ports/github.ts";
import type { GitPort } from "../ports/git.ts";
import { selectGitHubRemote } from "./github-remote.ts";

export interface ApprovalCheckDeps {
  fs: FsPort;
  git: GitPort;
}

export interface ApproveDeps extends ApprovalCheckDeps {
  github: GitHubPort;
}

export interface ApprovalCheckSuccess {
  ok: true;
  root: string;
  status: ApprovalStatus;
  drifted: ApprovalTarget[];
  files: ApprovalFileState[];
}

export interface ApprovalFailure {
  ok: false;
  message: string;
}

export type ApprovalCheckResult = ApprovalCheckSuccess | ApprovalFailure;

export interface ApproveSuccess {
  ok: true;
  root: string;
  baseBranch: string;
  remote: string;
  recordPath: string;
  branch: string;
  committed: boolean;
  prUrl: string | null;
  merged: boolean;
  warnings: string[];
  files: Record<ApprovalTarget, string>;
}

export type ApproveResult = ApproveSuccess | ApprovalFailure;

export const APPROVAL_BRANCH = "loomcode/approval";

const CONFIG_FILE = "loomcode.config.json";
const APPROVAL_COMMIT_MESSAGE = "chore: record LoomCode approval";
const APPROVAL_PR_TITLE = "chore: record LoomCode approval";
const APPROVAL_PR_BODY =
  "Records content-hash approval of the planning documents and `loomcode.config.json` in `loomcode.approvals.json`.\n";

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readApprovalRecord(
  fs: FsPort,
  root: string,
): Promise<{ ok: true; record: ApprovalRecord | null } | { ok: false; message: string }> {
  const path = `${root}/${APPROVAL_FILE}`;
  const kind = await fs.entryKind(path);
  if (kind === "missing") {
    return { ok: true, record: null };
  }
  if (kind !== "file") {
    return {
      ok: false,
      message: `Invalid ${APPROVAL_FILE}: expected a regular file but found ${kind}.`,
    };
  }
  const parsed = parseApprovalRecord(await fs.readFile(path));
  if (!parsed.ok) {
    return { ok: false, message: `Invalid ${APPROVAL_FILE}: ${parsed.error}` };
  }
  return { ok: true, record: parsed.record };
}

async function readTargetFile(
  fs: FsPort,
  root: string,
  target: string,
  context: string,
): Promise<{ ok: true; content: string | null } | { ok: false; message: string }> {
  const segments = target.split("/");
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
        message: `${context}: ${target} must be a regular file (found ${kind} in directory component).`,
      };
    }
  }
  const path = `${root}/${target}`;
  const kind = await fs.entryKind(path);
  if (kind === "missing") {
    return { ok: true, content: null };
  }
  if (kind !== "file") {
    return {
      ok: false,
      message: `${context}: ${target} must be a regular file (found ${kind}).`,
    };
  }
  return { ok: true, content: await fs.readFile(path) };
}

export async function checkApproval(
  deps: ApprovalCheckDeps,
  cwd: string,
): Promise<ApprovalCheckResult> {
  const { fs, git } = deps;
  const root = await git.getRepositoryRoot(cwd);
  if (root === null) {
    return {
      ok: false,
      message:
        "Not a Git repository (or any parent directory). Run LoomCode inside a Git repository.",
    };
  }

  const loaded = await readApprovalRecord(fs, root);
  if (!loaded.ok) {
    return loaded;
  }
  if (loaded.record !== null && !(await git.isFileCommittedClean(root, APPROVAL_FILE))) {
    return {
      ok: false,
      message: `${APPROVAL_FILE} is not committed to the current branch; commit it before relying on approval.`,
    };
  }

  const contents = {} as Record<ApprovalTarget, string | null>;
  for (const target of APPROVAL_TARGETS) {
    const loadedTarget = await readTargetFile(fs, root, target, "Cannot check approval");
    if (!loadedTarget.ok) {
      return loadedTarget;
    }
    contents[target] = loadedTarget.content;
  }
  const state = deriveApprovalState(loaded.record, contents);
  return {
    ok: true,
    root,
    status: state.status,
    drifted: state.drifted,
    files: state.files,
  };
}

export async function approveProject(deps: ApproveDeps, cwd: string): Promise<ApproveResult> {
  const { fs, git, github } = deps;
  const root = await git.getRepositoryRoot(cwd);
  if (root === null) {
    return {
      ok: false,
      message:
        "Not a Git repository (or any parent directory). Run /loomcode:approve inside a Git repository.",
    };
  }

  const currentBranch = await git.getCurrentBranch(root);
  if (currentBranch === null) {
    return {
      ok: false,
      message: "Cannot approve on a detached HEAD; check out the active base branch first.",
    };
  }

  const remotes = await git.getRemotes(root);
  const selected = selectGitHubRemote(remotes);
  if (!selected.ok) {
    return selected;
  }
  const remote = selected.remote;

  try {
    await git.fetchRemote(root, remote.name);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to fetch ${remote.name} before resolving the active base branch: ${errorDetail(error)}`,
    };
  }
  const branchNames = await git.getBranchNames(root, remote.name);
  const releaseBranches = [
    ...new Set(branchNames.filter((name) => parseReleaseBranch(name) !== null)),
  ].sort();
  if (releaseBranches.length > 1) {
    return {
      ok: false,
      message: `Multiple release branches exist (${releaseBranches.join(", ")}); cannot determine the active base branch.`,
    };
  }
  const baseBranch = releaseBranches[0] ?? "main";
  if (currentBranch !== baseBranch) {
    return {
      ok: false,
      message: `Approval must be recorded on the active base branch '${baseBranch}' (current branch: '${currentBranch}').`,
    };
  }

  if (!(await git.isWorkingTreeClean(root))) {
    return {
      ok: false,
      message:
        "Working tree has uncommitted changes; commit or stash them before running /loomcode:approve.",
    };
  }

  try {
    await git.syncBranchFromRemote(root, remote.name, baseBranch);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to sync active base branch '${baseBranch}' with ${remote.name}: ${errorDetail(error)}`,
    };
  }

  const contents = {} as Record<ApprovalTarget, string>;
  for (const target of APPROVAL_TARGETS) {
    const loadedTarget = await readTargetFile(fs, root, target, "Cannot approve");
    if (!loadedTarget.ok) {
      return loadedTarget;
    }
    if (loadedTarget.content === null) {
      return {
        ok: false,
        message: `Cannot approve: missing required file ${target}.`,
      };
    }
    if (!(await git.isFileTracked(root, target))) {
      return {
        ok: false,
        message: `Cannot approve: ${target} is not tracked by Git; commit it before approving.`,
      };
    }
    contents[target] = loadedTarget.content;
  }

  const parsedConfig = parseConfig(contents[CONFIG_FILE]);
  if (!parsedConfig.ok) {
    return {
      ok: false,
      message: `Cannot approve invalid ${CONFIG_FILE}: ${parsedConfig.error}`,
    };
  }

  const record = createApprovalRecord(contents);
  const serialized = serializeApprovalRecord(record);
  const recordPath = `${root}/${APPROVAL_FILE}`;
  const recordKind = await fs.entryKind(recordPath);
  if (recordKind !== "missing" && recordKind !== "file") {
    return {
      ok: false,
      message: `Cannot approve: ${APPROVAL_FILE} must be a regular file (found ${recordKind}).`,
    };
  }
  const existing = recordKind === "file" ? await fs.readFile(recordPath) : null;
  if (existing !== null && !(await git.isFileTracked(root, APPROVAL_FILE))) {
    return {
      ok: false,
      message: `Cannot approve: ${APPROVAL_FILE} exists but is not tracked by Git; commit or remove it before running /loomcode:approve.`,
    };
  }
  const recordMatches = existing !== null && normalizeLineEndings(existing) === serialized;

  const baseHead = await git.resolveRef(root, `refs/heads/${baseBranch}`);
  if (baseHead === null) {
    return {
      ok: false,
      message: `Cannot resolve local base branch '${baseBranch}'.`,
    };
  }

  const warnings: string[] = [];
  const localBranchHead = await git.resolveRef(root, `refs/heads/${APPROVAL_BRANCH}`);
  const remoteBranchHead = await git.resolveRef(
    root,
    `refs/remotes/${remote.name}/${APPROVAL_BRANCH}`,
  );

  let pendingLocalBranch = localBranchHead;
  if (pendingLocalBranch !== null && (await git.isAncestor(root, pendingLocalBranch, baseHead))) {
    try {
      await git.deleteLocalBranch(root, APPROVAL_BRANCH);
      pendingLocalBranch = null;
    } catch (error) {
      warnings.push(`Failed to delete merged local ${APPROVAL_BRANCH}: ${errorDetail(error)}`);
    }
  }
  let pendingRemoteBranch = remoteBranchHead;
  if (pendingRemoteBranch !== null && (await git.isAncestor(root, pendingRemoteBranch, baseHead))) {
    try {
      await git.deleteRemoteBranch(root, remote.name, APPROVAL_BRANCH);
      pendingRemoteBranch = null;
    } catch (error) {
      warnings.push(
        `Failed to delete merged remote ${remote.name}/${APPROVAL_BRANCH}: ${errorDetail(error)}`,
      );
    }
  }

  if (
    recordMatches &&
    pendingLocalBranch === null &&
    pendingRemoteBranch === null &&
    (await git.isFileCommittedClean(root, APPROVAL_FILE))
  ) {
    return {
      ok: true,
      root,
      baseBranch,
      remote: remote.name,
      recordPath: APPROVAL_FILE,
      branch: APPROVAL_BRANCH,
      committed: false,
      prUrl: null,
      merged: false,
      warnings,
      files: record.files,
    };
  }

  const branchExisted = pendingLocalBranch !== null || pendingRemoteBranch !== null;
  try {
    if (pendingLocalBranch !== null) {
      await git.switchBranch(root, APPROVAL_BRANCH);
    } else if (pendingRemoteBranch !== null) {
      await git.createAndSwitchBranch(
        root,
        APPROVAL_BRANCH,
        `refs/remotes/${remote.name}/${APPROVAL_BRANCH}`,
      );
    } else {
      await git.createAndSwitchBranch(root, APPROVAL_BRANCH, baseBranch);
    }
  } catch (error) {
    return {
      ok: false,
      message: `Failed to prepare approval branch '${APPROVAL_BRANCH}': ${errorDetail(error)}`,
    };
  }

  const branchRecordKind = await fs.entryKind(recordPath);
  if (branchRecordKind !== "missing" && branchRecordKind !== "file") {
    await returnToBaseBranch(git, root, baseBranch);
    return {
      ok: false,
      message: `Cannot approve: ${APPROVAL_FILE} on ${APPROVAL_BRANCH} must be a regular file (found ${branchRecordKind}).`,
    };
  }
  const branchExisting = branchRecordKind === "file" ? await fs.readFile(recordPath) : null;
  const branchChanged =
    branchExisting === null || normalizeLineEndings(branchExisting) !== serialized;
  let committed = false;

  if (branchChanged) {
    await fs.writeFile(recordPath, serialized);
    try {
      await git.commitFile(root, APPROVAL_FILE, APPROVAL_COMMIT_MESSAGE);
      committed = true;
    } catch (error) {
      if (branchExisting === null) {
        await fs.remove(recordPath);
      } else {
        await fs.writeFile(recordPath, branchExisting);
      }
      const switchError = await returnToBaseBranch(git, root, baseBranch);
      if (!branchExisted && switchError === null) {
        await git.deleteLocalBranch(root, APPROVAL_BRANCH).catch(() => undefined);
      }
      return {
        ok: false,
        message:
          `Failed to commit ${APPROVAL_FILE} on ${APPROVAL_BRANCH}: ${errorDetail(error)}` +
          (switchError === null ? "" : ` Unable to return to ${baseBranch}: ${switchError}.`),
      };
    }
  }

  const headSha = await git.resolveRef(root, `refs/heads/${APPROVAL_BRANCH}`);
  if (headSha === null) {
    const switchError = await returnToBaseBranch(git, root, baseBranch);
    return {
      ok: false,
      message:
        `Cannot resolve approval branch '${APPROVAL_BRANCH}'.` +
        (switchError === null ? "" : ` Unable to return to ${baseBranch}: ${switchError}.`),
    };
  }

  const switchError = await returnToBaseBranch(git, root, baseBranch);
  if (switchError !== null) {
    return {
      ok: false,
      message: `Approval commit exists on ${APPROVAL_BRANCH} but returning to ${baseBranch} failed: ${switchError}`,
    };
  }

  try {
    await git.pushBranch(root, remote.name, APPROVAL_BRANCH);
  } catch (error) {
    const prefix = committed
      ? `Approval was committed locally on ${APPROVAL_BRANCH} but pushing it to ${remote.name} failed`
      : `Failed to push approval branch ${APPROVAL_BRANCH} to ${remote.name}`;
    return {
      ok: false,
      message: `${prefix}: ${errorDetail(error)}. Re-run /loomcode:approve to retry the push.`,
    };
  }

  let pullRequest: PullRequestRef | null;
  try {
    pullRequest = await github.findOpenPullRequest(root, {
      head: APPROVAL_BRANCH,
      base: baseBranch,
    });
  } catch (error) {
    return {
      ok: false,
      message: `Approval branch ${APPROVAL_BRANCH} was pushed but querying pull requests failed: ${errorDetail(error)}`,
    };
  }
  if (pullRequest === null) {
    try {
      pullRequest = await github.createPullRequest(root, {
        head: APPROVAL_BRANCH,
        base: baseBranch,
        title: APPROVAL_PR_TITLE,
        body: APPROVAL_PR_BODY,
      });
    } catch (error) {
      return {
        ok: false,
        message: `Approval branch ${APPROVAL_BRANCH} was pushed but opening a pull request failed: ${errorDetail(error)}. Re-run /loomcode:approve to retry.`,
      };
    }
  }

  try {
    await github.mergePullRequest(root, pullRequest.number, headSha);
  } catch (error) {
    return {
      ok: false,
      message: `Approval pull request ${pullRequest.url} was not merged: ${errorDetail(error)}. Merge it or resolve the branch protection issue, then re-run /loomcode:approve to retry.`,
    };
  }

  try {
    await git.fetchRemote(root, remote.name);
  } catch (error) {
    return {
      ok: false,
      message: `Approval pull request ${pullRequest.url} was merged, but fetching ${remote.name} failed: ${errorDetail(error)}. Re-run /loomcode:approve to sync ${baseBranch}.`,
    };
  }
  try {
    await git.syncBranchFromRemote(root, remote.name, baseBranch);
  } catch (error) {
    return {
      ok: false,
      message: `Approval pull request ${pullRequest.url} was merged, but updating local ${baseBranch} failed: ${errorDetail(error)}. Re-run /loomcode:approve to retry.`,
    };
  }

  const localAfterMerge = await git.resolveRef(root, `refs/heads/${APPROVAL_BRANCH}`);
  if (localAfterMerge !== null) {
    try {
      await git.deleteLocalBranch(root, APPROVAL_BRANCH);
    } catch (error) {
      warnings.push(`Failed to delete local ${APPROVAL_BRANCH}: ${errorDetail(error)}`);
    }
  }
  const remoteAfterMerge = await git.resolveRef(
    root,
    `refs/remotes/${remote.name}/${APPROVAL_BRANCH}`,
  );
  if (remoteAfterMerge !== null) {
    try {
      await git.deleteRemoteBranch(root, remote.name, APPROVAL_BRANCH);
    } catch (error) {
      warnings.push(
        `Failed to delete remote ${remote.name}/${APPROVAL_BRANCH}: ${errorDetail(error)}`,
      );
    }
  }

  return {
    ok: true,
    root,
    baseBranch,
    remote: remote.name,
    recordPath: APPROVAL_FILE,
    branch: APPROVAL_BRANCH,
    committed,
    prUrl: pullRequest.url,
    merged: true,
    warnings,
    files: record.files,
  };
}

async function returnToBaseBranch(
  git: GitPort,
  root: string,
  baseBranch: string,
): Promise<string | null> {
  try {
    await git.switchBranch(root, baseBranch);
    return null;
  } catch (error) {
    return errorDetail(error);
  }
}
