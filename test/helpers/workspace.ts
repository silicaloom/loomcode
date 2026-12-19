import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { loadCoreModule } from "./fixtures.ts";

export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch?: string;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

export interface GitTagInfo {
  name: string;
  commitSha: string;
  annotated: boolean;
  message?: string;
}

export interface GitPushResult {
  ref: string;
  remote: string;
  sha: string;
  attempts: number;
  reconciled: boolean;
}

export interface GitLsRemoteEntry {
  sha: string;
  ref: string;
}

export interface GitPortLike {
  run(
    args: string[],
    options?: {
      cwd?: string;
      input?: string;
      env?: Record<string, string>;
      allowExitCodes?: number[];
    },
  ): Promise<GitResult>;
  init(repoDir: string, options?: { bare?: boolean; initialBranch?: string }): Promise<void>;
  add(repoDir: string, paths: string[]): Promise<void>;
  commit(repoDir: string, message: string): Promise<string>;
  revParse(repoDir: string, ref: string): Promise<string>;
  branch(
    repoDir: string,
    name: string,
    options?: { startPoint?: string; checkout?: boolean },
  ): Promise<void>;
  branchDelete(
    repoDir: string,
    name: string,
    options?: { force?: boolean; missingOk?: boolean },
  ): Promise<boolean>;
  remoteBranchDelete(
    repoDir: string,
    branch: string,
    options?: { remote?: string; missingOk?: boolean },
  ): Promise<boolean>;
  checkout(repoDir: string, ref: string, options?: { detach?: boolean }): Promise<void>;
  merge(
    repoDir: string,
    ref: string,
    options?: { noFf?: boolean; message?: string },
  ): Promise<string>;
  mergeBase(repoDir: string, a: string, b: string): Promise<string>;
  isAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean>;
  log(
    repoDir: string,
    options?: { range?: string; maxCount?: number; format?: string; paths?: string[] },
  ): Promise<string[]>;
  diff(
    repoDir: string,
    options?: {
      from?: string;
      to?: string;
      paths?: string[];
      nameOnly?: boolean;
      cached?: boolean;
    },
  ): Promise<string>;
  status(repoDir: string, options?: { porcelain?: boolean }): Promise<string>;
  worktreeAdd(
    repoDir: string,
    worktreePath: string,
    options?: { branch?: string; createBranch?: boolean; detach?: boolean; startPoint?: string },
  ): Promise<void>;
  worktreeRemove(
    repoDir: string,
    worktreePath: string,
    options?: { force?: boolean },
  ): Promise<void>;
  worktreeList(repoDir: string): Promise<WorktreeInfo[]>;
  tagCreate(
    repoDir: string,
    name: string,
    options?: { message?: string; target?: string },
  ): Promise<string>;
  tagRead(repoDir: string, name: string): Promise<GitTagInfo>;
  tagList(repoDir: string): Promise<string[]>;
  fetch(
    repoDir: string,
    options?: { remote?: string; refspecs?: string[]; prune?: boolean; tags?: boolean },
  ): Promise<{ stdout: string; stderr: string }>;
  push(
    repoDir: string,
    ref: string,
    options?: { remote?: string; force?: false; maxAttempts?: number },
  ): Promise<GitPushResult>;
  lsRemote(
    repoDir: string,
    pattern?: string,
    options?: { remote?: string; headsOnly?: boolean; tagsOnly?: boolean },
  ): Promise<GitLsRemoteEntry[]>;
  subjectTreeSha(repoDir: string, commit: string): Promise<string>;
  candidateTreeSha(repoDir: string, commit: string, version: string): Promise<string>;
}

export interface GitCliAdapterConstructor {
  new (options?: { gitBinary?: string; pushRetryDelayMs?: number }): GitPortLike;
}

export interface GitCliModule {
  GitCliAdapter: GitCliAdapterConstructor;
}

export interface ArtifactsModule {
  isEvidencePath(path: string): boolean;
  isReleaseNotesPath(path: string, version: string): boolean;
  releaseNotesPath(version: string): string;
  contentSha256(content: string | Uint8Array): string;
}

export interface TreeShaGit {
  subjectTreeSha(repoDir: string, commit: string): Promise<string>;
  candidateTreeSha(repoDir: string, commit: string, version: string): Promise<string>;
}

export interface BindingModule {
  filterPathsForSubjectTree(paths: string[]): string[];
  filterPathsForCandidateTree(paths: string[], version: string): string[];
  computeSubjectTreeSha(git: TreeShaGit, repoDir: string, commit: string): Promise<string>;
  computeCandidateTreeSha(
    git: TreeShaGit,
    repoDir: string,
    commit: string,
    version: string,
  ): Promise<string>;
}

export interface WorkspaceStoreLike {
  readonly root: string;
  writeFile(relativePath: string, content: string | Uint8Array): Promise<string>;
  readFile(relativePath: string): Promise<string>;
  deleteFile(relativePath: string): Promise<void>;
  exists(relativePath: string): Promise<boolean>;
  ensureDir(relativePath: string): Promise<string>;
  listEvidence(): Promise<string[]>;
  resolvePath(relativePath: string): Promise<string>;
  stage(git: GitPortLike, relativePaths: string[]): Promise<void>;
}

export interface WorkspaceStoreConstructor {
  new (options: { root: string; allowedPrefixes?: string[] }): WorkspaceStoreLike;
}

export interface PreparedWorktree {
  path: string;
  branch?: string;
  headSha: string;
  readOnly: boolean;
  detached: boolean;
  role: "document" | "author" | "reviewer";
}

