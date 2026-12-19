import { randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import type { Dirent } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { WorkspaceError } from "../core/errors.ts";
import type { GitPort } from "../ports/git.ts";
import type {
  CleanupWorktreeOptions,
  FsWorkspaceStoreOptions,
  PrepareWorktreeOptions,
  PreparedWorktree,
  WorkspaceRole,
  WorkspaceStore,
  WorktreeWorkspace,
} from "../ports/workspace.ts";

const TASK_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

function workspaceError(
  code: string,
  message: string,
  path: string,
  nextAction: string,
  context?: Record<string, unknown>,
): WorkspaceError {
  return new WorkspaceError(message, { code, path, nextAction, context });
}

function normalizeAllowedPrefixes(prefixes: string[] | undefined): string[] {
  const raw = prefixes ?? [".loom/"];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw workspaceError(
      "WORKSPACE_INVALID",
      "allowedPrefixes must be a non-empty array of relative path prefixes",
      "workspace.allowedPrefixes",
      "Configure at least one relative workspace path prefix such as .loom/.",
    );
  }
  const normalized: string[] = [];
  for (const prefix of raw) {
    if (
      typeof prefix !== "string" ||
      prefix.trim().length === 0 ||
      prefix.includes("\\") ||
      prefix.includes("\0") ||
      isAbsolute(prefix) ||
      prefix === "." ||
      prefix.startsWith("./") ||
      prefix.split("/").includes("..")
    ) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        `Invalid allowed workspace prefix: ${String(prefix)}`,
        "workspace.allowedPrefixes",
        "Use relative lowercase path prefixes without traversal or absolute components.",
      );
    }
    const withSlash = prefix.endsWith("/") ? prefix : `${prefix}/`;
    if (withSlash === "/") {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "Invalid allowed workspace prefix",
        "workspace.allowedPrefixes",
        "Use a relative prefix inside the worktree.",
      );
    }
    normalized.push(withSlash);
  }
  return normalized;
}

function validateTaskSegment(value: unknown, field: string): string {
  if (typeof value !== "string" || !TASK_SEGMENT_PATTERN.test(value)) {
    throw workspaceError(
      "WORKSPACE_INVALID",
      `${field} must match ^[a-z0-9][a-z0-9-]{0,63}$`,
      `workspace.${field}`,
      "Use lowercase task identifiers and slugs containing only letters, digits, and hyphens.",
    );
  }
  return value;
}

function validateRefValue(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.startsWith("-") ||
    /[\s~^:?*[\]\\]/.test(value) ||
    value.includes("..") ||
    value.includes("@{") ||
    value.endsWith(".") ||
    value.endsWith("/") ||
    value.endsWith(".lock")
  ) {
    throw workspaceError(
      "WORKSPACE_INVALID",
      `${field} must be a valid Git ref or commit`,
      `workspace.${field}`,
      "Pass a valid branch name or commit SHA to the workspace operation.",
    );
  }
  return value;
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

