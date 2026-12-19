import type { GitPort } from "./git.ts";

export interface WorkspaceStore {
  readonly root: string;
  writeFile(relativePath: string, content: string | Uint8Array): Promise<string>;
  readFile(relativePath: string): Promise<string>;
  deleteFile(relativePath: string): Promise<void>;
  exists(relativePath: string): Promise<boolean>;
  ensureDir(relativePath: string): Promise<string>;
  listEvidence(): Promise<string[]>;
  resolvePath(relativePath: string): Promise<string>;
  stage(git: GitPort, relativePaths: string[]): Promise<void>;
}

export interface FsWorkspaceStoreOptions {
  root: string;
  allowedPrefixes?: string[];
}

export type WorkspaceRole = "document" | "author" | "reviewer";

export interface PrepareWorktreeOptions {
  repoRoot: string;
  worktreeRoot: string;
  taskId: string;
  slug: string;
  role: WorkspaceRole;
  releaseBranch?: string;
  commit?: string;
  name?: string;
}

export interface PreparedWorktree {
  path: string;
  branch?: string;
  headSha: string;
  readOnly: boolean;
  detached: boolean;
  role: WorkspaceRole;
}

export interface CleanupWorktreeOptions {
  repoRoot: string;
  worktreeRoot: string;
  worktreePath: string;
  force?: boolean;
}

export interface WorktreeWorkspace {
  prepare(options: PrepareWorktreeOptions): Promise<PreparedWorktree>;
  cleanup(options: CleanupWorktreeOptions): Promise<void>;
}
