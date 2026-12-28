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
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";

export interface ApproveDeps {
  fs: FsPort;
  git: GitPort;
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
  recordPath: string;
  committed: boolean;
  pushed: boolean;
  files: Record<ApprovalTarget, string>;
}

export type ApproveResult = ApproveSuccess | ApprovalFailure;

const CONFIG_FILE = "loomcode.config.json";
const RELEASE_BRANCH = /^release\/v\d+\.\d+\.\d+$/;
const DEFAULT_REMOTE = "origin";
const APPROVAL_COMMIT_MESSAGE = "chore: record LoomCode approval";

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readApprovalRecord(
  fs: FsPort,
  root: string,
): Promise<{ ok: true; record: ApprovalRecord | null } | { ok: false; message: string }> {
  const path = `${root}/${APPROVAL_FILE}`;
  if (!(await fs.exists(path))) {
    return { ok: true, record: null };
  }
  const parsed = parseApprovalRecord(await fs.readFile(path));
  if (!parsed.ok) {
    return { ok: false, message: `Invalid ${APPROVAL_FILE}: ${parsed.error}` };
  }
  return { ok: true, record: parsed.record };
}

export async function checkApproval(deps: ApproveDeps, cwd: string): Promise<ApprovalCheckResult> {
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

  const contents = {} as Record<ApprovalTarget, string | null>;
  for (const target of APPROVAL_TARGETS) {
    const path = `${root}/${target}`;
    contents[target] = (await fs.exists(path)) ? await fs.readFile(path) : null;
  }
  const state = deriveApprovalState(loaded.record, contents);
  return { ok: true, root, status: state.status, drifted: state.drifted, files: state.files };
}

export async function approveProject(deps: ApproveDeps, cwd: string): Promise<ApproveResult> {
  const { fs, git } = deps;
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

  const branchNames = await git.getBranchNames(root);
  const releaseBranches = [
    ...new Set(branchNames.filter((name) => RELEASE_BRANCH.test(name))),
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

  const contents = {} as Record<ApprovalTarget, string>;
  for (const target of APPROVAL_TARGETS) {
    const path = `${root}/${target}`;
    if (!(await fs.exists(path))) {
      return { ok: false, message: `Cannot approve: missing required file ${target}.` };
    }
    contents[target] = await fs.readFile(path);
  }

  const parsedConfig = parseConfig(contents[CONFIG_FILE]);
  if (!parsedConfig.ok) {
    return { ok: false, message: `Cannot approve invalid ${CONFIG_FILE}: ${parsedConfig.error}` };
  }

  const record = createApprovalRecord(contents);
  const serialized = serializeApprovalRecord(record);
  const recordPath = `${root}/${APPROVAL_FILE}`;
  const existing = (await fs.exists(recordPath)) ? await fs.readFile(recordPath) : null;
  let committed = false;

  if (existing !== serialized) {
    await fs.writeFile(recordPath, serialized);
    try {
      await git.commitFile(root, APPROVAL_FILE, APPROVAL_COMMIT_MESSAGE);
      committed = true;
    } catch (error) {
      if (existing === null) {
        await fs.remove(recordPath);
      } else {
        await fs.writeFile(recordPath, existing);
      }
      return {
        ok: false,
        message: `Failed to commit ${APPROVAL_FILE}: ${errorDetail(error)}`,
      };
    }
  }

  try {
    await git.pushBranch(root, DEFAULT_REMOTE, baseBranch);
  } catch (error) {
    const prefix = committed
      ? `Approval was committed locally but pushing to ${DEFAULT_REMOTE}/${baseBranch} failed`
      : `Failed to push approval record to ${DEFAULT_REMOTE}/${baseBranch}`;
    return {
      ok: false,
      message: `${prefix}: ${errorDetail(error)}. Re-run /loomcode:approve to retry the push.`,
    };
  }

  return {
    ok: true,
    root,
    baseBranch,
    recordPath: APPROVAL_FILE,
    committed,
    pushed: true,
    files: record.files,
  };
}
