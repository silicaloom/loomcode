import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type {
  GitCommit,
  GitPort,
  GitRemote,
  GitTag,
  WorkingTreeChange,
  WorkingTreeChangeKind,
} from "../ports/git.ts";

interface GitRunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const GIT_MAX_BUFFER = 64 * 1024 * 1024;

function runGit(args: string[], cwd: string): Promise<GitRunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const code = (error as NodeJS.ErrnoException).code;
        if (typeof code === "number") {
          resolve({ code, stdout, stderr });
          return;
        }
        reject(error);
      },
    );
  });
}

async function hasGitMarker(start: string): Promise<boolean> {
  let current = resolve(start);
  for (;;) {
    try {
      await lstat(join(current, ".git"));
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
    }
    const parent = dirname(current);
    if (parent === current) {
      return false;
    }
    current = parent;
  }
}

function failureDetail(result: GitRunResult): string {
  const stderr = result.stderr.trim();
  if (stderr.length > 0) {
    return stderr;
  }
  const stdout = result.stdout.trim();
  return stdout.length > 0 ? stdout : `git exited with code ${result.code}`;
}

async function isStagedDeletion(cwd: string, relativePath: string): Promise<boolean> {
  const status = await runGit(
    ["status", "--porcelain=v1", "-z", "--no-renames", "--", relativePath],
    cwd,
  );
  if (status.code !== 0) {
    return false;
  }
  const entry = status.stdout.split("\0")[0] ?? "";
  return entry.length >= 4 && entry.slice(0, 2) === "D " && entry[2] === " ";
}

const CONFLICT_CODES = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

function classifyWorkingTreeCode(code: string): WorkingTreeChangeKind {
  if (CONFLICT_CODES.has(code)) {
    return "conflicted";
  }
  if (code === "??") {
    return "untracked";
  }
  if (code[0] === "A") {
    return "added";
  }
  if (code[0] === "D" || code[1] === "D") {
    return "deleted";
  }
  return "modified";
}

export class GitCli implements GitPort {
  async getRepositoryRoot(cwd: string): Promise<string | null> {
    const result = await runGit(["rev-parse", "--show-toplevel"], cwd);
    if (result.code !== 0) {
      if (!(await hasGitMarker(cwd))) {
        return null;
      }
      throw new Error(`git rev-parse failed: ${failureDetail(result)}`);
    }
    const root = result.stdout.trim();
    return root.length > 0 ? root : null;
  }

  async getRemotes(cwd: string): Promise<GitRemote[]> {
    const repo = await runGit(["rev-parse", "--git-dir"], cwd);
    if (repo.code !== 0) {
      throw new Error(`git config failed: ${failureDetail(repo)}`);
    }
    const result = await runGit(
      ["config", "--includes", "--get-regexp", "^remote\\..*\\.(url|pushurl)$"],
      cwd,
    );
    if (result.code === 1 && result.stderr.trim().length === 0) {
      return [];
    }
    if (result.code !== 0) {
      throw new Error(`git config failed: ${failureDetail(result)}`);
    }
    const remotes = new Map<string, { urls: string[]; pushUrls: string[] }>();
    for (const rawLine of result.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      const space = line.indexOf(" ");
      if (space === -1) continue;
      const key = line.slice(0, space);
      const value = line.slice(space + 1).trim();
      const match = /^remote\.(.+)\.(url|pushurl)$/.exec(key);
      if (match === null) continue;
      const name = match[1] as string;
      const entry = remotes.get(name) ?? { urls: [], pushUrls: [] };
      if (match[2] === "url") {
        entry.urls.push(value);
      } else {
        entry.pushUrls.push(value);
      }
      remotes.set(name, entry);
    }
    return [...remotes.entries()].map(([name, configured]) => ({
      name,
      fetchUrls: configured.urls.length > 0 ? configured.urls : configured.pushUrls,
      pushUrls: configured.pushUrls.length > 0 ? configured.pushUrls : configured.urls,
    }));
  }

  async getCurrentBranch(cwd: string): Promise<string | null> {
    const result = await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
    if (result.code === 0) {
      const branch = result.stdout.trim();
      return branch.length > 0 ? branch : null;
    }
    if (result.code === 1) {
      return null;
    }
    throw new Error(`git symbolic-ref HEAD failed: ${failureDetail(result)}`);
  }

