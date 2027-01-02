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
import { findActiveReleaseBranch } from "../core/version.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitHubPort, PullRequestRef } from "../ports/github.ts";
import type { GitPort, GitRemote } from "../ports/git.ts";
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

  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return {
      ok: false,
      message: `Cannot check working tree status: ${errorDetail(error)}`,
    };
  }
  if (!clean) {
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

  return { ok: true, root, remote, repository, baseBranch };
}

interface PreparedApprovalRecord {
  ok: true;
  record: ApprovalRecord;
  serialized: string;
  recordPath: string;
  recordMatches: boolean;
}

async function prepareApprovalRecord(
  fs: FsPort,
  git: GitPort,
  root: string,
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
  return { ok: true, record, serialized, recordPath, recordMatches };
}

type ReconciledApprovalBranch =
  | { ok: true; status: "already-approved"; warnings: string[] }
  | { ok: true; status: "ready"; createdLocalApprovalBranch: boolean; warnings: string[] };

async function reconcileApprovalBranch(
  git: GitPort,
  root: string,
  remoteName: string,
  baseBranch: string,
  recordMatches: boolean,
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

  if (recordMatches && pendingLocalBranch === null && pendingRemoteBranch === null) {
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
): Promise<{ ok: true; createdLocalApprovalBranch: boolean } | ApprovalFailure> {
  let createdLocalApprovalBranch = false;
  try {
    if (pendingLocalBranch !== null && pendingRemoteBranch !== null) {
      if (pendingLocalBranch === pendingRemoteBranch) {
        const invalid = await inspectPendingApprovalBranch(
          git,
          root,
          baseHead,
          pendingLocalBranch,
          `local branch '${APPROVAL_BRANCH}'`,
        );
        if (invalid !== null) return { ok: false, message: invalid };
        await git.switchBranch(root, APPROVAL_BRANCH);
      } else if (await git.isAncestor(root, pendingLocalBranch, pendingRemoteBranch)) {
        const invalid = await inspectPendingApprovalBranch(
          git,
          root,
          baseHead,
          pendingRemoteBranch,
          `remote branch '${remoteName}/${APPROVAL_BRANCH}'`,
        );
        if (invalid !== null) return { ok: false, message: invalid };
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
      } else if (await git.isAncestor(root, pendingRemoteBranch, pendingLocalBranch)) {
        const invalid = await inspectPendingApprovalBranch(
          git,
          root,
          baseHead,
          pendingLocalBranch,
          `local branch '${APPROVAL_BRANCH}'`,
        );
        if (invalid !== null) return { ok: false, message: invalid };
        await git.switchBranch(root, APPROVAL_BRANCH);
      } else {
        return {
          ok: false,
          message:
            `Local branch '${APPROVAL_BRANCH}' and remote branch '${remoteName}/${APPROVAL_BRANCH}' have diverged; ` +
            "delete one of them and re-run /loomcode:approve.",
        };
      }
    } else if (pendingLocalBranch !== null) {
      const invalid = await inspectPendingApprovalBranch(
        git,
        root,
        baseHead,
        pendingLocalBranch,
        `local branch '${APPROVAL_BRANCH}'`,
      );
      if (invalid !== null) return { ok: false, message: invalid };
      await git.switchBranch(root, APPROVAL_BRANCH);
    } else if (pendingRemoteBranch !== null) {
      const invalid = await inspectPendingApprovalBranch(
        git,
        root,
        baseHead,
        pendingRemoteBranch,
        `remote branch '${remoteName}/${APPROVAL_BRANCH}'`,
      );
      if (invalid !== null) return { ok: false, message: invalid };
      await git.createAndSwitchBranch(
        root,
        APPROVAL_BRANCH,
        `refs/remotes/${remoteName}/${APPROVAL_BRANCH}`,
      );
      createdLocalApprovalBranch = true;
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
  return { ok: true, createdLocalApprovalBranch };
}

interface CommitApprovalInput {
  root: string;
  baseBranch: string;
  recordPath: string;
  serialized: string;
  createdLocalApprovalBranch: boolean;
}

async function commitApprovalOnBranch(
  fs: FsPort,
  git: GitPort,
  input: CommitApprovalInput,
): Promise<{ ok: true; committed: boolean; headSha: string } | ApprovalFailure> {
  const { root, baseBranch, recordPath, serialized, createdLocalApprovalBranch } = input;
  let branchExisting: string | null = null;
  let wroteBranchRecord = false;
  let committed = false;
  let headSha: string | null;

  const cleanupAfterBranchFailure = async (): Promise<string> => {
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
}

async function submitAndMergeApprovalPr(
  fs: FsPort,
  git: GitPort,
  github: GitHubPort,
  input: SubmitApprovalPrInput,
): Promise<{ ok: true; prUrl: string } | ApprovalFailure> {
  const { root, remoteName, repository, baseBranch, recordPath, serialized, committed, headSha } =
    input;
  try {
    await git.pushBranch(root, remoteName, APPROVAL_BRANCH);
  } catch (error) {
    const prefix = committed
      ? `Approval was committed locally on ${APPROVAL_BRANCH} but pushing it to ${remoteName} failed`
      : `Failed to push approval branch ${APPROVAL_BRANCH} to ${remoteName}`;
    return {
      ok: false,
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
        message: `Approval branch ${APPROVAL_BRANCH} was pushed but opening a pull request failed: ${errorDetail(error)}. Re-run /loomcode:approve to retry.`,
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
      message: `Approval pull request ${pullRequest.url} was not merged: ${errorDetail(error)}. Merge it or resolve the branch protection issue, then re-run /loomcode:approve to retry.`,
    };
  }

  try {
    await git.fetchRemote(root, remoteName);
  } catch (error) {
    return {
      ok: false,
      message: `Approval pull request ${pullRequest.url} was merged, but fetching ${remoteName} failed: ${errorDetail(error)}. Re-run /loomcode:approve to sync ${baseBranch}.`,
    };
  }
  try {
    await git.syncBranchFromRemote(root, remoteName, baseBranch);
  } catch (error) {
    return {
      ok: false,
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

export async function approveProject(deps: ApproveDeps, cwd: string): Promise<ApproveResult> {
  const { fs, git, github } = deps;

  const base = await resolveApprovalBase(git, cwd);
  if (!base.ok) return base;
  const { root, remote, repository, baseBranch } = base;

  const preparedRecord = await prepareApprovalRecord(fs, git, root);
  if (!preparedRecord.ok) return preparedRecord;
  const { record, serialized, recordPath, recordMatches } = preparedRecord;

  const branchState = await reconcileApprovalBranch(
    git,
    root,
    remote.name,
    baseBranch,
    recordMatches,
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

  const branchCommit = await commitApprovalOnBranch(fs, git, {
    root,
    baseBranch,
    recordPath,
    serialized,
    createdLocalApprovalBranch: branchState.createdLocalApprovalBranch,
  });
  if (!branchCommit.ok) return branchCommit;

  const submitted = await submitAndMergeApprovalPr(fs, git, github, {
    root,
    remoteName: remote.name,
    repository,
    baseBranch,
    recordPath,
    serialized,
    committed: branchCommit.committed,
    headSha: branchCommit.headSha,
  });
  if (!submitted.ok) return submitted;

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

async function inspectPendingApprovalBranch(
  git: GitPort,
  root: string,
  baseHead: string,
  headSha: string,
  label: string,
): Promise<string | null> {
  let paths: string[];
  try {
    paths = await git.getChangedPaths(root, baseHead, headSha);
  } catch (error) {
    return `Cannot inspect pending ${label} before merging: ${errorDetail(error)}`;
  }
  const unexpected = paths.filter((path) => path !== APPROVAL_FILE).sort();
  if (unexpected.length > 0) {
    return `Refusing to merge pending ${label}: it contains changes outside ${APPROVAL_FILE} (${unexpected.join(", ")}). Delete the pending approval branch or restore it to only ${APPROVAL_FILE}, then re-run /loomcode:approve.`;
  }
  if (!paths.includes(APPROVAL_FILE)) {
    return `Refusing to merge pending ${label}: it does not change ${APPROVAL_FILE}. Delete the pending approval branch and re-run /loomcode:approve.`;
  }
  return null;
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
