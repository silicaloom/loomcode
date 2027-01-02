import {
  APPROVAL_FILE,
  APPROVAL_TARGETS,
  createApprovalRecord,
  deriveApprovalState,
  isApprovalBundlePath,
  parseApprovalRecord,
  serializeApprovalRecord,
  validatePendingApprovalPaths,
  type ApprovalFileState,
  type ApprovalRecord,
  type ApprovalStatus,
  type ApprovalTarget,
} from "../core/approval.ts";
import { parseConfig } from "../core/config.ts";
import { normalizeLineEndings } from "../core/hash.ts";
import { findActiveReleaseBranch } from "../core/version.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitHubPort, PullRequestRef } from "../ports/github.ts";
import type { GitPort, GitRemote, WorkingTreeChange } from "../ports/git.ts";
import { errorDetail } from "./errors.ts";
import { resolveGitHubRepository } from "./github-remote.ts";
import { readOptionalFile, readRequiredFile } from "./state-file.ts";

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
const APPROVAL_TARGET_PATHS = new Set<string>(APPROVAL_TARGETS);
const APPROVAL_COMMIT_MESSAGE = "chore: record LoomCode approval";
const APPROVAL_PR_TITLE = "chore: record LoomCode approval";
const APPROVAL_PR_BODY =
  "Records content-hash approval of `docs/requirements.md`, `docs/architecture.md`, and `loomcode.config.json` in `loomcode.approvals.json`.\n";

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

export async function checkApproval(
  deps: ApprovalCheckDeps,
  cwd: string,
): Promise<ApprovalCheckResult> {
  const { fs, git } = deps;
  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return {
      ok: false,
      message: `Cannot resolve repository root: ${errorDetail(error)}`,
    };
  }
  if (root === null) {
    return {
      ok: false,
      message:
        "Not a Git repository (or any parent directory). Run LoomCode inside a Git repository.",
    };
  }

  let loaded: Awaited<ReturnType<typeof readApprovalRecord>>;
  try {
    loaded = await readApprovalRecord(fs, root);
  } catch (error) {
    return {
      ok: false,
      message: `Cannot read ${APPROVAL_FILE}: ${errorDetail(error)}`,
    };
  }
  if (!loaded.ok) {
    return loaded;
  }
  if (loaded.record !== null) {
    let committedClean: boolean;
    try {
      committedClean = await git.isFileCommittedClean(root, APPROVAL_FILE);
    } catch (error) {
      return {
        ok: false,
        message: `Cannot verify committed state of ${APPROVAL_FILE}: ${errorDetail(error)}`,
      };
    }
    if (!committedClean) {
      return {
        ok: false,
        message: `${APPROVAL_FILE} is not committed to the current branch; commit it before relying on approval.`,
      };
    }
  }

  const contents = {} as Record<ApprovalTarget, string | null>;
  for (const target of APPROVAL_TARGETS) {
    let loadedTarget: Awaited<ReturnType<typeof readOptionalFile>>;
    try {
      loadedTarget = await readOptionalFile(fs, root, target, "Cannot check approval");
    } catch (error) {
      return {
        ok: false,
        message: `Cannot read ${target}: ${errorDetail(error)}`,
      };
    }
    if (!loadedTarget.ok) {
      return loadedTarget;
    }
    contents[target] = loadedTarget.content;
  }
  const state = deriveApprovalState(loaded.record, contents);
  if (loaded.record !== null && state.status === "approved") {
    for (const target of APPROVAL_TARGETS) {
      let committedClean: boolean;
      try {
        committedClean = await git.isFileCommittedClean(root, target);
      } catch (error) {
        return {
          ok: false,
          message: `Cannot verify committed state of ${target}: ${errorDetail(error)}`,
        };
      }
      if (!committedClean) {
        return {
          ok: false,
          message: `${target} is not committed to the current branch; commit it before relying on approval.`,
        };
      }
    }
  }
  return {
    ok: true,
    root,
    status: state.status,
    drifted: state.drifted,
    files: state.files,
  };
}

interface ApprovalBase {
  ok: true;
  root: string;
  remote: GitRemote;
  repository: string;
  baseBranch: string;
  allowlistedChanges: WorkingTreeChange[];
  bundleMode: boolean;
}

function sortedChangePaths(
  changes: readonly WorkingTreeChange[],
  predicate: (change: WorkingTreeChange) => boolean,
): string[] {
  return [...new Set(changes.filter(predicate).map((change) => change.path))].sort();
}

