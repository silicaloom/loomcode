import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { isEvidencePath, isReleaseNotesPath } from "../core/artifacts.ts";
import { GitError } from "../core/errors.ts";
import type {
  GitDiffOptions,
  GitFetchOptions,
  GitLogOptions,
  GitLsRemoteEntry,
  GitLsRemoteOptions,
  GitPort,
  GitPushOptions,
  GitPushResult,
  GitResult,
  GitRunOptions,
  GitTagCreateOptions,
  GitTagInfo,
  WorktreeAddOptions,
  WorktreeInfo,
} from "../ports/git.ts";

const MAX_BUFFER = 32 * 1024 * 1024;
const MAX_ATTEMPTS = 10;

export interface GitCliAdapterOptions {
  gitBinary?: string;
  pushRetryDelayMs?: number;
}

interface InternalExecOptions extends GitRunOptions {
  operation: string;
}

function gitError(
  message: string,
  operation: string,
  nextAction = "Check the Git repository state and retry the failed Git command.",
  context?: Record<string, unknown>,
): GitError {
  return new GitError(message, {
    path: `git.${operation}`,
    nextAction,
    context,
  });
}

function invalidInput(operation: string, message: string): GitError {
  return gitError(
    message,
    operation,
    "Pass a valid value to the Git adapter and retry the operation.",
  );
}

export class GitCliAdapter implements GitPort {
  readonly #gitBinary: string;
  readonly #pushRetryDelayMs: number;

  constructor(options: GitCliAdapterOptions = {}) {
    this.#gitBinary = options.gitBinary?.trim() || "git";
    const retryDelay = options.pushRetryDelayMs ?? 0;
    if (!Number.isFinite(retryDelay) || retryDelay < 0) {
      throw gitError(
        "pushRetryDelayMs must be a non-negative number",
        "options",
        "Configure a non-negative push retry delay.",
      );
    }
    this.#pushRetryDelayMs = retryDelay;
  }

  async run(args: string[], options?: GitRunOptions): Promise<GitResult> {
    return this.#exec(args, { ...(options ?? {}), operation: "run" });
  }

  async init(repoDir: string, options?: { bare?: boolean; initialBranch?: string }): Promise<void> {
    this.#validatePath(repoDir, "init", "repository path");
    if (options?.initialBranch !== undefined) {
      this.#validateRef(options.initialBranch, "init", "initial branch");
    }
    const args = ["init"];
    if (options?.bare) {
      args.push("--bare");
    }
    if (options?.initialBranch !== undefined) {
      args.push("-b", options.initialBranch);
    }
    args.push(repoDir);
    await this.#exec(args, { operation: "init" });
  }

  async add(repoDir: string, paths: string[]): Promise<void> {
    if (!Array.isArray(paths) || paths.length === 0) {
      throw invalidInput("add", "add requires a non-empty array of paths");
    }
    for (const path of paths) {
      this.#validatePath(path, "add", "path");
    }
    await this.#exec(["add", "--", ...paths], { cwd: repoDir, operation: "add" });
  }

  async commit(repoDir: string, message: string): Promise<string> {
    if (typeof message !== "string" || message.trim().length === 0) {
      throw invalidInput("commit", "commit message must be a non-empty string");
    }
    await this.#exec(["commit", "-m", message], { cwd: repoDir, operation: "commit" });
    return this.revParse(repoDir, "HEAD");
  }