  async getBranchNames(cwd: string, remote?: string): Promise<string[]> {
    const remotesRef = remote === undefined ? "refs/remotes" : `refs/remotes/${remote}`;
    const result = await runGit(
      ["for-each-ref", "--format=%(refname)", "refs/heads", remotesRef],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git for-each-ref failed: ${failureDetail(result)}`);
    }
    const names = new Set<string>();
    for (const rawLine of result.stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("refs/heads/")) {
        names.add(line.slice("refs/heads/".length));
      } else if (line.startsWith("refs/remotes/")) {
        const rest = line.slice("refs/remotes/".length);
        if (remote !== undefined) {
          const prefix = `${remote}/`;
          if (rest.startsWith(prefix)) {
            const branch = rest.slice(prefix.length);
            if (branch.length > 0 && branch !== "HEAD") {
              names.add(branch);
            }
          }
        } else {
          const slash = rest.indexOf("/");
          if (slash !== -1) {
            const branch = rest.slice(slash + 1);
            if (branch.length > 0 && branch !== "HEAD") {
              names.add(branch);
            }
          }
        }
      }
    }
    return [...names].sort();
  }

  async fetchRemote(cwd: string, remote: string): Promise<void> {
    const result = await runGit(
      ["fetch", "--prune", remote, `+refs/heads/*:refs/remotes/${remote}/*`, "--tags"],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git fetch ${remote} failed: ${failureDetail(result)}`);
    }
  }

  async isWorkingTreeClean(cwd: string): Promise<boolean> {
    const result = await runGit(["status", "--porcelain", "--untracked-files=all"], cwd);
    if (result.code !== 0) {
      throw new Error(`git status failed: ${failureDetail(result)}`);
    }
    return result.stdout.trim().length === 0;
  }

  async getWorkingTreeChanges(cwd: string): Promise<WorkingTreeChange[]> {
    const result = await runGit(
      ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git status failed: ${failureDetail(result)}`);
    }
    if (result.stdout.length === 0) {
      return [];
    }
    const entries = result.stdout.split("\0");
    if (entries[entries.length - 1] === "") {
      entries.pop();
    }
    const changes: WorkingTreeChange[] = [];
    for (const entry of entries) {
      if (entry.length < 4 || entry[2] !== " ") {
        continue;
      }
      const code = entry.slice(0, 2);
      changes.push({ path: entry.slice(3), kind: classifyWorkingTreeCode(code) });
    }
    return changes;
  }

  async isFileTracked(cwd: string, relativePath: string): Promise<boolean> {
    const result = await runGit(["ls-files", "--error-unmatch", "--", relativePath], cwd);
    if (result.code === 0) {
      return true;
    }
    if (result.code === 1) {
      return false;
    }
    throw new Error(`git ls-files failed: ${failureDetail(result)}`);
  }

  async isFileCommittedClean(cwd: string, relativePath: string): Promise<boolean> {
    if (!(await this.isFileTracked(cwd, relativePath))) {
      return false;
    }
    const committed = await runGit(
      ["rev-parse", "--verify", "--quiet", `HEAD:${relativePath}`],
      cwd,
    );
    if (committed.code !== 0) {
      return false;
    }
    const worktree = await runGit(
      ["hash-object", `--path=${relativePath}`, "--", relativePath],
      cwd,
    );
    if (worktree.code !== 0) {
      return false;
    }
    return committed.stdout.trim() === worktree.stdout.trim();
  }

  async commitFile(cwd: string, relativePath: string, message: string): Promise<void> {
    await this.commitPaths(cwd, [relativePath], message);
  }

  async commitPaths(cwd: string, relativePaths: string[], message: string): Promise<void> {
    const added = await runGit(["add", "-A", "--", ...relativePaths], cwd);
    if (added.code !== 0) {
      for (const relativePath of relativePaths) {
        const single = await runGit(["add", "-A", "--", relativePath], cwd);
        if (single.code === 0 || (await isStagedDeletion(cwd, relativePath))) {
          continue;
        }
        throw new Error(`git add ${relativePaths.join(" ")} failed: ${failureDetail(single)}`);
      }
    }
    const committed = await runGit(["commit", "-m", message, "--", ...relativePaths], cwd);
    if (committed.code !== 0) {
      const reset = await runGit(["reset", "-q", "HEAD", "--", ...relativePaths], cwd);
      if (reset.code !== 0) {
        await runGit(["rm", "--cached", "-r", "-q", "--force", "--", ...relativePaths], cwd);
      }
      throw new Error(`git commit failed: ${failureDetail(committed)}`);
    }
  }

  async pushBranch(cwd: string, remote: string, branch: string): Promise<void> {
    const result = await runGit(["push", remote, branch], cwd);
    if (result.code !== 0) {
      throw new Error(`git push ${remote} ${branch} failed: ${failureDetail(result)}`);
    }
  }

  async deleteRemoteBranch(cwd: string, remote: string, branch: string): Promise<void> {
    const result = await runGit(["push", remote, "--delete", branch], cwd);
    if (result.code !== 0) {
      throw new Error(`git push ${remote} --delete ${branch} failed: ${failureDetail(result)}`);
    }
  }

  async getRemoteTags(cwd: string, remote: string): Promise<GitTag[]> {
    const result = await runGit(["ls-remote", "--tags", remote], cwd);
    if (result.code !== 0) {
      throw new Error(`git ls-remote --tags ${remote} failed: ${failureDetail(result)}`);
    }
    const tags = new Map<string, { direct: string; peeled: string | null }>();
    for (const rawLine of result.stdout.split(/\r?\n/)) {
      if (rawLine.length === 0) continue;
      const match = /^([0-9a-fA-F]+)\trefs\/tags\/(.+)$/.exec(rawLine);
      if (match === null) continue;
      const sha = match[1] as string;
      const rawName = match[2] as string;
      const peeled = rawName.endsWith("^{}");
      const name = peeled ? rawName.slice(0, -3) : rawName;
      if (name.length === 0) continue;
      const entry = tags.get(name) ?? { direct: sha, peeled: null };
      if (peeled) {
        entry.peeled = sha;
      } else {
        entry.direct = sha;
      }
      tags.set(name, entry);
    }
    return [...tags.entries()]
      .map(([name, entry]) => ({ name, commit: entry.peeled ?? entry.direct }))
      .filter((tag) => tag.commit.length > 0);
  }

  async getRemoteBranchSha(cwd: string, remote: string, branch: string): Promise<string | null> {
    const result = await runGit(
      ["ls-remote", "--heads", "--", remote, `refs/heads/${branch}`],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git ls-remote --heads ${remote} failed: ${failureDetail(result)}`);
    }
    for (const rawLine of result.stdout.split(/\r?\n/)) {
      if (rawLine.length === 0) continue;
      const match = /^([0-9a-fA-F]+)\trefs\/heads\/(.+)$/.exec(rawLine);
      if (match === null) continue;
      if (match[2] === branch) {
        return (match[1] as string).toLowerCase();
      }
    }
    return null;
  }

  async readFileAtRef(cwd: string, ref: string, relativePath: string): Promise<string | null> {
    const listed = await runGit(["ls-tree", "-z", ref, "--", relativePath], cwd);
    if (listed.code !== 0) {
      throw new Error(`git ls-tree ${ref} ${relativePath} failed: ${failureDetail(listed)}`);
    }
    if (listed.stdout.length === 0) {
      return null;
    }
    const entries = listed.stdout.split("\0");
    if (entries[entries.length - 1] === "") {
      entries.pop();
    }
    let blobOid: string | null = null;
    for (const entry of entries) {
      const match = /^(100644|100755) blob ([0-9a-fA-F]+)\t(.+)$/s.exec(entry);
      if (match !== null && match[3] === relativePath) {
        blobOid = match[2] as string;
        break;
      }
    }
    if (blobOid === null) {
      return null;
    }
    const blob = await runGit(["cat-file", "blob", blobOid], cwd);
    if (blob.code !== 0) {
      throw new Error(`git cat-file blob ${blobOid} failed: ${failureDetail(blob)}`);
    }
    return blob.stdout;
  }

  async resolveRef(cwd: string, ref: string): Promise<string | null> {
    const result = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
    if (result.code === 0) {
      const sha = result.stdout.trim();
      return sha.length > 0 ? sha : null;
    }
    if (result.code === 1) {
      return null;
    }
    throw new Error(`git rev-parse ${ref} failed: ${failureDetail(result)}`);
  }

  async isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
    const result = await runGit(["merge-base", "--is-ancestor", ancestor, descendant], cwd);
    if (result.code === 0) {
      return true;
    }
    if (result.code === 1) {
      return false;
    }
    throw new Error(
      `git merge-base --is-ancestor ${ancestor} ${descendant} failed: ${failureDetail(result)}`,
    );
  }

  async getFirstParentCommits(
    cwd: string,
    toRef: string,
    excludeRef?: string,
  ): Promise<GitCommit[]> {
    const revision = excludeRef === undefined ? toRef : `${excludeRef}..${toRef}`;
    const result = await runGit(
      ["log", "-z", "--first-parent", "--format=%H%x00%P%x00%B", revision, "--"],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git log failed: ${failureDetail(result)}`);
    }
    if (result.stdout.length === 0) {
      return [];
    }
    const tokens = result.stdout.split("\0");
    if (tokens[tokens.length - 1] === "") {
      tokens.pop();
    }
    if (tokens.length % 3 !== 0) {
      throw new Error("git log returned an unexpected record layout");
    }
    const commits: GitCommit[] = [];
    for (let index = 0; index < tokens.length; index += 3) {
      const sha = tokens[index] as string;
      const parents = (tokens[index + 1] as string)
        .split(" ")
        .filter((parent) => parent.length > 0);
      const message = tokens[index + 2] as string;
      commits.push({ sha, parents, message });
    }
    return commits;
  }

  async getChangedPaths(cwd: string, fromRef: string, toRef: string): Promise<string[]> {
    const result = await runGit(
      [
        "diff",
        "--name-only",
        "--no-renames",
        "--ignore-submodules=none",
        "-z",
        `${fromRef}...${toRef}`,
        "--",
      ],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git diff ${fromRef}...${toRef} failed: ${failureDetail(result)}`);
    }
    if (result.stdout.length === 0) {
      return [];
    }
    const paths = result.stdout.split("\0");
    if (paths[paths.length - 1] === "") {
      paths.pop();
    }
    return paths;
  }

  async getDiff(cwd: string, fromRef: string, toRef: string): Promise<string> {
    const result = await runGit(
      [
        "-c",
        "core.quotePath=false",
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--ignore-submodules=all",
        "--unified=0",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        `${fromRef}...${toRef}`,
        "--",
      ],
      cwd,
    );
    if (result.code !== 0) {
      throw new Error(`git diff ${fromRef}...${toRef} failed: ${failureDetail(result)}`);
    }
    return result.stdout;
  }

  async createLocalBranch(cwd: string, branch: string, startRef: string): Promise<void> {
    const result = await runGit(["branch", branch, startRef], cwd);
    if (result.code !== 0) {
      throw new Error(`git branch ${branch} failed: ${failureDetail(result)}`);
    }
  }

  async createAndSwitchBranch(cwd: string, branch: string, startRef: string): Promise<void> {
    const result = await runGit(["switch", "-c", branch, startRef], cwd);
    if (result.code !== 0) {
      throw new Error(`git switch -c ${branch} failed: ${failureDetail(result)}`);
    }
  }

  async switchBranch(cwd: string, branch: string): Promise<void> {
    const result = await runGit(["switch", branch], cwd);
    if (result.code !== 0) {
      throw new Error(`git switch ${branch} failed: ${failureDetail(result)}`);
    }
  }

  async forceSwitchBranch(cwd: string, branch: string): Promise<void> {
    const result = await runGit(["switch", "--force", branch], cwd);
    if (result.code !== 0) {
      throw new Error(`git switch --force ${branch} failed: ${failureDetail(result)}`);
    }
  }

  async deleteLocalBranch(cwd: string, branch: string): Promise<void> {
    const result = await runGit(["branch", "-D", branch], cwd);
    if (result.code !== 0) {
      throw new Error(`git branch -D ${branch} failed: ${failureDetail(result)}`);
    }
  }

  async syncBranchFromRemote(cwd: string, remote: string, branch: string): Promise<void> {
    const remoteRef = `refs/remotes/${remote}/${branch}`;
    const remoteSha = await this.resolveRef(cwd, remoteRef);
    if (remoteSha === null) {
      throw new Error(`Remote branch '${remote}/${branch}' not found.`);
    }
    const localRef = `refs/heads/${branch}`;
    const localSha = await this.resolveRef(cwd, localRef);
    if (localSha === null) {
      const created = await runGit(["branch", branch, remoteSha], cwd);
      if (created.code !== 0) {
        throw new Error(`git branch ${branch} failed: ${failureDetail(created)}`);
      }
      return;
    }
    if (localSha === remoteSha) {
      return;
    }
    if (await this.isAncestor(cwd, localSha, remoteSha)) {
      const current = await this.getCurrentBranch(cwd);
      if (current === branch) {
        const merged = await runGit(["merge", "--ff-only", remoteSha], cwd);
        if (merged.code !== 0) {
          throw new Error(`git merge --ff-only for ${branch} failed: ${failureDetail(merged)}`);
        }
      } else {
        const updated = await runGit(["branch", "-f", branch, remoteSha], cwd);
        if (updated.code !== 0) {
          throw new Error(`git branch -f ${branch} failed: ${failureDetail(updated)}`);
        }
      }
      return;
    }
    if (await this.isAncestor(cwd, remoteSha, localSha)) {
      throw new Error(
        `Local branch '${branch}' is ahead of '${remote}/${branch}'; refusing to sync.`,
      );
    }
    throw new Error(
      `Local branch '${branch}' has diverged from '${remote}/${branch}'; refusing to sync.`,
    );
  }
}