async function resolveApprovalBase(
  git: GitPort,
  cwd: string,
): Promise<ApprovalBase | ApprovalFailure> {
  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return {
      ok: false,
      message: `Cannot resolve repository root: ${errorDetail(error)}`,
    };
  }
  if (root === null) {
    return {
      ok: false,
      message:
        "Not a Git repository (or any parent directory). Run /loomcode:approve inside a Git repository.",
    };
  }

  let currentBranch: string | null;
  try {
    currentBranch = await git.getCurrentBranch(root);
  } catch (error) {
    return {
      ok: false,
      message: `Cannot read current branch: ${errorDetail(error)}`,
    };
  }
  if (currentBranch === null) {
    return {
      ok: false,
      message: "Cannot approve on a detached HEAD; check out the active base branch first.",
    };
  }

  let remotes: GitRemote[];
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to list Git remotes: ${errorDetail(error)}`,
    };
  }
  const resolved = resolveGitHubRepository(remotes);
  if (!resolved.ok) {
    return resolved;
  }
  const remote = resolved.remote;
  const repository = resolved.repository;

  try {
    await git.fetchRemote(root, remote.name);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to fetch ${remote.name} before resolving the active base branch: ${errorDetail(error)}`,
    };
  }
  let branchNames: string[];
  try {
    branchNames = await git.getBranchNames(root, remote.name);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to list branches from ${remote.name}: ${errorDetail(error)}`,
    };
  }
  const activeRelease = findActiveReleaseBranch(branchNames, "active base branch");
  if (!activeRelease.ok) {
    return { ok: false, message: activeRelease.error };
  }
  const baseBranch = activeRelease.branch ?? "main";
  if (currentBranch !== baseBranch) {
    return {
      ok: false,
      message: `Approval must be recorded on the active base branch '${baseBranch}' (current branch: '${currentBranch}').`,
    };
  }

  let changes: WorkingTreeChange[];
  try {
    changes = await git.getWorkingTreeChanges(root);
  } catch (error) {
    return {
      ok: false,
      message: `Cannot check working tree status: ${errorDetail(error)}`,
    };
  }
  const conflicted = sortedChangePaths(changes, (change) => change.kind === "conflicted");
  if (conflicted.length > 0) {
    return {
      ok: false,
      message: `Working tree has unresolved conflicts: ${conflicted.join(", ")}. Resolve them before running /loomcode:approve.`,
    };
  }
  const outside = sortedChangePaths(changes, (change) => !isApprovalBundlePath(change.path));
  if (outside.length > 0) {
    return {
      ok: false,
      message:
        `Working tree has uncommitted or untracked changes outside the planning/init allowlist: ${outside.join(", ")}. ` +
        "Commit, stash, or remove them before running /loomcode:approve.",
    };
  }
  const allowlistedChanges = changes.filter((change) => isApprovalBundlePath(change.path));
  const bundleMode = allowlistedChanges.length > 0;

  try {
    await git.syncBranchFromRemote(root, remote.name, baseBranch);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to sync active base branch '${baseBranch}' with ${remote.name}: ${errorDetail(error)}`,
    };
  }

  return { ok: true, root, remote, repository, baseBranch, allowlistedChanges, bundleMode };
}

interface DraftSnapshot {
  path: string;
  content: string | null;
}

async function captureDraftSnapshots(
  fs: FsPort,
  root: string,
  changes: WorkingTreeChange[],
): Promise<{ ok: true; snapshots: DraftSnapshot[] } | ApprovalFailure> {
  const snapshots: DraftSnapshot[] = [];
  for (const change of changes) {
    let loaded: Awaited<ReturnType<typeof readOptionalFile>>;
    try {
      loaded = await readOptionalFile(fs, root, change.path, "Cannot approve");
    } catch (error) {
      return { ok: false, message: `Cannot read ${change.path}: ${errorDetail(error)}` };
    }
    if (!loaded.ok) {
      return loaded;
    }
    snapshots.push({ path: change.path, content: loaded.content });
  }
  return { ok: true, snapshots };
}

interface PreparedApprovalRecord {
  ok: true;
  record: ApprovalRecord;
  serialized: string;
  recordPath: string;
  recordMatches: boolean;
  existingRecord: string | null;
}

interface PrepareApprovalOptions {
  allowLocalChanges: boolean;
  changedPaths: ReadonlySet<string>;
}