  async revParse(repoDir: string, ref: string): Promise<string> {
    this.#validateRef(ref, "revParse", "ref");
    const result = await this.#exec(["rev-parse", "--verify", ref], {
      cwd: repoDir,
      operation: "revParse",
    });
    const sha = result.stdout.trim();
    if (sha.length === 0) {
      throw gitError(`Unable to resolve ref ${ref}`, "revParse");
    }
    return sha;
  }

  async branch(
    repoDir: string,
    name: string,
    options?: { startPoint?: string; checkout?: boolean },
  ): Promise<void> {
    this.#validateRefName(name, "branch", "branch name");
    if (options?.startPoint !== undefined) {
      this.#validateRef(options.startPoint, "branch", "start point");
    }
    const args = options?.checkout
      ? ["checkout", "-b", name, ...(options.startPoint !== undefined ? [options.startPoint] : [])]
      : ["branch", name, ...(options?.startPoint !== undefined ? [options.startPoint] : [])];
    await this.#exec(args, { cwd: repoDir, operation: "branch" });
  }

  async branchDelete(
    repoDir: string,
    name: string,
    options?: { force?: boolean; missingOk?: boolean },
  ): Promise<boolean> {
    this.#validateRefName(name, "branchDelete", "branch name");
    if (name.startsWith("refs/")) {
      throw invalidInput(
        "branchDelete",
        "branchDelete requires a branch name, not a fully qualified ref",
      );
    }
    const ref = `refs/heads/${name}`;
    if (options?.missingOk && !(await this.#localRefExists(repoDir, ref))) {
      return false;
    }
    try {
      await this.#exec(["branch", options?.force ? "-D" : "-d", name], {
        cwd: repoDir,
        operation: "branchDelete",
      });
      return true;
    } catch (error) {
      if (options?.missingOk && !(await this.#localRefExists(repoDir, ref))) {
        return false;
      }
      throw error;
    }
  }

  async remoteBranchDelete(
    repoDir: string,
    branch: string,
    options?: { remote?: string; missingOk?: boolean },
  ): Promise<boolean> {
    if (typeof branch !== "string" || branch.length === 0) {
      throw invalidInput("remoteBranchDelete", "branch name must be a non-empty string");
    }
    const remote = options?.remote ?? "origin";
    this.#validateRef(remote, "remoteBranchDelete", "remote");
    const branchName = branch.startsWith("refs/heads/")
      ? branch.slice("refs/heads/".length)
      : branch;
    if (branchName.startsWith("refs/")) {
      throw invalidInput(
        "remoteBranchDelete",
        "remoteBranchDelete requires a branch name or refs/heads/<name> ref",
      );
    }
    this.#validateRefName(branchName, "remoteBranchDelete", "branch name");
    const fullRef = `refs/heads/${branchName}`;
    const remoteExists = async (): Promise<boolean> => {
      const entries = await this.lsRemote(repoDir, fullRef, { remote, headsOnly: true });
      return entries.some((entry) => entry.ref === fullRef);
    };
    if (!(await remoteExists())) {
      if (options?.missingOk) {
        return false;
      }
      throw gitError(
        `Remote branch not found: ${fullRef}`,
        "remoteBranchDelete",
        "Check the remote branch name or pass missingOk when cleanup may be retried.",
        { remote, ref: fullRef },
      );
    }
    try {
      await this.#exec(["push", remote, "--delete", fullRef], {
        cwd: repoDir,
        operation: "remoteBranchDelete",
      });
      return true;
    } catch (error) {
      let stillExists: boolean;
      try {
        stillExists = await remoteExists();
      } catch {
        throw error;
      }
      if (!stillExists) {
        return true;
      }
      throw error;
    }
  }

  async #localRefExists(repoDir: string, ref: string): Promise<boolean> {
    const result = await this.#exec(["rev-parse", "--verify", "--quiet", ref], {
      cwd: repoDir,
      operation: "revParse",
      allowExitCodes: [1],
    });
    return result.exitCode === 0;
  }

  async checkout(repoDir: string, ref: string, options?: { detach?: boolean }): Promise<void> {
    this.#validateRef(ref, "checkout", "ref");
    const args = ["checkout", ...(options?.detach ? ["--detach"] : []), ref];
    await this.#exec(args, { cwd: repoDir, operation: "checkout" });
  }

  async merge(
    repoDir: string,
    ref: string,
    options?: { noFf?: boolean; message?: string },
  ): Promise<string> {
    this.#validateRef(ref, "merge", "ref");
    if (options?.message !== undefined && options.message.trim().length === 0) {
      throw invalidInput("merge", "merge message must be a non-empty string when provided");
    }
    const args = ["merge"];
    if (options?.noFf) {
      args.push("--no-ff");
    }
    if (options?.message !== undefined) {
      args.push("-m", options.message);
    } else {
      args.push("--no-edit");
    }
    args.push(ref);
    await this.#exec(args, { cwd: repoDir, operation: "merge" });
    return this.revParse(repoDir, "HEAD");
  }

  async mergeBase(repoDir: string, a: string, b: string): Promise<string> {
    this.#validateRef(a, "mergeBase", "first ref");
    this.#validateRef(b, "mergeBase", "second ref");
    const result = await this.#exec(["merge-base", a, b], {
      cwd: repoDir,
      operation: "mergeBase",
    });
    return result.stdout.trim();
  }

  async isAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean> {
    this.#validateRef(ancestor, "isAncestor", "ancestor ref");
    this.#validateRef(descendant, "isAncestor", "descendant ref");
    const result = await this.#exec(["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd: repoDir,
      operation: "isAncestor",
      allowExitCodes: [1],
    });
    return result.exitCode === 0;
  }

  async log(repoDir: string, options?: GitLogOptions): Promise<string[]> {
    if (options?.range !== undefined) {
      this.#validateRef(options.range, "log", "log range");
    }
    if (
      options?.maxCount !== undefined &&
      (!Number.isInteger(options.maxCount) || options.maxCount <= 0)
    ) {
      throw invalidInput("log", "log maxCount must be a positive integer");
    }
    for (const path of options?.paths ?? []) {
      this.#validatePath(path, "log", "path");
    }
    const args = ["log", `--format=${options?.format ?? "%H"}`];
    if (options?.maxCount !== undefined) {
      args.push("-n", String(options.maxCount));
    }
    if (options?.range !== undefined) {
      args.push(options.range);
    }
    if (options?.paths && options.paths.length > 0) {
      args.push("--", ...options.paths);
    }
    const result = await this.#exec(args, { cwd: repoDir, operation: "log" });
    return result.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  }

  async diff(repoDir: string, options?: GitDiffOptions): Promise<string> {
    if (options?.from !== undefined) {
      this.#validateRef(options.from, "diff", "diff ref");
    }
    if (options?.to !== undefined) {
      this.#validateRef(options.to, "diff", "diff ref");
    }
    for (const path of options?.paths ?? []) {
      this.#validatePath(path, "diff", "path");
    }
    let range: string | undefined;
    if (options?.from !== undefined && options.to !== undefined) {
      range = `${options.from}..${options.to}`;
    } else if (options?.from !== undefined) {
      range = options.from;
    } else if (options?.to !== undefined) {
      range = options.to;
    }
    const args = ["diff"];
    if (options?.cached) {
      args.push("--cached");
    }
    if (options?.nameOnly) {
      args.push("--name-only");
    }
    if (range !== undefined) {
      args.push(range);
    }
    if (options?.paths && options.paths.length > 0) {
      args.push("--", ...options.paths);
    }
    const result = await this.#exec(args, { cwd: repoDir, operation: "diff" });
    return result.stdout;
  }

  async status(repoDir: string, options?: { porcelain?: boolean }): Promise<string> {
    const porcelain = options?.porcelain ?? true;
    const result = await this.#exec(
      porcelain ? ["status", "--porcelain", "--untracked-files=all"] : ["status"],
      {
        cwd: repoDir,
        operation: "status",
      },
    );
    return result.stdout.trimEnd();
  }

  async worktreeAdd(
    repoDir: string,
    worktreePath: string,
    options?: WorktreeAddOptions,
  ): Promise<void> {
    this.#validatePath(worktreePath, "worktreeAdd", "worktree path");
    const args = ["worktree", "add"];
    if (options?.detach) {
      if (options.startPoint !== undefined) {
        this.#validateRef(options.startPoint, "worktreeAdd", "start point");
      }
      args.push("--detach", worktreePath, options.startPoint ?? "HEAD");
    } else {
      if (options?.branch === undefined) {
        throw invalidInput("worktreeAdd", "worktreeAdd requires a branch or detach option");
      }
      this.#validateRefName(options.branch, "worktreeAdd", "branch name");
      if (options.startPoint !== undefined) {
        this.#validateRef(options.startPoint, "worktreeAdd", "start point");
      }
      if (options.createBranch) {
        args.push("-b", options.branch, worktreePath, options.startPoint ?? "HEAD");
      } else {
        args.push(worktreePath, options.branch);
      }
    }
    await this.#exec(args, { cwd: repoDir, operation: "worktreeAdd" });
  }

  async worktreeRemove(
    repoDir: string,
    worktreePath: string,
    options?: { force?: boolean },
  ): Promise<void> {
    this.#validatePath(worktreePath, "worktreeRemove", "worktree path");
    const args = ["worktree", "remove"];
    if (options?.force) {
      args.push("--force");
    }
    args.push(worktreePath);
    await this.#exec(args, { cwd: repoDir, operation: "worktreeRemove" });
  }

  async worktreeList(repoDir: string): Promise<WorktreeInfo[]> {
    const result = await this.#exec(["worktree", "list", "--porcelain"], {
      cwd: repoDir,
      operation: "worktreeList",
    });
    const entries: WorktreeInfo[] = [];
    let current: WorktreeInfo | undefined;
    const flush = (): void => {
      if (current?.path) {
        entries.push(current);
      }
      current = undefined;
    };
    for (const line of result.stdout.split(/\r?\n/)) {
      if (line.length === 0) {
        flush();
        continue;
      }
      if (line.startsWith("worktree ")) {
        flush();
        current = {
          path: line.slice("worktree ".length),
          head: "",
          detached: false,
          bare: false,
          locked: false,
          prunable: false,
        };
        continue;
      }
      if (!current) {
        continue;
      }
      if (line.startsWith("HEAD ")) {
        current.head = line.slice("HEAD ".length);
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length);
        current.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      } else if (line === "detached") {
        current.detached = true;
      } else if (line === "bare") {
        current.bare = true;
      } else if (line === "locked" || line.startsWith("locked ")) {
        current.locked = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        current.prunable = true;
      }
    }
    flush();
    return entries;
  }

  async tagCreate(repoDir: string, name: string, options?: GitTagCreateOptions): Promise<string> {
    this.#validateRefName(name, "tagCreate", "tag name");
    if (options?.target !== undefined) {
      this.#validateRef(options.target, "tagCreate", "tag target");
    }
    if (options?.message !== undefined && typeof options.message !== "string") {
      throw invalidInput("tagCreate", "tag message must be a string");
    }
    const args = ["tag"];
    if (options?.message !== undefined) {
      args.push("-a", name, "-m", options.message);
    } else {
      args.push(name);
    }
    if (options?.target !== undefined) {
      args.push(options.target);
    }
    await this.#exec(args, { cwd: repoDir, operation: "tagCreate" });
    return this.revParse(repoDir, `${name}^{commit}`);
  }

  async tagRead(repoDir: string, name: string): Promise<GitTagInfo> {
    this.#validateRefName(name, "tagRead", "tag name");
    const ref = `refs/tags/${name}`;
    const exists = await this.#exec(["rev-parse", "--verify", "--quiet", ref], {
      cwd: repoDir,
      operation: "tagRead",
      allowExitCodes: [1],
    });
    if (exists.exitCode !== 0) {
      throw gitError(
        `Tag ${name} not found`,
        "tagRead",
        "Check the tag name and fetch remote tags.",
      );
    }
    const type = (
      await this.#exec(["cat-file", "-t", ref], { cwd: repoDir, operation: "tagRead" })
    ).stdout.trim();
    const commitSha = await this.revParse(repoDir, `${ref}^{commit}`);
    if (type !== "tag") {
      return { name, commitSha, annotated: false };
    }
    const contents = (
      await this.#exec(["cat-file", "-p", ref], { cwd: repoDir, operation: "tagRead" })
    ).stdout;
    const separator = contents.indexOf("\n\n");
    const message = separator >= 0 ? contents.slice(separator + 2).trimEnd() : contents.trimEnd();
    return { name, commitSha, annotated: true, message };
  }

  async tagList(repoDir: string): Promise<string[]> {
    const result = await this.#exec(["tag", "--list"], {
      cwd: repoDir,
      operation: "tagList",
    });
    return result.stdout.split(/\r?\n/).filter((line) => line.length > 0);
  }

  async fetch(
    repoDir: string,
    options?: GitFetchOptions,
  ): Promise<{ stdout: string; stderr: string }> {
    const remote = options?.remote ?? "origin";
    this.#validateRef(remote, "fetch", "remote");
    for (const refspec of options?.refspecs ?? []) {
      if (refspec.startsWith("+") || refspec.split(":").some((part) => part.startsWith("+"))) {
        throw invalidInput("fetch", "Force fetch refspecs are forbidden");
      }
      this.#validateRef(refspec, "fetch", "refspec");
    }
    const args = ["fetch"];
    if (options?.prune) {
      args.push("--prune");
    }
    if (options?.tags) {
      args.push("--tags");
    }
    args.push(remote, ...(options?.refspecs ?? []));
    const result = await this.#exec(args, { cwd: repoDir, operation: "fetch" });
    return { stdout: result.stdout, stderr: result.stderr };
  }

  async push(repoDir: string, ref: string, options?: GitPushOptions): Promise<GitPushResult> {
    if ((options as { force?: unknown } | undefined)?.force === true) {
      throw gitError(
        "Force push is forbidden",
        "push",
        "Push without force and reconcile remote state non-destructively.",
      );
    }
    this.#validateRef(ref, "push", "push ref");
    if (ref.startsWith("+")) {
      throw invalidInput("push", "Force push refspecs starting with '+' are forbidden");
    }
    const remote = options?.remote ?? "origin";
    this.#validateRef(remote, "push", "remote");
    const maxAttempts = options?.maxAttempts ?? 3;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS) {
      throw invalidInput("push", `maxAttempts must be an integer between 1 and ${MAX_ATTEMPTS}`);
    }
    const colon = ref.indexOf(":");
    if (colon >= 0 && ref.indexOf(":", colon + 1) >= 0) {
      throw invalidInput("push", "push ref must contain a single ':' separator");
    }
    const localRef = colon >= 0 ? ref.slice(0, colon) : ref;
    const remoteSpec = colon >= 0 ? ref.slice(colon + 1) : ref;
    if (
      localRef.length === 0 ||
      remoteSpec.length === 0 ||
      localRef.startsWith("-") ||
      localRef.startsWith("+") ||
      remoteSpec.startsWith("-") ||
      remoteSpec.startsWith("+")
    ) {
      throw invalidInput("push", "push ref must specify valid non-force local and remote refs");
    }
    this.#validateRef(localRef, "push", "local ref");
    const remoteFullRef = remoteSpec.startsWith("refs/") ? remoteSpec : `refs/heads/${remoteSpec}`;
    const rawSha = await this.revParse(repoDir, localRef);
    const sha = await this.revParse(repoDir, `${localRef}^{commit}`);
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.#exec(["push", remote, ref], { cwd: repoDir, operation: "push" });
        return { ref, remote, sha, attempts: attempt, reconciled: false };
      } catch (error) {
        lastError = error;
        try {
          const remoteEntries = await this.lsRemote(repoDir, remoteFullRef, { remote });
          if (remoteEntries.some((entry) => entry.ref === remoteFullRef && entry.sha === rawSha)) {
            return { ref, remote, sha, attempts: attempt, reconciled: true };
          }
        } catch {
          // Reconciliation failures are retried; the original push error is surfaced if all attempts fail.
        }
        if (attempt < maxAttempts) {
          if (this.#pushRetryDelayMs > 0) {
            await delay(this.#pushRetryDelayMs);
          }
          continue;
        }
      }
    }
    throw lastError;
  }

  async lsRemote(
    repoDir: string,
    pattern?: string,
    options?: GitLsRemoteOptions,
  ): Promise<GitLsRemoteEntry[]> {
    const remote = options?.remote ?? "origin";
    this.#validateRef(remote, "lsRemote", "remote");
    if (pattern !== undefined) {
      this.#validateRef(pattern, "lsRemote", "pattern");
    }
    const args = ["ls-remote"];
    if (options?.headsOnly) {
      args.push("--heads");
    }
    if (options?.tagsOnly) {
      args.push("--tags");
    }
    args.push(remote);
    if (pattern !== undefined) {
      args.push(pattern);
    }
    const result = await this.#exec(args, { cwd: repoDir, operation: "lsRemote" });
    const entries: GitLsRemoteEntry[] = [];
    for (const line of result.stdout.split(/\r?\n/)) {
      if (line.length === 0) {
        continue;
      }
      const tab = line.indexOf("\t");
      if (tab <= 0) {
        continue;
      }
      entries.push({ sha: line.slice(0, tab), ref: line.slice(tab + 1) });
    }
    return entries;
  }

  async subjectTreeSha(repoDir: string, commit: string): Promise<string> {
    return this.#treeSha(repoDir, commit, "subjectTreeSha", (path) => !isEvidencePath(path));
  }

  async candidateTreeSha(repoDir: string, commit: string, version: string): Promise<string> {
    if (typeof version !== "string" || !/^v\d+\.\d+\.\d+$/.test(version)) {
      throw invalidInput("candidateTreeSha", `Invalid release version: ${String(version)}`);
    }
    return this.#treeSha(
      repoDir,
      commit,
      "candidateTreeSha",
      (path) => !isEvidencePath(path) && !isReleaseNotesPath(path, version),
    );
  }

  async #treeSha(
    repoDir: string,
    commit: string,
    operation: string,
    filter: (path: string) => boolean,
  ): Promise<string> {
    this.#validateRef(commit, operation, "commit");
    const tempDir = await mkdtemp(join(tmpdir(), "loomcode-tree-"));
    const indexPath = join(tempDir, "index");
    try {
      const listed = await this.#exec(["ls-tree", "-r", "-z", commit], {
        cwd: repoDir,
        operation,
      });
      const kept: string[] = [];
      for (const entry of listed.stdout.split("\0")) {
        if (entry.length === 0) {
          continue;
        }
        const tab = entry.indexOf("\t");
        if (tab < 0) {
          throw gitError(`Unexpected ls-tree output for commit ${commit}`, operation);
        }
        const path = entry.slice(tab + 1);
        if (filter(path)) {
          kept.push(entry);
        }
      }
      const indexInput = kept.length > 0 ? `${kept.join("\0")}\0` : "";
      const env = { GIT_INDEX_FILE: indexPath };
      await this.#exec(["update-index", "-z", "--index-info"], {
        cwd: repoDir,
        input: indexInput,
        env,
        operation,
      });
      const tree = await this.#exec(["write-tree"], {
        cwd: repoDir,
        env,
        operation,
      });
      return tree.stdout.trim();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  #validateRef(value: string, operation: string, label: string): void {
    if (typeof value !== "string" || value.length === 0 || value.startsWith("-")) {
      throw invalidInput(
        operation,
        `${label} must be a non-empty ref that does not start with '-'`,
      );
    }
  }

  #validateRefName(value: string, operation: string, label: string): void {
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
      throw invalidInput(
        operation,
        `${label} is not a valid Git ref name and must not start with '-'`,
      );
    }
  }

  #validatePath(value: string, operation: string, label: string): void {
    if (typeof value !== "string" || value.length === 0 || value.startsWith("-")) {
      throw invalidInput(
        operation,
        `${label} must be a non-empty path that does not start with '-'`,
      );
    }
  }

  #exec(args: string[], options: InternalExecOptions): Promise<GitResult> {
    if (!Array.isArray(args) || args.length === 0 || args.some((arg) => typeof arg !== "string")) {
      return Promise.reject(
        invalidInput(options.operation, "Git arguments must be a non-empty string array"),
      );
    }
    return new Promise((resolve, reject) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
        ...(options.env ?? {}),
      };
      const child = execFile(
        this.#gitBinary,
        args,
        {
          cwd: options.cwd,
          env,
          maxBuffer: MAX_BUFFER,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          const out = String(stdout ?? "");
          const err = String(stderr ?? "");
          if (!error) {
            resolve({ stdout: out, stderr: err, exitCode: 0 });
            return;
          }
          const rawCode = (error as NodeJS.ErrnoException & { code?: unknown }).code;
          const exitCode = typeof rawCode === "number" ? rawCode : -1;
          if (options.allowExitCodes?.includes(exitCode)) {
            resolve({ stdout: out, stderr: err, exitCode });
            return;
          }
          const detail = err.trim().length > 0 ? ` ${err.trim()}` : ` ${error.message}`;
          reject(
            gitError(
              `Git command failed (git ${args[0] ?? ""}): ${detail.trim()}`,
              options.operation,
              "Check the Git repository state and retry the failed Git command.",
              { args, exitCode, stderr: err.trim() },
            ),
          );
        },
      );
      if (options.input !== undefined) {
        child.stdin?.end(options.input, "utf8");
      }
    });
  }
}
