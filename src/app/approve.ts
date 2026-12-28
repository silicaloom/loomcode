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
import { isGitHubRemoteUrl } from "../core/github-remote.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort, GitRemote } from "../ports/git.ts";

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
  remote: string;
  recordPath: string;
  committed: boolean;
  pushed: boolean;
  files: Record<ApprovalTarget, string>;
}

export type ApproveResult = ApproveSuccess | ApprovalFailure;

const CONFIG_FILE = "loomcode.config.json";
const RELEASE_BRANCH = /^release\/v\d+\.\d+\.\d+$/;
const APPROVAL_COMMIT_MESSAGE = "chore: record LoomCode approval";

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

function selectGitHubRemote(
  remotes: GitRemote[],
): { ok: true; remote: GitRemote } | { ok: false; message: string } {
  const githubRemotes = remotes.filter(
    (remote) =>
      remote.fetchUrls.length > 0 &&
      remote.pushUrls.length > 0 &&
      remote.fetchUrls.every(isGitHubRemoteUrl) &&
      remote.pushUrls.every(isGitHubRemoteUrl),
  );
  if (githubRemotes.length === 0) {
    return {
      ok: false,
      message:
        "No GitHub remote found with GitHub fetch and push URLs. LoomCode requires a GitHub remote to push approval.",
    };
  }
  if (githubRemotes.length > 1) {
    const names = githubRemotes
      .map((remote) => remote.name)
      .sort()
      .join(", ");
    return {
      ok: false,
      message: `Multiple GitHub remotes found (${names}); cannot determine where to push approval.`,
    };
  }
  return { ok: true, remote: githubRemotes[0] as GitRemote };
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
  const changed = existing === null || normalizeLineEndings(existing) !== serialized;
  let committed = false;

  if (changed) {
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
    await git.pushBranch(root, remote.name, baseBranch);
  } catch (error) {
    const prefix = committed
      ? `Approval was committed locally but pushing to ${remote.name}/${baseBranch} failed`
      : `Failed to push approval record to ${remote.name}/${baseBranch}`;
    return {
      ok: false,
      message: `${prefix}: ${errorDetail(error)}. Re-run /loomcode:approve to retry the push.`,
    };
  }

  return {
    ok: true,
    root,
    baseBranch,
    remote: remote.name,
    recordPath: APPROVAL_FILE,
    committed,
    pushed: true,
    files: record.files,
  };
}