async function prepareApprovalRecord(
  fs: FsPort,
  git: GitPort,
  root: string,
  options: PrepareApprovalOptions,
): Promise<PreparedApprovalRecord | ApprovalFailure> {
  const contents = {} as Record<ApprovalTarget, string>;
  for (const target of APPROVAL_TARGETS) {
    let loadedTarget: Awaited<ReturnType<typeof readRequiredFile>>;
    try {
      loadedTarget = await readRequiredFile(fs, root, target, "Cannot approve");
    } catch (error) {
      return {
        ok: false,
        message: `Cannot read ${target}: ${errorDetail(error)}`,
      };
    }
    if (!loadedTarget.ok) {
      return loadedTarget;
    }
    const localChangeAllowed = options.allowLocalChanges && options.changedPaths.has(target);
    if (!localChangeAllowed) {
      let tracked: boolean;
      try {
        tracked = await git.isFileTracked(root, target);
      } catch (error) {
        return {
          ok: false,
          message: `Cannot check whether ${target} is tracked by Git: ${errorDetail(error)}`,
        };
      }
      if (!tracked) {
        return {
          ok: false,
          message: `Cannot approve: ${target} is not tracked by Git; commit it before approving.`,
        };
      }
      let committedClean: boolean;
      try {
        committedClean = await git.isFileCommittedClean(root, target);
      } catch (error) {
        return {
          ok: false,
          message: `Cannot verify committed state of ${target}: ${errorDetail(error)}`,
        };
      }
      if (!committedClean) {
        return {
          ok: false,
          message: `Cannot approve: ${target} in the working tree does not match HEAD; commit or restore it before approving.`,
        };
      }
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
  let existing: string | null;
  try {
    const recordKind = await fs.entryKind(recordPath);
    if (recordKind !== "missing" && recordKind !== "file") {
      return {
        ok: false,
        message: `Cannot approve: ${APPROVAL_FILE} must be a regular file (found ${recordKind}).`,
      };
    }
    existing = recordKind === "file" ? await fs.readFile(recordPath) : null;
  } catch (error) {
    return {
      ok: false,
      message: `Cannot inspect ${APPROVAL_FILE}: ${errorDetail(error)}`,
    };
  }
  if (existing !== null) {
    let recordTracked: boolean;
    try {
      recordTracked = await git.isFileTracked(root, APPROVAL_FILE);
    } catch (error) {
      return {
        ok: false,
        message: `Cannot check whether ${APPROVAL_FILE} is tracked by Git: ${errorDetail(error)}`,
      };
    }
    if (!recordTracked) {
      return {
        ok: false,
        message: `Cannot approve: ${APPROVAL_FILE} exists but is not tracked by Git; commit or remove it before running /loomcode:approve.`,
      };
    }
  }
  const recordMatches = existing !== null && normalizeLineEndings(existing) === serialized;
  return { ok: true, record, serialized, recordPath, recordMatches, existingRecord: existing };
}

type ReconciledApprovalBranch =
  | { ok: true; status: "already-approved"; warnings: string[] }
  | {
      ok: true;
      status: "ready";
      createdLocalApprovalBranch: boolean;
      reusedPendingBranch: boolean;
      changedPaths: string[];
      warnings: string[];
    };

async function reconcileApprovalBranch(
  git: GitPort,
  root: string,
  remoteName: string,
  baseBranch: string,
  recordMatches: boolean,
  hasLocalChanges: boolean,
): Promise<ReconciledApprovalBranch | ApprovalFailure> {
  let baseHead: string | null;
  try {
    baseHead = await git.resolveRef(root, `refs/heads/${baseBranch}`);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to resolve local base branch '${baseBranch}': ${errorDetail(error)}`,
    };
  }
  if (baseHead === null) {
    return {
      ok: false,
      message: `Cannot resolve local base branch '${baseBranch}'.`,
    };
  }

  const warnings: string[] = [];
  let localBranchHead: string | null;
  let remoteBranchHead: string | null;
  try {
    localBranchHead = await git.resolveRef(root, `refs/heads/${APPROVAL_BRANCH}`);
    remoteBranchHead = await git.resolveRef(root, `refs/remotes/${remoteName}/${APPROVAL_BRANCH}`);
  } catch (error) {
    return {
      ok: false,
      message: `Failed to inspect approval branch state: ${errorDetail(error)}`,
    };
  }

  let pendingLocalBranch = localBranchHead;
  let localMergedBranchRemaining = false;
  if (pendingLocalBranch !== null) {
    let localMerged: boolean;
    try {
      localMerged = await git.isAncestor(root, pendingLocalBranch, baseHead);
    } catch (error) {
      return {
        ok: false,
        message: `Failed to inspect local branch '${APPROVAL_BRANCH}': ${errorDetail(error)}`,
      };
    }
    if (localMerged) {
      pendingLocalBranch = null;
      try {
        await git.deleteLocalBranch(root, APPROVAL_BRANCH);
      } catch (error) {
        localMergedBranchRemaining = true;
        warnings.push(`Failed to delete merged local ${APPROVAL_BRANCH}: ${errorDetail(error)}`);
      }
    }
  }
  let pendingRemoteBranch = remoteBranchHead;
  if (pendingRemoteBranch !== null) {
    let remoteMerged: boolean;
    try {
      remoteMerged = await git.isAncestor(root, pendingRemoteBranch, baseHead);
    } catch (error) {
      return {
        ok: false,
        message:
          `Failed to inspect remote branch '${remoteName}/${APPROVAL_BRANCH}': ` +
          `${errorDetail(error)}`,
      };
    }
    if (remoteMerged) {
      pendingRemoteBranch = null;
      try {
        await git.deleteRemoteBranch(root, remoteName, APPROVAL_BRANCH);
      } catch (error) {
        warnings.push(
          `Failed to delete merged remote ${remoteName}/${APPROVAL_BRANCH}: ${errorDetail(error)}`,
        );
      }
    }
  }

  if (hasLocalChanges && (pendingLocalBranch !== null || pendingRemoteBranch !== null)) {
    return {
      ok: false,
      message:
        `Cannot bundle local changes while a pending approval branch exists (${APPROVAL_BRANCH}); ` +
        "finish or delete the pending approval branch and re-run /loomcode:approve.",
    };
  }

  if (
    recordMatches &&
    !hasLocalChanges &&
    pendingLocalBranch === null &&
    pendingRemoteBranch === null
  ) {
    let recordCommittedClean: boolean;
    try {
      recordCommittedClean = await git.isFileCommittedClean(root, APPROVAL_FILE);
    } catch (error) {
      return {
        ok: false,
        message: `Cannot verify committed state of ${APPROVAL_FILE}: ${errorDetail(error)}`,
      };
    }
    if (recordCommittedClean) {
      return { ok: true, status: "already-approved", warnings };
    }
  }

  if (localMergedBranchRemaining) {
    return {
      ok: false,
      message:
        `Local branch '${APPROVAL_BRANCH}' is already merged with '${baseBranch}' but could not be deleted; ` +
        "delete it and re-run /loomcode:approve.",
    };
  }

  const prepared = await preparePendingApprovalBranch(
    git,
    root,
    remoteName,
    baseBranch,
    baseHead,
    pendingLocalBranch,
    pendingRemoteBranch,
  );
  if (!prepared.ok) {
    return prepared;
  }
  return {
    ok: true,
    status: "ready",
    createdLocalApprovalBranch: prepared.createdLocalApprovalBranch,
    reusedPendingBranch: prepared.reusedPendingBranch,
    changedPaths: prepared.changedPaths,
    warnings,
  };
}

async function preparePendingApprovalBranch(
  git: GitPort,
  root: string,
  remoteName: string,
  baseBranch: string,
  baseHead: string,
  pendingLocalBranch: string | null,
  pendingRemoteBranch: string | null,
): Promise<
  | {
      ok: true;
      createdLocalApprovalBranch: boolean;
      reusedPendingBranch: boolean;
      changedPaths: string[];
    }
  | ApprovalFailure
> {
  let createdLocalApprovalBranch = false;
  let reusedPendingBranch = false;
  let changedPaths: string[] = [];
  try {
    if (pendingLocalBranch !== null && pendingRemoteBranch !== null) {
      if (pendingLocalBranch === pendingRemoteBranch) {
        const inspection = await inspectPendingApprovalBranch(
          git,
          root,
          baseHead,
          pendingLocalBranch,
          `local branch '${APPROVAL_BRANCH}'`,
        );
        if (!inspection.ok) return { ok: false, message: inspection.message };
        changedPaths = inspection.changedPaths;
        await git.switchBranch(root, APPROVAL_BRANCH);
        reusedPendingBranch = true;
      } else if (await git.isAncestor(root, pendingLocalBranch, pendingRemoteBranch)) {
        const inspection = await inspectPendingApprovalBranch(
          git,
          root,
          baseHead,
          pendingRemoteBranch,
          `remote branch '${remoteName}/${APPROVAL_BRANCH}'`,
        );
        if (!inspection.ok) return { ok: false, message: inspection.message };
        changedPaths = inspection.changedPaths;
        try {
          await git.deleteLocalBranch(root, APPROVAL_BRANCH);
        } catch (error) {
          return {
            ok: false,
            message:
              `Cannot replace stale local branch '${APPROVAL_BRANCH}' with '${remoteName}/${APPROVAL_BRANCH}': ` +
              `${errorDetail(error)}. Delete it and re-run /loomcode:approve.`,
          };
        }
        try {
          await git.createAndSwitchBranch(
            root,
            APPROVAL_BRANCH,
            `refs/remotes/${remoteName}/${APPROVAL_BRANCH}`,
          );
        } catch (error) {
          const restoreError = await restoreLocalBranch(
            git,
            root,
            APPROVAL_BRANCH,
            pendingLocalBranch,
          );
          return {
            ok: false,
            message:
              `Failed to update local branch '${APPROVAL_BRANCH}' to '${remoteName}/${APPROVAL_BRANCH}': ` +
              `${errorDetail(error)}` +
              (restoreError === null
                ? ""
                : `; restoring the old local branch failed: ${restoreError}`) +
              ".",
          };
        }
        createdLocalApprovalBranch = true;
        reusedPendingBranch = true;
      } else if (await git.isAncestor(root, pendingRemoteBranch, pendingLocalBranch)) {
        const inspection = await inspectPendingApprovalBranch(
          git,
          root,
          baseHead,
          pendingLocalBranch,
          `local branch '${APPROVAL_BRANCH}'`,
        );
        if (!inspection.ok) return { ok: false, message: inspection.message };
        changedPaths = inspection.changedPaths;
        await git.switchBranch(root, APPROVAL_BRANCH);
        reusedPendingBranch = true;
      } else {
        return {
          ok: false,
          message:
            `Local branch '${APPROVAL_BRANCH}' and remote branch '${remoteName}/${APPROVAL_BRANCH}' have diverged; ` +
            "delete one of them and re-run /loomcode:approve.",
        };
      }
    } else if (pendingLocalBranch !== null) {
      const inspection = await inspectPendingApprovalBranch(
        git,
        root,
        baseHead,
        pendingLocalBranch,
        `local branch '${APPROVAL_BRANCH}'`,
      );
      if (!inspection.ok) return { ok: false, message: inspection.message };
      changedPaths = inspection.changedPaths;
      await git.switchBranch(root, APPROVAL_BRANCH);
      reusedPendingBranch = true;
    } else if (pendingRemoteBranch !== null) {
      const inspection = await inspectPendingApprovalBranch(
        git,
        root,
        baseHead,
        pendingRemoteBranch,
        `remote branch '${remoteName}/${APPROVAL_BRANCH}'`,
      );
      if (!inspection.ok) return { ok: false, message: inspection.message };
      changedPaths = inspection.changedPaths;
      await git.createAndSwitchBranch(
        root,
        APPROVAL_BRANCH,
        `refs/remotes/${remoteName}/${APPROVAL_BRANCH}`,
      );
      createdLocalApprovalBranch = true;
      reusedPendingBranch = true;
    } else {
      await git.createAndSwitchBranch(root, APPROVAL_BRANCH, `refs/heads/${baseBranch}`);
      createdLocalApprovalBranch = true;
    }
  } catch (error) {
    return {
      ok: false,
      message: `Failed to prepare approval branch '${APPROVAL_BRANCH}': ${errorDetail(error)}`,
    };
  }
  return { ok: true, createdLocalApprovalBranch, reusedPendingBranch, changedPaths };
}

interface CommitApprovalInput {
  root: string;
  baseBranch: string;
  recordPath: string;
  serialized: string;
  createdLocalApprovalBranch: boolean;
  bundleMode: boolean;
  bundledPaths: string[];
}

async function commitApprovalOnBranch(
  fs: FsPort,
  git: GitPort,
  input: CommitApprovalInput,
): Promise<{ ok: true; committed: boolean; headSha: string } | ApprovalFailure> {
  const {
    root,
    baseBranch,
    recordPath,
    serialized,
    createdLocalApprovalBranch,
    bundleMode,
    bundledPaths,
  } = input;
  let branchExisting: string | null = null;
  let wroteBranchRecord = false;
  let committed = false;
  let headSha: string | null;

  const cleanupAfterBranchFailure = async (): Promise<string> => {
    if (bundleMode) {
      return "";
    }
    const problems: string[] = [];
    if (wroteBranchRecord && !committed) {
      try {
        if (branchExisting === null) {
          await fs.remove(recordPath);
        } else {
          await fs.writeFile(recordPath, branchExisting);
        }
      } catch (error) {
        problems.push(`restoring ${APPROVAL_FILE} failed: ${errorDetail(error)}`);
      }
    }
    const switchBackError = await returnToBaseBranch(git, root, baseBranch);
    if (switchBackError !== null) {
      problems.push(`returning to ${baseBranch} failed: ${switchBackError}`);
    } else if (createdLocalApprovalBranch && !committed) {
      try {
        await git.deleteLocalBranch(root, APPROVAL_BRANCH);
      } catch (error) {
        problems.push(`deleting local ${APPROVAL_BRANCH} failed: ${errorDetail(error)}`);
      }
    }
    return problems.length === 0 ? "" : ` Cleanup issues: ${problems.join("; ")}.`;
  };

  let branchOperation = "inspect";
  try {
    const branchRecordKind = await fs.entryKind(recordPath);
    if (branchRecordKind !== "missing" && branchRecordKind !== "file") {
      const cleanup = await cleanupAfterBranchFailure();
      return {
        ok: false,
        message:
          `Cannot approve: ${APPROVAL_FILE} on ${APPROVAL_BRANCH} must be a regular file (found ${branchRecordKind}).` +
          cleanup,
      };
    }
    branchExisting = branchRecordKind === "file" ? await fs.readFile(recordPath) : null;
    const branchChanged =
      branchExisting === null || normalizeLineEndings(branchExisting) !== serialized;

    if (branchChanged) {
      branchOperation = "write";
      await fs.writeFile(recordPath, serialized);
      wroteBranchRecord = true;
    }
    if (bundleMode) {
      branchOperation = "commit";
      const paths = [...new Set([...bundledPaths, APPROVAL_FILE])].sort();
      await git.commitPaths(root, paths, APPROVAL_COMMIT_MESSAGE);
      committed = true;
    } else if (branchChanged) {
      branchOperation = "commit";
      await git.commitFile(root, APPROVAL_FILE, APPROVAL_COMMIT_MESSAGE);
      committed = true;
    }

    branchOperation = "resolve";
    headSha = await git.resolveRef(root, `refs/heads/${APPROVAL_BRANCH}`);
    if (headSha === null) {
      const cleanup = await cleanupAfterBranchFailure();
      return {
        ok: false,
        message: `Cannot resolve approval branch '${APPROVAL_BRANCH}'.${cleanup}`,
      };
    }
  } catch (error) {
    const cleanup = await cleanupAfterBranchFailure();
    const messages: Record<string, string> = {
      inspect: `Failed to inspect ${APPROVAL_FILE} on ${APPROVAL_BRANCH}`,
      write: `Failed to write ${APPROVAL_FILE} on ${APPROVAL_BRANCH}`,
      commit: `Failed to commit ${APPROVAL_FILE} on ${APPROVAL_BRANCH}`,
      resolve: `Failed to resolve approval branch '${APPROVAL_BRANCH}'`,
    };
    const prefix = messages[branchOperation] ?? `Failed to update ${APPROVAL_BRANCH}`;
    return {
      ok: false,
      message: `${prefix}: ${errorDetail(error)}${cleanup}`,
    };
  }

  const switchError = await returnToBaseBranch(git, root, baseBranch);
  if (switchError !== null) {
    return {
      ok: false,
      message: `Approval commit exists on ${APPROVAL_BRANCH} but returning to ${baseBranch} failed: ${switchError}`,
    };
  }

  return { ok: true, committed, headSha };
}

interface SubmitApprovalPrInput {
  root: string;
  remoteName: string;
  repository: string;
  baseBranch: string;
  recordPath: string;
  serialized: string;
  committed: boolean;
  headSha: string;
  bundleMode: boolean;
}

interface SubmitApprovalPrFailure extends ApprovalFailure {
  pushed: boolean;
}

async function submitAndMergeApprovalPr(
  fs: FsPort,
  git: GitPort,
  github: GitHubPort,
  input: SubmitApprovalPrInput,
): Promise<{ ok: true; prUrl: string } | SubmitApprovalPrFailure> {
  const {
    root,
    remoteName,
    repository,
    baseBranch,
    recordPath,
    serialized,
    committed,
    headSha,
    bundleMode,
  } = input;
  try {
    await git.pushBranch(root, remoteName, APPROVAL_BRANCH);
  } catch (error) {
    if (bundleMode) {
      return {
        ok: false,
        pushed: false,
        message: `Failed to push approval branch ${APPROVAL_BRANCH} to ${remoteName}: ${errorDetail(error)}`,
      };
    }
    const prefix = committed
      ? `Approval was committed locally on ${APPROVAL_BRANCH} but pushing it to ${remoteName} failed`
      : `Failed to push approval branch ${APPROVAL_BRANCH} to ${remoteName}`;
    return {
      ok: false,
      pushed: false,
      message: `${prefix}: ${errorDetail(error)}. Re-run /loomcode:approve to retry the push.`,
    };
  }

  let pullRequest: PullRequestRef | null;
  try {
    pullRequest = await github.findOpenPullRequest(root, {
      repository,
      head: APPROVAL_BRANCH,
      base: baseBranch,
    });
  } catch (error) {
    return {
      ok: false,
      pushed: true,
      message: `Approval branch ${APPROVAL_BRANCH} was pushed but querying pull requests failed: ${errorDetail(error)}`,
    };
  }
  if (pullRequest === null) {
    try {
      pullRequest = await github.createPullRequest(root, {
        repository,
        head: APPROVAL_BRANCH,
        base: baseBranch,
        title: APPROVAL_PR_TITLE,
        body: APPROVAL_PR_BODY,
      });
    } catch (error) {
      return {
        ok: false,
        pushed: true,
        message: `Approval branch ${APPROVAL_BRANCH} was pushed but opening a pull request failed: ${errorDetail(error)}. Re-run /loomcode:approve to retry.`,
      };
    }
  } else {
    try {
      await github.updatePullRequest(root, {
        repository,
        number: pullRequest.number,
        title: APPROVAL_PR_TITLE,
        body: APPROVAL_PR_BODY,
      });
    } catch (error) {
      return {
        ok: false,
        pushed: true,
        message: `Approval branch ${APPROVAL_BRANCH} was pushed but updating pull request failed: ${errorDetail(error)}`,
      };
    }
  }

  try {
    await github.mergePullRequest(root, {
      repository,
      number: pullRequest.number,
      expectedHeadOid: headSha,
    });
  } catch (error) {
    return {
      ok: false,
      pushed: true,
      message: `Approval pull request ${pullRequest.url} was not merged: ${errorDetail(error)}. Merge it or resolve the branch protection issue, then re-run /loomcode:approve to retry.`,
    };
  }

  try {
    await git.fetchRemote(root, remoteName);
  } catch (error) {
    return {
      ok: false,
      pushed: true,
      message: `Approval pull request ${pullRequest.url} was merged, but fetching ${remoteName} failed: ${errorDetail(error)}. Re-run /loomcode:approve to sync ${baseBranch}.`,
    };
  }
  try {
    await git.syncBranchFromRemote(root, remoteName, baseBranch);
  } catch (error) {
    return {
      ok: false,
      pushed: true,
      message: `Approval pull request ${pullRequest.url} was merged, but updating local ${baseBranch} failed: ${errorDetail(error)}. Re-run /loomcode:approve to retry.`,
    };
  }

  const landedError = await inspectLandedApproval(
    fs,
    git,
    root,
    baseBranch,
    recordPath,
    serialized,
  );
  if (landedError !== null) {
    return {
      ok: false,
      pushed: true,
      message: `Approval pull request ${pullRequest.url} was merged, but ${landedError}. Inspect the merge on ${baseBranch} and re-run /loomcode:approve.`,
    };
  }

  return { ok: true, prUrl: pullRequest.url };
}

async function cleanupMergedApprovalBranches(
  git: GitPort,
  root: string,
  remoteName: string,
  warnings: string[],
): Promise<void> {
  let localAfterMerge: string | null = null;
  try {
    localAfterMerge = await git.resolveRef(root, `refs/heads/${APPROVAL_BRANCH}`);
  } catch (error) {
    warnings.push(`Failed to inspect local ${APPROVAL_BRANCH}: ${errorDetail(error)}`);
  }
  if (localAfterMerge !== null) {
    try {
      await git.deleteLocalBranch(root, APPROVAL_BRANCH);
    } catch (error) {
      warnings.push(`Failed to delete local ${APPROVAL_BRANCH}: ${errorDetail(error)}`);
    }
  }
  let remoteAfterMerge: string | null = null;
  try {
    remoteAfterMerge = await git.resolveRef(root, `refs/remotes/${remoteName}/${APPROVAL_BRANCH}`);
  } catch (error) {
    warnings.push(
      `Failed to inspect remote ${remoteName}/${APPROVAL_BRANCH}: ${errorDetail(error)}`,
    );
  }
  if (remoteAfterMerge !== null) {
    try {
      await git.deleteRemoteBranch(root, remoteName, APPROVAL_BRANCH);
    } catch (error) {
      warnings.push(
        `Failed to delete remote ${remoteName}/${APPROVAL_BRANCH}: ${errorDetail(error)}`,
      );
    }
  }
}

interface BundleRollbackInput {
  root: string;
  baseBranch: string;
  recordPath: string;
  snapshots: DraftSnapshot[];
  baseRecordContent: string | null;
  deleteBranch: boolean;
}

async function restoreDraftSnapshot(
  fs: FsPort,
  root: string,
  snapshot: DraftSnapshot,
): Promise<void> {
  const fullPath = `${root}/${snapshot.path}`;
  if (snapshot.content === null) {
    await fs.remove(fullPath);
    return;
  }
  const slash = snapshot.path.lastIndexOf("/");
  if (slash !== -1) {
    await fs.mkdir(`${root}/${snapshot.path.slice(0, slash)}`);
  }
  await fs.writeFile(fullPath, snapshot.content);
}

async function rollbackBundledApproval(
  fs: FsPort,
  git: GitPort,
  input: BundleRollbackInput,
): Promise<string> {
  const { root, baseBranch, recordPath, snapshots, baseRecordContent, deleteBranch } = input;
  const problems: string[] = [];
  let switched = false;
  try {
    await git.forceSwitchBranch(root, baseBranch);
    switched = true;
  } catch (error) {
    problems.push(`returning to ${baseBranch} failed: ${errorDetail(error)}`);
  }
  for (const snapshot of snapshots) {
    try {
      await restoreDraftSnapshot(fs, root, snapshot);
    } catch (error) {
      problems.push(`restoring ${snapshot.path} failed: ${errorDetail(error)}`);
    }
  }
  try {
    if (baseRecordContent === null) {
      await fs.remove(recordPath);
    } else {
      await fs.writeFile(recordPath, baseRecordContent);
    }
  } catch (error) {
    problems.push(`restoring ${APPROVAL_FILE} failed: ${errorDetail(error)}`);
  }
  if (deleteBranch && switched) {
    try {
      await git.deleteLocalBranch(root, APPROVAL_BRANCH);
    } catch (error) {
      problems.push(`deleting local ${APPROVAL_BRANCH} failed: ${errorDetail(error)}`);
    }
  }
  return problems.length === 0 ? "" : ` Rollback issues: ${problems.join("; ")}.`;
}

export async function approveProject(deps: ApproveDeps, cwd: string): Promise<ApproveResult> {
  const { fs, git, github } = deps;

  const base = await resolveApprovalBase(git, cwd);
  if (!base.ok) return base;
  const { root, remote, repository, baseBranch, allowlistedChanges, bundleMode } = base;

  let snapshots: DraftSnapshot[] = [];
  if (bundleMode) {
    const captured = await captureDraftSnapshots(fs, root, allowlistedChanges);
    if (!captured.ok) return captured;
    snapshots = captured.snapshots;
  }

  const preparedRecord = await prepareApprovalRecord(fs, git, root, {
    allowLocalChanges: bundleMode,
    changedPaths: new Set(allowlistedChanges.map((change) => change.path)),
  });
  if (!preparedRecord.ok) return preparedRecord;
  let { record, serialized } = preparedRecord;
  const { recordPath, recordMatches } = preparedRecord;
  const baseRecordContent = preparedRecord.existingRecord;

  const branchState = await reconcileApprovalBranch(
    git,
    root,
    remote.name,
    baseBranch,
    recordMatches,
    bundleMode,
  );
  if (!branchState.ok) return branchState;
  const { warnings } = branchState;
  if (branchState.status === "already-approved") {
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

  if (
    branchState.reusedPendingBranch &&
    branchState.changedPaths.some((path) => APPROVAL_TARGET_PATHS.has(path))
  ) {
    const recomputed = await prepareApprovalRecord(fs, git, root, {
      allowLocalChanges: false,
      changedPaths: new Set<string>(),
    });
    if (!recomputed.ok) {
      const problems: string[] = [];
      const switchBackError = await returnToBaseBranch(git, root, baseBranch);
      if (switchBackError !== null) {
        problems.push(`returning to ${baseBranch} failed: ${switchBackError}`);
      } else if (branchState.createdLocalApprovalBranch) {
        try {
          await git.deleteLocalBranch(root, APPROVAL_BRANCH);
        } catch (error) {
          problems.push(`deleting local ${APPROVAL_BRANCH} failed: ${errorDetail(error)}`);
        }
      }
      return {
        ok: false,
        message:
          recomputed.message +
          (problems.length === 0 ? "" : ` Cleanup issues: ${problems.join("; ")}.`),
      };
    }
    record = recomputed.record;
    serialized = recomputed.serialized;
  }

  const rollback = async (): Promise<string> =>
    bundleMode
      ? rollbackBundledApproval(fs, git, {
          root,
          baseBranch,
          recordPath,
          snapshots,
          baseRecordContent,
          deleteBranch: branchState.createdLocalApprovalBranch,
        })
      : "";

  const branchCommit = await commitApprovalOnBranch(fs, git, {
    root,
    baseBranch,
    recordPath,
    serialized,
    createdLocalApprovalBranch: branchState.createdLocalApprovalBranch,
    bundleMode,
    bundledPaths: allowlistedChanges.map((change) => change.path),
  });
  if (!branchCommit.ok) {
    if (bundleMode) {
      const rollbackProblems = await rollback();
      return { ok: false, message: branchCommit.message + rollbackProblems };
    }
    return branchCommit;
  }

  const submitted = await submitAndMergeApprovalPr(fs, git, github, {
    root,
    remoteName: remote.name,
    repository,
    baseBranch,
    recordPath,
    serialized,
    committed: branchCommit.committed,
    headSha: branchCommit.headSha,
    bundleMode,
  });
  if (!submitted.ok) {
    if (bundleMode && !submitted.pushed) {
      const rollbackProblems = await rollback();
      return { ok: false, message: submitted.message + rollbackProblems };
    }
    return submitted;
  }

  await cleanupMergedApprovalBranches(git, root, remote.name, warnings);

  return {
    ok: true,
    root,
    baseBranch,
    remote: remote.name,
    recordPath: APPROVAL_FILE,
    branch: APPROVAL_BRANCH,
    committed: branchCommit.committed,
    prUrl: submitted.prUrl,
    merged: true,
    warnings,
    files: record.files,
  };
}

async function inspectLandedApproval(
  fs: FsPort,
  git: GitPort,
  root: string,
  baseBranch: string,
  recordPath: string,
  serialized: string,
): Promise<string | null> {
  try {
    const landedKind = await fs.entryKind(recordPath);
    if (landedKind !== "file") {
      return `${APPROVAL_FILE} is not a regular file on ${baseBranch} (found ${landedKind})`;
    }
    if (normalizeLineEndings(await fs.readFile(recordPath)) !== serialized) {
      return `${APPROVAL_FILE} on ${baseBranch} does not match the recorded approval`;
    }
    if (!(await git.isFileCommittedClean(root, APPROVAL_FILE))) {
      return `${APPROVAL_FILE} on ${baseBranch} is not committed clean`;
    }
    const contents = {} as Record<ApprovalTarget, string>;
    for (const target of APPROVAL_TARGETS) {
      const loadedTarget = await readOptionalFile(
        fs,
        root,
        target,
        "Cannot verify landed approval",
      );
      if (!loadedTarget.ok) {
        return loadedTarget.message;
      }
      if (loadedTarget.content === null) {
        return `${target} is missing on ${baseBranch}`;
      }
      if (!(await git.isFileCommittedClean(root, target))) {
        return `${target} on ${baseBranch} is not committed clean`;
      }
      contents[target] = loadedTarget.content;
    }
    if (serializeApprovalRecord(createApprovalRecord(contents)) !== serialized) {
      return `${APPROVAL_FILE} on ${baseBranch} does not match the current target files (stale approval)`;
    }
    return null;
  } catch (error) {
    return `checking ${APPROVAL_FILE} on ${baseBranch} failed: ${errorDetail(error)}`;
  }
}

type PendingBranchInspection =
  { ok: true; changedPaths: string[] } | { ok: false; message: string };

async function inspectPendingApprovalBranch(
  git: GitPort,
  root: string,
  baseHead: string,
  headSha: string,
  label: string,
): Promise<PendingBranchInspection> {
  let paths: string[];
  try {
    paths = await git.getChangedPaths(root, baseHead, headSha);
  } catch (error) {
    return {
      ok: false,
      message: `Cannot inspect pending ${label} before merging: ${errorDetail(error)}`,
    };
  }
  const validation = validatePendingApprovalPaths(paths);
  if (!validation.ok) {
    if (validation.reason === "empty") {
      return {
        ok: false,
        message: `Refusing to merge pending ${label}: it does not change any allowlisted path or ${APPROVAL_FILE}. Delete the pending approval branch and re-run /loomcode:approve.`,
      };
    }
    return {
      ok: false,
      message: `Refusing to merge pending ${label}: it contains changes outside the approval allowlist (${validation.paths.join(", ")}). Delete the pending approval branch or restore it to allowlisted changes and ${APPROVAL_FILE}, then re-run /loomcode:approve.`,
    };
  }
  return { ok: true, changedPaths: paths };
}

async function restoreLocalBranch(
  git: GitPort,
  root: string,
  branch: string,
  sha: string,
): Promise<string | null> {
  try {
    await git.createLocalBranch(root, branch, sha);
    return null;
  } catch (error) {
    return errorDetail(error);
  }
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