export interface WorktreeWorkspaceLike {
  prepare(options: {
    repoRoot: string;
    worktreeRoot: string;
    taskId: string;
    slug: string;
    role: "document" | "author" | "reviewer";
    releaseBranch?: string;
    commit?: string;
    name?: string;
  }): Promise<PreparedWorktree>;
  cleanup(options: {
    repoRoot: string;
    worktreeRoot: string;
    worktreePath: string;
    force?: boolean;
  }): Promise<void>;
}

export interface WorkspaceWorktreesConstructor {
  new (git: GitPortLike): WorktreeWorkspaceLike;
}

export interface FsWorkspaceModule {
  FsWorkspaceStore: WorkspaceStoreConstructor;
  WorkspaceWorktrees: WorkspaceWorktreesConstructor;
}

export interface WorkspaceModules {
  artifacts: ArtifactsModule;
  binding: BindingModule;
  gitCli: GitCliModule;
  fsWorkspace: FsWorkspaceModule;
  gitPort: Record<string, unknown>;
  workspacePort: Record<string, unknown>;
}

export async function loadWorkspaceModules(): Promise<WorkspaceModules> {
  const [artifacts, binding, gitCli, fsWorkspace, gitPort, workspacePort] = await Promise.all([
    loadCoreModule<ArtifactsModule>("src/core/artifacts.ts"),
    loadCoreModule<BindingModule>("src/core/binding.ts"),
    loadCoreModule<GitCliModule>("src/adapters/git-cli.ts"),
    loadCoreModule<FsWorkspaceModule>("src/adapters/fs-workspace.ts"),
    loadCoreModule<Record<string, unknown>>("src/ports/git.ts"),
    loadCoreModule<Record<string, unknown>>("src/ports/workspace.ts"),
  ]);
  return { artifacts, binding, gitCli, fsWorkspace, gitPort, workspacePort };
}

export async function forceWritableTree(target: string): Promise<void> {
  let info;
  try {
    info = await lstat(target);
  } catch {
    return;
  }
  if (info.isSymbolicLink()) {
    return;
  }
  if (info.isDirectory()) {
    await chmod(target, 0o755).catch(() => undefined);
    const entries = await readdir(target).catch(() => []);
    for (const entry of entries) {
      await forceWritableTree(join(target, entry));
    }
  } else {
    await chmod(target, 0o644).catch(() => undefined);
  }
}

export async function makeTempDir(
  t: { after(fn: () => unknown): void },
  prefix = "loomcode-task-003-",
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const realDir = await realpath(dir);
  t.after(async () => {
    await forceWritableTree(realDir);
    await rm(realDir, { recursive: true, force: true });
  });
  return realDir;
}

export async function execGit(
  cwd: string | undefined,
  args: string[],
  options: { input?: string } = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        maxBuffer: 16 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException & { code?: unknown }).code;
          reject(
            new Error(`git ${args.join(" ")} failed (${String(code)}): ${stderr || error.message}`),
          );
          return;
        }
        resolve({ stdout, stderr, exitCode: 0 });
      },
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input, "utf8");
    }
  });
}

export async function writeRepoFile(
  root: string,
  relativePath: string,
  content: string,
): Promise<void> {
  const fullPath = join(root, relativePath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
}

export async function initRepo(
  adapter: GitPortLike,
  repoDir: string,
  options: { initialBranch?: string; bare?: boolean; identity?: boolean } = {},
): Promise<void> {
  await adapter.init(repoDir, {
    initialBranch: options.initialBranch ?? "main",
    bare: options.bare ?? false,
  });
  if (!options.bare && options.identity !== false) {
    await adapter.run(["config", "user.name", "Loom Test"], { cwd: repoDir });
    await adapter.run(["config", "user.email", "loom@example.com"], { cwd: repoDir });
  }
}

export async function setUpRepo(
  t: { after(fn: () => unknown): void },
  GitCliAdapter: GitCliAdapterConstructor,
  options: { withRemote?: boolean } = {},
): Promise<{ baseDir: string; repoDir: string; remoteDir?: string; adapter: GitPortLike }> {
  const baseDir = await makeTempDir(t);
  const repoDir = join(baseDir, "repo");
  await mkdir(repoDir, { recursive: true });
  const adapter = new GitCliAdapter({ pushRetryDelayMs: 1 });
  await initRepo(adapter, repoDir);
  let remoteDir: string | undefined;
  if (options.withRemote ?? true) {
    remoteDir = join(baseDir, "remote.git");
    await adapter.init(remoteDir, { bare: true, initialBranch: "main" });
    await adapter.run(["remote", "add", "origin", remoteDir], { cwd: repoDir });
  }
  return { baseDir, repoDir, remoteDir, adapter };
}

export async function createInitialCommit(
  adapter: GitPortLike,
  repoDir: string,
  files: Record<string, string> = { "README.md": "baseline\n" },
): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await writeRepoFile(repoDir, path, content);
  }
  await adapter.add(repoDir, Object.keys(files));
  return adapter.commit(repoDir, "initial commit");
}

export function assertGitError(error: unknown, message?: RegExp): true {
  const failure = error as { code?: string; message: string; path?: string; nextAction?: string };
  assert.equal(failure.code, "GIT_FAILED");
  assert.ok(failure.path && failure.path.length > 0);
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  if (message) {
    assert.match(failure.message, message);
  }
  return true;
}

export function assertWorkspaceError(
  error: unknown,
  code: string | RegExp,
  message?: RegExp,
): true {
  const failure = error as { code?: string; message: string; path?: string; nextAction?: string };
  if (typeof code === "string") {
    assert.equal(failure.code, code);
  } else {
    assert.match(failure.code ?? "", code);
  }
  assert.ok(failure.path && failure.path.length > 0);
  assert.ok(failure.nextAction && failure.nextAction.length > 0);
  if (message) {
    assert.match(failure.message, message);
  }
  return true;
}