function isPathInsideOrEqual(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export class FsWorkspaceStore implements WorkspaceStore {
  readonly root: string;
  readonly #configuredRoot: string;
  readonly #allowedPrefixes: string[];

  constructor(options: FsWorkspaceStoreOptions) {
    if (typeof options !== "object" || options === null) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "Workspace store options are required",
        "workspace.root",
        "Provide a root directory and optional allowed prefixes.",
      );
    }
    if (typeof options.root !== "string" || options.root.trim().length === 0) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "Workspace store root must be a non-empty path",
        "workspace.root",
        "Configure an absolute or relative worktree root path.",
      );
    }
    this.root = options.root;
    this.#configuredRoot = options.root;
    this.#allowedPrefixes = normalizeAllowedPrefixes(options.allowedPrefixes);
  }

  async writeFile(relativePath: string, content: string | Uint8Array): Promise<string> {
    const { rel, abs } = await this.#resolve(relativePath);
    const directory = dirname(abs);
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw workspaceError(
        "WORKSPACE_IO",
        `Unable to create parent directory for ${rel}`,
        "workspace.path",
        "Check workspace permissions and retry the write.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
    const tempPath = join(directory, `.${basename(abs)}.tmp-${randomBytes(8).toString("hex")}`);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tempPath, "wx", 0o600);
      await handle.writeFile(content);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tempPath, abs);
      try {
        const directoryHandle = await open(directory, "r");
        try {
          await directoryHandle.sync();
        } finally {
          await directoryHandle.close();
        }
      } catch {
        // Some filesystems do not support fsync on directories; the rename is still atomic.
      }
      return abs;
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
      await unlink(tempPath).catch(() => undefined);
      throw workspaceError(
        "WORKSPACE_IO",
        `Failed to write workspace file ${rel}`,
        rel,
        "Check workspace permissions and filesystem state, then retry the write.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  async readFile(relativePath: string): Promise<string> {
    const { rel, abs } = await this.#resolve(relativePath);
    try {
      return await readFile(abs, "utf8");
    } catch (error) {
      if (isMissing(error)) {
        throw workspaceError(
          "WORKSPACE_NOT_FOUND",
          `Workspace file not found: ${rel}`,
          rel,
          "Check the workspace path and create the file before reading it.",
        );
      }
      throw workspaceError(
        "WORKSPACE_IO",
        `Failed to read workspace file ${rel}`,
        rel,
        "Check workspace permissions and retry the read.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  async deleteFile(relativePath: string): Promise<void> {
    const { rel, abs } = await this.#resolve(relativePath);
    try {
      await unlink(abs);
    } catch (error) {
      if (isMissing(error)) {
        throw workspaceError(
          "WORKSPACE_NOT_FOUND",
          `Workspace file not found: ${rel}`,
          rel,
          "Check the workspace path before deleting it.",
        );
      }
      throw workspaceError(
        "WORKSPACE_IO",
        `Failed to delete workspace file ${rel}`,
        rel,
        "Check workspace permissions and retry the delete.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  async exists(relativePath: string): Promise<boolean> {
    const { abs } = await this.#resolve(relativePath);
    try {
      await lstat(abs);
      return true;
    } catch (error) {
      if (isMissing(error)) {
        return false;
      }
      throw workspaceError(
        "WORKSPACE_IO",
        "Failed to inspect workspace path",
        "workspace.path",
        "Check workspace permissions and retry the operation.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  async ensureDir(relativePath: string): Promise<string> {
    const { rel, abs } = await this.#resolve(relativePath);
    try {
      await mkdir(abs, { recursive: true, mode: 0o700 });
      return abs;
    } catch (error) {
      throw workspaceError(
        "WORKSPACE_IO",
        `Failed to create workspace directory ${rel}`,
        rel,
        "Check workspace permissions and retry directory creation.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  async listEvidence(): Promise<string[]> {
    const evidence = await this.#resolve(".loom/evidence");
    const files: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (isMissing(error)) {
          return;
        }
        throw workspaceError(
          "WORKSPACE_IO",
          "Failed to list evidence directory",
          "workspace.path",
          "Check workspace permissions and retry listing evidence.",
          { cause: error instanceof Error ? error.message : String(error) },
        );
      }
      for (const entry of entries) {
        const fullPath = join(directory, entry.name);
        let info;
        try {
          info = await lstat(fullPath);
        } catch (error) {
          throw workspaceError(
            "WORKSPACE_IO",
            "Failed to inspect evidence entry",
            "workspace.path",
            "Check workspace permissions and retry listing evidence.",
            { cause: error instanceof Error ? error.message : String(error) },
          );
        }
        if (info.isSymbolicLink()) {
          throw workspaceError(
            "WORKSPACE_SYMLINK",
            `Evidence path is a symbolic link: ${entry.name}`,
            "workspace.path",
            "Remove symbolic links from the evidence directory.",
          );
        }
        if (info.isDirectory()) {
          await walk(fullPath);
        } else if (info.isFile()) {
          const relativeToEvidence = relative(evidence.abs, fullPath).split(sep).join("/");
          files.push(`.loom/evidence/${relativeToEvidence}`);
        }
      }
    };
    await walk(evidence.abs);
    return files.sort();
  }

  async resolvePath(relativePath: string): Promise<string> {
    return (await this.#resolve(relativePath)).abs;
  }

  async stage(git: GitPort, relativePaths: string[]): Promise<void> {
    if (!Array.isArray(relativePaths) || relativePaths.length === 0) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "stage requires a non-empty array of workspace paths",
        "workspace.stagePaths",
        "Provide one or more workspace-relative paths to stage.",
      );
    }
    const normalized: string[] = [];
    for (const relativePath of relativePaths) {
      const { rel } = await this.#resolve(relativePath);
      normalized.push(rel);
    }
    const realRoot = await realpath(this.#configuredRoot);
    await git.add(realRoot, normalized);
  }

  #validatePath(relativePath: string): string {
    if (
      typeof relativePath !== "string" ||
      relativePath.length === 0 ||
      relativePath.includes("\0") ||
      relativePath.includes("\\") ||
      isAbsolute(relativePath)
    ) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        `Invalid workspace path: ${String(relativePath)}`,
        "workspace.path",
        "Use a relative path inside the worktree without traversal or absolute components.",
      );
    }
    const segments = relativePath.split("/");
    if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        `Invalid workspace path: ${relativePath}`,
        "workspace.path",
        "Use a normalized relative path without empty, '.', or '..' segments.",
      );
    }
    const normalized = segments.join("/");
    const allowed = this.#allowedPrefixes.some((prefix) => normalized.startsWith(prefix));
    if (!allowed) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        `Workspace path is outside allowed prefixes: ${normalized}`,
        "workspace.path",
        "Write only to allowed workspace paths such as .loom/.",
      );
    }
    return normalized;
  }

  async #resolve(relativePath: string): Promise<{ rel: string; abs: string }> {
    const rel = this.#validatePath(relativePath);
    try {
      await mkdir(this.#configuredRoot, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw workspaceError(
        "WORKSPACE_IO",
        "Unable to create or access workspace root",
        "workspace.root",
        "Check workspace root permissions and retry.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
    let realRoot: string;
    try {
      realRoot = await realpath(this.#configuredRoot);
    } catch (error) {
      throw workspaceError(
        "WORKSPACE_IO",
        "Unable to resolve workspace root",
        "workspace.root",
        "Check workspace root permissions and retry.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
    const segments = rel.split("/");
    let current = realRoot;
    for (let index = 0; index < segments.length; index += 1) {
      current = join(current, segments[index]);
      let info;
      try {
        info = await lstat(current);
      } catch (error) {
        if (isMissing(error)) {
          break;
        }
        throw workspaceError(
          "WORKSPACE_IO",
          `Failed to inspect workspace path ${rel}`,
          "workspace.path",
          "Check workspace permissions and retry.",
          { cause: error instanceof Error ? error.message : String(error) },
        );
      }
      if (info.isSymbolicLink()) {
        throw workspaceError(
          "WORKSPACE_SYMLINK",
          `Workspace path traverses or targets a symbolic link: ${rel}`,
          "workspace.path",
          "Remove symbolic links from the workspace path and retry.",
          { relativePath: rel },
        );
      }
      if (index < segments.length - 1 && !info.isDirectory()) {
        throw workspaceError(
          "WORKSPACE_INVALID",
          `Workspace path component is not a directory: ${rel}`,
          "workspace.path",
          "Choose a path whose parent components are directories.",
          { relativePath: rel },
        );
      }
    }
    return { rel, abs: join(realRoot, ...segments) };
  }
}

export class WorkspaceWorktrees implements WorktreeWorkspace {
  readonly #git: GitPort;

  constructor(git: GitPort) {
    if (
      typeof git !== "object" ||
      git === null ||
      typeof git.worktreeAdd !== "function" ||
      typeof git.worktreeRemove !== "function" ||
      typeof git.revParse !== "function"
    ) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "WorkspaceWorktrees requires a GitPort implementation",
        "workspace.git",
        "Provide a GitPort with worktreeAdd, worktreeRemove, and revParse.",
      );
    }
    this.#git = git;
  }

  async prepare(options: PrepareWorktreeOptions): Promise<PreparedWorktree> {
    if (typeof options !== "object" || options === null) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "Worktree preparation options are required",
        "workspace.options",
        "Provide repository, worktree root, task, slug, and role options.",
      );
    }
    if (typeof options.repoRoot !== "string" || options.repoRoot.trim().length === 0) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "repoRoot must be a non-empty path",
        "workspace.repoRoot",
        "Provide the canonical repository path.",
      );
    }
    if (typeof options.worktreeRoot !== "string" || options.worktreeRoot.trim().length === 0) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "worktreeRoot must be a non-empty path",
        "workspace.worktreeRoot",
        "Configure a local worktree root outside the canonical repository.",
      );
    }
    const taskId = validateTaskSegment(options.taskId, "taskId");
    const slug = validateTaskSegment(options.slug, "slug");
    const role: WorkspaceRole = options.role;
    if (role !== "document" && role !== "author" && role !== "reviewer") {
      throw workspaceError(
        "WORKSPACE_INVALID",
        `Unsupported workspace role: ${String(role)}`,
        "workspace.role",
        "Use document, author, or reviewer role.",
      );
    }
    let branch: string | undefined;
    let commit: string | undefined;
    let releaseBranch: string | undefined;
    if (role === "reviewer") {
      commit = validateRefValue(options.commit, "commit");
    } else {
      releaseBranch = validateRefValue(options.releaseBranch, "releaseBranch");
      branch = `task/${taskId}-${slug}`;
    }
    const name =
      options.name === undefined
        ? role === "reviewer"
          ? `${taskId}-review`
          : taskId
        : validateTaskSegment(options.name, "name");

    const realRepoRoot = await this.#realDirectory(options.repoRoot, "repoRoot");
    const resolvedWorktreeRoot = await this.#resolvePotentialPath(options.worktreeRoot);
    if (isPathInsideOrEqual(realRepoRoot, resolvedWorktreeRoot)) {
      throw workspaceError(
        "WORKSPACE_ESCAPE",
        "worktreeRoot must be outside the canonical repository",
        "workspace.worktreeRoot",
        "Configure a worktree root outside the canonical checkout.",
      );
    }
    let worktreeRootInfo;
    try {
      worktreeRootInfo = await lstat(options.worktreeRoot);
    } catch (error) {
      if (!isMissing(error)) {
        throw workspaceError(
          "WORKSPACE_IO",
          "Unable to inspect worktree root",
          "workspace.worktreeRoot",
          "Check worktree root permissions and retry.",
          { cause: error instanceof Error ? error.message : String(error) },
        );
      }
      try {
        await mkdir(options.worktreeRoot, { recursive: true, mode: 0o700 });
      } catch (mkdirError) {
        throw workspaceError(
          "WORKSPACE_IO",
          "Unable to create worktree root",
          "workspace.worktreeRoot",
          "Check worktree root permissions and retry.",
          { cause: mkdirError instanceof Error ? mkdirError.message : String(mkdirError) },
        );
      }
      worktreeRootInfo = await lstat(options.worktreeRoot);
    }
    if (worktreeRootInfo.isSymbolicLink()) {
      throw workspaceError(
        "WORKSPACE_SYMLINK",
        "worktreeRoot must not be a symbolic link",
        "workspace.worktreeRoot",
        "Configure a real directory as the worktree root.",
      );
    }
    if (!worktreeRootInfo.isDirectory()) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "worktreeRoot must be a directory",
        "workspace.worktreeRoot",
        "Configure a directory as the worktree root.",
      );
    }
    const realWorktreeRoot = await this.#realDirectory(options.worktreeRoot, "worktreeRoot");
    if (isPathInsideOrEqual(realRepoRoot, realWorktreeRoot)) {
      throw workspaceError(
        "WORKSPACE_ESCAPE",
        "worktreeRoot must be outside the canonical repository",
        "workspace.worktreeRoot",
        "Configure a worktree root outside the canonical checkout.",
      );
    }
    const target = join(realWorktreeRoot, name);
    try {
      const targetInfo = await lstat(target);
      if (targetInfo.isSymbolicLink()) {
        throw workspaceError(
          "WORKSPACE_SYMLINK",
          "Worktree target must not be a symbolic link",
          "workspace.worktreePath",
          "Remove the symbolic link or choose a different worktree name.",
        );
      }
      throw workspaceError(
        "WORKSPACE_INVALID",
        `Worktree target already exists: ${name}`,
        "workspace.worktreePath",
        "Choose a different worktree name or clean up the existing worktree first.",
      );
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }

    if (role === "reviewer") {
      await this.#git.worktreeAdd(options.repoRoot, target, {
        detach: true,
        startPoint: commit,
      });
      await this.#setTreeWritable(target, false);
    } else {
      await this.#git.worktreeAdd(options.repoRoot, target, {
        branch,
        createBranch: true,
        startPoint: releaseBranch,
      });
    }
    const headSha = await this.#git.revParse(target, "HEAD");
    const prepared: PreparedWorktree = {
      path: target,
      headSha,
      readOnly: role === "reviewer",
      detached: role === "reviewer",
      role,
    };
    if (branch !== undefined) {
      prepared.branch = branch;
    }
    return prepared;
  }

  async cleanup(options: CleanupWorktreeOptions): Promise<void> {
    if (typeof options !== "object" || options === null) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "Worktree cleanup options are required",
        "workspace.options",
        "Provide repository, worktree root, and worktree path options.",
      );
    }
    if (typeof options.repoRoot !== "string" || options.repoRoot.trim().length === 0) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "repoRoot must be a non-empty path",
        "workspace.repoRoot",
        "Provide the canonical repository path.",
      );
    }
    if (typeof options.worktreeRoot !== "string" || options.worktreeRoot.trim().length === 0) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "worktreeRoot must be a non-empty path",
        "workspace.worktreeRoot",
        "Configure the local worktree root used when preparing the worktree.",
      );
    }
    if (
      typeof options.worktreePath !== "string" ||
      options.worktreePath.trim().length === 0 ||
      !isAbsolute(options.worktreePath)
    ) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "worktreePath must be an absolute non-empty path",
        "workspace.worktreePath",
        "Pass the absolute worktree path returned when the worktree was prepared.",
      );
    }
    let rootInfo;
    try {
      rootInfo = await lstat(options.worktreeRoot);
    } catch (error) {
      if (isMissing(error)) {
        throw workspaceError(
          "WORKSPACE_NOT_FOUND",
          "Worktree root does not exist",
          "workspace.worktreeRoot",
          "Check the configured worktree root path.",
        );
      }
      throw workspaceError(
        "WORKSPACE_IO",
        "Unable to inspect worktree root",
        "workspace.worktreeRoot",
        "Check worktree root permissions and retry.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
    if (rootInfo.isSymbolicLink()) {
      throw workspaceError(
        "WORKSPACE_SYMLINK",
        "worktreeRoot must not be a symbolic link",
        "workspace.worktreeRoot",
        "Configure a real directory as the worktree root.",
      );
    }
    if (!rootInfo.isDirectory()) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "worktreeRoot must be a directory",
        "workspace.worktreeRoot",
        "Configure a directory as the worktree root.",
      );
    }
    let targetInfo;
    try {
      targetInfo = await lstat(options.worktreePath);
    } catch (error) {
      if (isMissing(error)) {
        throw workspaceError(
          "WORKSPACE_NOT_FOUND",
          "Worktree path does not exist",
          "workspace.worktreePath",
          "Check that the worktree exists before cleaning it up.",
        );
      }
      throw workspaceError(
        "WORKSPACE_IO",
        "Unable to inspect worktree path",
        "workspace.worktreePath",
        "Check worktree permissions and retry.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
    if (targetInfo.isSymbolicLink()) {
      throw workspaceError(
        "WORKSPACE_SYMLINK",
        "Worktree path must not be a symbolic link",
        "workspace.worktreePath",
        "Remove the symbolic link and clean up the real worktree path.",
      );
    }
    if (!targetInfo.isDirectory()) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        "Worktree path must be a directory",
        "workspace.worktreePath",
        "Pass the directory returned when the worktree was prepared.",
      );
    }
    const realWorktreeRoot = await realpath(options.worktreeRoot);
    const realTarget = await realpath(options.worktreePath);
    const targetRelativeToRoot = relative(realWorktreeRoot, realTarget);
    if (targetRelativeToRoot === "" || !isPathInsideOrEqual(realWorktreeRoot, realTarget)) {
      throw workspaceError(
        "WORKSPACE_ESCAPE",
        "Refusing to clean up a path outside the configured worktree root",
        "workspace.worktreePath",
        "Only worktrees created directly under the configured worktree root can be removed.",
      );
    }
    const realRepoRoot = await this.#realDirectory(options.repoRoot, "repoRoot");
    if (realTarget === realRepoRoot) {
      throw workspaceError(
        "WORKSPACE_ESCAPE",
        "Refusing to clean up the canonical repository checkout",
        "workspace.worktreePath",
        "Clean up only linked worktrees, never the canonical checkout.",
      );
    }
    if (
      isPathInsideOrEqual(realRepoRoot, realTarget) ||
      isPathInsideOrEqual(realTarget, realRepoRoot)
    ) {
      throw workspaceError(
        "WORKSPACE_ESCAPE",
        "Refusing to clean up a path that overlaps the canonical repository",
        "workspace.worktreePath",
        "Clean up only linked worktrees outside the canonical checkout.",
      );
    }
    const listed = await this.#git.worktreeList(options.repoRoot);
    let registered = false;
    for (const entry of listed) {
      try {
        if ((await realpath(entry.path)) === realTarget) {
          registered = true;
          break;
        }
      } catch {
        // Ignore stale worktree metadata entries that no longer exist on disk.
      }
    }
    if (!registered) {
      throw workspaceError(
        "WORKSPACE_INVALID",
        `Refusing to clean up an unregistered worktree path: ${realTarget}`,
        "workspace.worktreePath",
        "Pass the path of a linked worktree registered with the repository.",
      );
    }
    await this.#setTreeWritable(realTarget, true);
    await this.#git.worktreeRemove(options.repoRoot, realTarget, {
      force: options.force ?? false,
    });
  }

  async #resolvePotentialPath(path: string): Promise<string> {
    const segments: string[] = [];
    let current = path;
    for (;;) {
      try {
        await lstat(current);
        const real = await realpath(current);
        return join(real, ...segments.reverse());
      } catch (error) {
        if (!isMissing(error)) {
          throw workspaceError(
            "WORKSPACE_IO",
            "Unable to resolve workspace path",
            "workspace.path",
            "Check filesystem permissions and retry.",
            { cause: error instanceof Error ? error.message : String(error) },
          );
        }
        const parent = dirname(current);
        if (parent === current) {
          return path;
        }
        segments.push(basename(current));
        current = parent;
      }
    }
  }

  async #realDirectory(path: string, field: string): Promise<string> {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw workspaceError(
          "WORKSPACE_INVALID",
          `${field} must be a real directory`,
          `workspace.${field}`,
          "Pass an existing directory path.",
        );
      }
      return await realpath(path);
    } catch (error) {
      if (error instanceof WorkspaceError) {
        throw error;
      }
      throw workspaceError(
        "WORKSPACE_INVALID",
        `${field} must be an existing directory`,
        `workspace.${field}`,
        "Pass an existing directory path.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  async #setTreeWritable(target: string, writable: boolean): Promise<void> {
    try {
      const apply = async (path: string): Promise<void> => {
        const info = await lstat(path);
        if (info.isSymbolicLink()) {
          return;
        }
        const mode = info.mode & 0o777;
        if (info.isDirectory()) {
          const entries = await readdir(path);
          for (const entry of entries) {
            await apply(join(path, entry));
          }
          await chmod(path, writable ? mode | 0o200 : mode & ~0o222);
        } else {
          await chmod(path, writable ? mode | 0o200 : mode & ~0o222);
        }
      };
      await apply(target);
    } catch (error) {
      throw workspaceError(
        "WORKSPACE_IO",
        "Unable to update worktree permissions",
        "workspace.worktreePath",
        "Check filesystem ownership and permissions for the worktree, then retry.",
        { cause: error instanceof Error ? error.message : String(error) },
      );
    }
  }
}
