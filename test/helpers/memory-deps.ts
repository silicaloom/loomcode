import type { FsEntryKind, FsPort } from "../../src/ports/fs.ts";
import type {
  AddPullRequestCommentInput,
  CreatePullRequestInput,
  FindOpenPullRequestInput,
  GitHubPort,
  MergePullRequestInput,
  PullRequestRef,
  UpdatePullRequestInput,
} from "../../src/ports/github.ts";
import type { ClockPort } from "../../src/ports/clock.ts";
import type {
  GitCommit,
  GitPort,
  GitRemote,
  GitTag,
  WorkingTreeChange,
} from "../../src/ports/git.ts";
import type { ProcessPort, ProcessResult } from "../../src/ports/process.ts";

function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

export class InMemoryFs implements FsPort {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  readonly symlinks = new Map<string, string>();
  readonly writeLog: string[] = [];
  readonly removeLog: string[] = [];
  writeError: string | null = null;
  entryKindError: string | null = null;
  readError: string | null = null;
  mkdirError: string | null = null;

  seedFile(path: string, content: string): void {
    const normalized = stripTrailingSlash(path);
    this.symlinks.delete(normalized);
    this.files.set(normalized, content);
    this.seedDir(normalized.split("/").slice(0, -1).join("/") || "/");
  }

  seedSymlink(path: string, target: string): void {
    const normalized = stripTrailingSlash(path);
    this.files.delete(normalized);
    this.symlinks.set(normalized, target);
    this.seedDir(normalized.split("/").slice(0, -1).join("/") || "/");
  }

  removeFile(path: string): void {
    const normalized = stripTrailingSlash(path);
    this.files.delete(normalized);
    this.symlinks.delete(normalized);
  }

  seedDir(path: string): void {
    let current = stripTrailingSlash(path);
    while (current.length > 0) {
      this.dirs.add(current);
      if (current === "/") break;
      current = current.split("/").slice(0, -1).join("/");
    }
  }

  async entryKind(path: string): Promise<FsEntryKind> {
    if (this.entryKindError !== null) {
      throw new Error(this.entryKindError);
    }
    const normalized = stripTrailingSlash(path);
    if (this.symlinks.has(normalized)) return "symlink";
    if (this.files.has(normalized)) return "file";
    if (this.dirs.has(normalized)) return "directory";
    return "missing";
  }

  async readFile(path: string): Promise<string> {
    if (this.readError !== null) {
      throw new Error(this.readError);
    }
    const normalized = stripTrailingSlash(path);
    const content = this.files.get(normalized);
    if (content === undefined) {
      throw new Error(`ENOENT: no such file or directory '${path}'`);
    }
    return content;
  }

  async writeFile(path: string, content: string): Promise<void> {
    if (this.writeError !== null) {
      throw new Error(this.writeError);
    }
    const normalized = stripTrailingSlash(path);
    this.symlinks.delete(normalized);
    this.files.set(normalized, content);
    this.writeLog.push(normalized);
    this.seedDir(normalized.split("/").slice(0, -1).join("/") || "/");
  }

  async mkdir(path: string): Promise<void> {
    if (this.mkdirError !== null) {
      throw new Error(this.mkdirError);
    }
    this.seedDir(path);
  }

  async remove(path: string): Promise<void> {
    this.removeFile(path);
    this.removeLog.push(stripTrailingSlash(path));
  }

  file(path: string): string | undefined {
    return this.files.get(stripTrailingSlash(path));
  }
}

export interface InMemoryGitOptions {
  currentBranch?: string | null;
  branchNames?: string[];
  workingTreeClean?: boolean;
  remotes?: GitRemote[];
  trackedFiles?: string[];
  tags?: GitTag[];
  refs?: Record<string, string>;
  historyCommits?: GitCommit[];
  reachableShas?: string[];
  changedPaths?: Record<string, string[]>;
  workingTreeChanges?: WorkingTreeChange[];
}

export interface InMemoryGitCalls {
  getRepositoryRoot: string[];
  getRemotes: string[];
  getCurrentBranch: string[];
  getBranchNames: Array<{ cwd: string; remote: string | null }>;
  fetchRemote: Array<{ cwd: string; remote: string }>;
  isWorkingTreeClean: string[];
  getWorkingTreeChanges: string[];
  isFileTracked: Array<{ cwd: string; path: string }>;
  isFileCommittedClean: Array<{ cwd: string; path: string }>;
  commitFile: Array<{ cwd: string; path: string; message: string }>;
  commitPaths: Array<{ cwd: string; paths: string[]; message: string }>;
  pushBranch: Array<{ cwd: string; remote: string; branch: string }>;
  deleteRemoteBranch: Array<{ cwd: string; remote: string; branch: string }>;
  getRemoteTags: Array<{ cwd: string; remote: string }>;
  getRemoteBranchSha: Array<{ cwd: string; remote: string; branch: string }>;
  readFileAtRef: Array<{ cwd: string; ref: string; path: string }>;
  resolveRef: Array<{ cwd: string; ref: string }>;
  isAncestor: Array<{ cwd: string; ancestor: string; descendant: string }>;
  getFirstParentCommits: Array<{ cwd: string; toRef: string; excludeRef: string | null }>;
  getChangedPaths: Array<{ cwd: string; fromRef: string; toRef: string }>;
  getDiff: Array<{ cwd: string; fromRef: string; toRef: string }>;
  createLocalBranch: Array<{ cwd: string; branch: string; startRef: string }>;
  createAndSwitchBranch: Array<{ cwd: string; branch: string; startRef: string }>;
  switchBranch: Array<{ cwd: string; branch: string }>;
  forceSwitchBranch: Array<{ cwd: string; branch: string }>;
  deleteLocalBranch: Array<{ cwd: string; branch: string }>;
  syncBranchFromRemote: Array<{ cwd: string; remote: string; branch: string }>;
}

export class InMemoryGit implements GitPort {
  readonly root: string | null;
  readonly remoteUrls: string[];
  readonly remotes: GitRemote[];
  readonly trackedFiles: Set<string>;
  readonly dirtyFiles = new Set<string>();
  readonly workingTreeChanges: WorkingTreeChange[];
  readonly tags: GitTag[];
  readonly refs = new Map<string, string>();
  readonly historyCommits: GitCommit[];
  readonly reachableShas: Set<string>;
  readonly changedPathsByRange = new Map<string, string[]>();
  readonly diffsByRange = new Map<string, string>();
  readonly filesAtRef = new Map<string, string>();
  currentBranch: string | null;
  branchNames: string[];
  workingTreeClean: boolean;
  workingTreeChangesError: string | null = null;
  commitPathsError: string | null = null;
  forceSwitchError: string | null = null;
  rootError: string | null = null;
  remotesError: string | null = null;
  currentBranchError: string | null = null;
  workingTreeCleanError: string | null = null;
  trackedError: string | null = null;
  committedCleanError: string | null = null;
  diffError: string | null = null;
  changedPathsError: string | null = null;
  commitError: string | null = null;
  fetchError: string | null = null;
  pushError: string | null = null;
  deleteRemoteError: string | null = null;
  tagError: string | null = null;
  remoteBranchShaError: string | null = null;
  readFileAtRefError: string | null = null;
  resolveRefError: string | null = null;
  ancestorError: string | null = null;
  historyError: string | null = null;
  syncError: string | null = null;
  branchNamesError: string | null = null;
  createBranchError: string | null = null;
  createAndSwitchError: string | null = null;
  switchError: string | null = null;
  deleteBranchError: string | null = null;
  private commitCount = 0;
  readonly calls: InMemoryGitCalls = {
    getRepositoryRoot: [],
    getRemotes: [],
    getCurrentBranch: [],
    getBranchNames: [],
    fetchRemote: [],
    isWorkingTreeClean: [],
    getWorkingTreeChanges: [],
    isFileTracked: [],
    isFileCommittedClean: [],
    commitFile: [],
    commitPaths: [],
    pushBranch: [],
    deleteRemoteBranch: [],
    getRemoteTags: [],
    getRemoteBranchSha: [],
    readFileAtRef: [],
    resolveRef: [],
    isAncestor: [],
    getFirstParentCommits: [],
    getChangedPaths: [],
    getDiff: [],
    createLocalBranch: [],
    createAndSwitchBranch: [],
    switchBranch: [],
    forceSwitchBranch: [],
    deleteLocalBranch: [],
    syncBranchFromRemote: [],
  };

  constructor(root: string | null, remoteUrls: string[], options: InMemoryGitOptions = {}) {
    this.root = root;
    this.remoteUrls = remoteUrls;
    this.remotes =
      options.remotes ??
      remoteUrls.map((url, index) => ({
        name: index === 0 ? "origin" : `remote${index}`,
        fetchUrls: [url],
        pushUrls: [url],
      }));
    this.trackedFiles = new Set(options.trackedFiles ?? []);
    this.currentBranch = options.currentBranch === undefined ? "main" : options.currentBranch;
    this.branchNames = options.branchNames ?? ["main"];
    this.workingTreeClean = options.workingTreeClean ?? true;
    this.workingTreeChanges = (options.workingTreeChanges ?? []).map((change) => ({ ...change }));
    this.tags = (options.tags ?? []).map((tag) => ({ ...tag }));
    this.historyCommits = (options.historyCommits ?? []).map((commit) => ({
      sha: commit.sha,
      parents: [...commit.parents],
      message: commit.message,
    }));
    this.reachableShas = new Set(options.reachableShas ?? []);
    for (const [range, paths] of Object.entries(options.changedPaths ?? {})) {
      this.changedPathsByRange.set(range, [...paths]);
    }
    for (const [ref, sha] of Object.entries(options.refs ?? {})) {
      this.refs.set(ref, sha);
    }
  }

  async getRepositoryRoot(cwd: string): Promise<string | null> {
    this.calls.getRepositoryRoot.push(cwd);
    if (this.rootError !== null) {
      throw new Error(this.rootError);
    }
    return this.root;
  }

  async getRemotes(cwd: string): Promise<GitRemote[]> {
    this.calls.getRemotes.push(cwd);
    if (this.remotesError !== null) {
      throw new Error(this.remotesError);
    }
    return this.remotes.map((remote) => ({ ...remote }));
  }

  async getCurrentBranch(cwd: string): Promise<string | null> {
    this.calls.getCurrentBranch.push(cwd);
    if (this.currentBranchError !== null) {
      throw new Error(this.currentBranchError);
    }
    return this.currentBranch;
  }

  async getBranchNames(cwd: string, remote?: string): Promise<string[]> {
    this.calls.getBranchNames.push({ cwd, remote: remote ?? null });
    if (this.branchNamesError !== null) {
      throw new Error(this.branchNamesError);
    }
    return [...this.branchNames];
  }

  async fetchRemote(cwd: string, remote: string): Promise<void> {
    this.calls.fetchRemote.push({ cwd, remote });
    if (this.fetchError !== null) {
      throw new Error(this.fetchError);
    }
  }

  async isWorkingTreeClean(cwd: string): Promise<boolean> {
    this.calls.isWorkingTreeClean.push(cwd);
    if (this.workingTreeCleanError !== null) {
      throw new Error(this.workingTreeCleanError);
    }
    return this.workingTreeClean;
  }

  async getWorkingTreeChanges(cwd: string): Promise<WorkingTreeChange[]> {
    this.calls.getWorkingTreeChanges.push(cwd);
    if (this.workingTreeChangesError !== null) {
      throw new Error(this.workingTreeChangesError);
    }
    return this.workingTreeChanges.map((change) => ({ ...change }));
  }

  async isFileTracked(cwd: string, relativePath: string): Promise<boolean> {
    this.calls.isFileTracked.push({ cwd, path: relativePath });
    if (this.trackedError !== null) {
      throw new Error(this.trackedError);
    }
    return this.trackedFiles.has(relativePath);
  }

  async isFileCommittedClean(cwd: string, relativePath: string): Promise<boolean> {
    this.calls.isFileCommittedClean.push({ cwd, path: relativePath });
    if (this.committedCleanError !== null) {
      throw new Error(this.committedCleanError);
    }
    return this.trackedFiles.has(relativePath) && !this.dirtyFiles.has(relativePath);
  }

  private recordCommit(paths: string[]): void {
    for (const path of paths) {
      this.trackedFiles.add(path);
      this.dirtyFiles.delete(path);
      const index = this.workingTreeChanges.findIndex((change) => change.path === path);
      if (index !== -1) {
        this.workingTreeChanges.splice(index, 1);
      }
    }
    if (this.currentBranch !== null) {
      this.commitCount += 1;
      this.refs.set(`refs/heads/${this.currentBranch}`, `commit-${this.commitCount}`);
    }
  }

  async commitFile(cwd: string, relativePath: string, message: string): Promise<void> {
    this.calls.commitFile.push({ cwd, path: relativePath, message });
    if (this.commitError !== null) {
      throw new Error(this.commitError);
    }
    this.recordCommit([relativePath]);
  }

  async commitPaths(cwd: string, relativePaths: string[], message: string): Promise<void> {
    this.calls.commitPaths.push({ cwd, paths: [...relativePaths], message });
    if (this.commitError !== null) {
      throw new Error(this.commitError);
    }
    if (this.commitPathsError !== null) {
      throw new Error(this.commitPathsError);
    }
    this.recordCommit(relativePaths);
  }

  async pushBranch(cwd: string, remote: string, branch: string): Promise<void> {
    this.calls.pushBranch.push({ cwd, remote, branch });
    if (this.pushError !== null) {
      throw new Error(this.pushError);
    }
    const local = this.refs.get(`refs/heads/${branch}`);
    if (local !== undefined) {
      this.refs.set(`refs/remotes/${remote}/${branch}`, local);
    }
  }

  async deleteRemoteBranch(cwd: string, remote: string, branch: string): Promise<void> {
    this.calls.deleteRemoteBranch.push({ cwd, remote, branch });
    if (this.deleteRemoteError !== null) {
      throw new Error(this.deleteRemoteError);
    }
    const ref = `refs/remotes/${remote}/${branch}`;
    if (!this.refs.delete(ref)) {
      throw new Error(`remote branch ${remote}/${branch} does not exist`);
    }
  }

  async getRemoteTags(cwd: string, remote: string): Promise<GitTag[]> {
    this.calls.getRemoteTags.push({ cwd, remote });
    if (this.tagError !== null) {
      throw new Error(this.tagError);
    }
    return this.tags.map((tag) => ({ ...tag }));
  }

  async getRemoteBranchSha(cwd: string, remote: string, branch: string): Promise<string | null> {
    this.calls.getRemoteBranchSha.push({ cwd, remote, branch });
    if (this.remoteBranchShaError !== null) {
      throw new Error(this.remoteBranchShaError);
    }
    return this.refs.get(`refs/remotes/${remote}/${branch}`) ?? null;
  }

  setFileAtRef(ref: string, relativePath: string, content: string): void {
    this.filesAtRef.set(`${ref}:${relativePath}`, content);
  }

  async readFileAtRef(cwd: string, ref: string, relativePath: string): Promise<string | null> {
    this.calls.readFileAtRef.push({ cwd, ref, path: relativePath });
    if (this.readFileAtRefError !== null) {
      throw new Error(this.readFileAtRefError);
    }
    return this.filesAtRef.get(`${ref}:${relativePath}`) ?? null;
  }

  async resolveRef(cwd: string, ref: string): Promise<string | null> {
    this.calls.resolveRef.push({ cwd, ref });
    if (this.resolveRefError !== null) {
      throw new Error(this.resolveRefError);
    }
    return this.refs.get(ref) ?? null;
  }

  async isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
    this.calls.isAncestor.push({ cwd, ancestor, descendant });
    if (this.ancestorError !== null) {
      throw new Error(this.ancestorError);
    }
    return ancestor === descendant || this.reachableShas.has(ancestor);
  }

  async getFirstParentCommits(
    cwd: string,
    toRef: string,
    excludeRef?: string,
  ): Promise<GitCommit[]> {
    this.calls.getFirstParentCommits.push({
      cwd,
      toRef,
      excludeRef: excludeRef ?? null,
    });
    if (this.historyError !== null) {
      throw new Error(this.historyError);
    }
    return this.historyCommits.map((commit) => ({
      sha: commit.sha,
      parents: [...commit.parents],
      message: commit.message,
    }));
  }

  async getChangedPaths(cwd: string, fromRef: string, toRef: string): Promise<string[]> {
    this.calls.getChangedPaths.push({ cwd, fromRef, toRef });
    if (this.changedPathsError !== null) {
      throw new Error(this.changedPathsError);
    }
    return [...(this.changedPathsByRange.get(`${fromRef}...${toRef}`) ?? [])];
  }

  setDiff(fromRef: string, toRef: string, diff: string): void {
    this.diffsByRange.set(`${fromRef}...${toRef}`, diff);
  }

  async getDiff(cwd: string, fromRef: string, toRef: string): Promise<string> {
    this.calls.getDiff.push({ cwd, fromRef, toRef });
    if (this.diffError !== null) {
      throw new Error(this.diffError);
    }
    return this.diffsByRange.get(`${fromRef}...${toRef}`) ?? "";
  }

  async createLocalBranch(cwd: string, branch: string, startRef: string): Promise<void> {
    this.calls.createLocalBranch.push({ cwd, branch, startRef });
    if (this.createBranchError !== null) {
      throw new Error(this.createBranchError);
    }
    const ref = `refs/heads/${branch}`;
    if (this.refs.has(ref)) {
      throw new Error(`branch ${branch} already exists`);
    }
    const start = this.refs.get(`refs/heads/${startRef}`) ?? this.refs.get(startRef) ?? startRef;
    this.refs.set(ref, start);
  }

  async createAndSwitchBranch(cwd: string, branch: string, startRef: string): Promise<void> {
    this.calls.createAndSwitchBranch.push({ cwd, branch, startRef });
    if (this.createAndSwitchError !== null) {
      throw new Error(this.createAndSwitchError);
    }
    const ref = `refs/heads/${branch}`;
    if (this.refs.has(ref)) {
      throw new Error(`branch ${branch} already exists`);
    }
    const start = this.refs.get(`refs/heads/${startRef}`) ?? this.refs.get(startRef) ?? startRef;
    this.refs.set(ref, start);
    this.currentBranch = branch;
  }

  async switchBranch(cwd: string, branch: string): Promise<void> {
    this.calls.switchBranch.push({ cwd, branch });
    if (this.switchError !== null) {
      throw new Error(this.switchError);
    }
    if (!this.refs.has(`refs/heads/${branch}`)) {
      throw new Error(`branch ${branch} does not exist`);
    }
    this.currentBranch = branch;
  }

  async forceSwitchBranch(cwd: string, branch: string): Promise<void> {
    this.calls.forceSwitchBranch.push({ cwd, branch });
    if (this.forceSwitchError !== null) {
      throw new Error(this.forceSwitchError);
    }
    if (!this.refs.has(`refs/heads/${branch}`)) {
      throw new Error(`branch ${branch} does not exist`);
    }
    this.currentBranch = branch;
  }

  async deleteLocalBranch(cwd: string, branch: string): Promise<void> {
    this.calls.deleteLocalBranch.push({ cwd, branch });
    if (this.deleteBranchError !== null) {
      throw new Error(this.deleteBranchError);
    }
    if (this.currentBranch === branch) {
      throw new Error(`cannot delete checked out branch ${branch}`);
    }
    const ref = `refs/heads/${branch}`;
    if (!this.refs.delete(ref)) {
      throw new Error(`branch ${branch} does not exist`);
    }
  }

  async syncBranchFromRemote(cwd: string, remote: string, branch: string): Promise<void> {
    this.calls.syncBranchFromRemote.push({ cwd, remote, branch });
    if (this.syncError !== null) {
      throw new Error(this.syncError);
    }
    const remoteSha = this.refs.get(`refs/remotes/${remote}/${branch}`);
    if (remoteSha === undefined) {
      throw new Error(`Remote branch '${remote}/${branch}' not found.`);
    }
    const localRef = `refs/heads/${branch}`;
    const localSha = this.refs.get(localRef);
    if (localSha === undefined || localSha === remoteSha) {
      this.refs.set(localRef, remoteSha);
      return;
    }
    if (this.reachableShas.has(localSha)) {
      this.refs.set(localRef, remoteSha);
      return;
    }
    if (this.reachableShas.has(remoteSha)) {
      throw new Error(
        `Local branch '${branch}' is ahead of '${remote}/${branch}'; refusing to sync.`,
      );
    }
    throw new Error(
      `Local branch '${branch}' has diverged from '${remote}/${branch}'; refusing to sync.`,
    );
  }
}

export interface InMemoryGitHubCalls {
  findOpenPullRequest: Array<{ cwd: string; input: FindOpenPullRequestInput }>;
  createPullRequest: Array<{ cwd: string; input: CreatePullRequestInput }>;
  updatePullRequest: Array<{ cwd: string; input: UpdatePullRequestInput }>;
  mergePullRequest: Array<{ cwd: string; input: MergePullRequestInput }>;
  addPullRequestComment: Array<{ cwd: string; input: AddPullRequestCommentInput }>;
}

export interface StoredPullRequest extends PullRequestRef {
  repository: string;
  head: string;
  base: string;
  title: string;
  body: string;
}

export class InMemoryGitHub implements GitHubPort {
  readonly openPullRequests: StoredPullRequest[] = [];
  readonly comments: AddPullRequestCommentInput[] = [];
  findError: string | null = null;
  createError: string | null = null;
  updateError: string | null = null;
  mergeError: string | null = null;
  commentError: string | null = null;
  nextNumber = 1;
  prUrlPrefix = "https://github.com/acme/demo/pull";
  readonly calls: InMemoryGitHubCalls = {
    findOpenPullRequest: [],
    createPullRequest: [],
    updatePullRequest: [],
    mergePullRequest: [],
    addPullRequestComment: [],
  };

  async findOpenPullRequest(
    cwd: string,
    input: FindOpenPullRequestInput,
  ): Promise<PullRequestRef | null> {
    this.calls.findOpenPullRequest.push({ cwd, input });
    if (this.findError !== null) {
      throw new Error(this.findError);
    }
    const match = this.openPullRequests.find(
      (pr) =>
        pr.repository.toLowerCase() === input.repository.toLowerCase() &&
        pr.head === input.head &&
        pr.base === input.base,
    );
    return match === undefined ? null : { number: match.number, url: match.url };
  }

  async createPullRequest(cwd: string, input: CreatePullRequestInput): Promise<PullRequestRef> {
    this.calls.createPullRequest.push({ cwd, input });
    if (this.createError !== null) {
      throw new Error(this.createError);
    }
    const existing = this.openPullRequests.find(
      (pr) =>
        pr.repository.toLowerCase() === input.repository.toLowerCase() &&
        pr.head === input.head &&
        pr.base === input.base,
    );
    if (existing !== undefined) {
      throw new Error(
        `a pull request for ${input.head} -> ${input.base} already exists (#${existing.number})`,
      );
    }
    const number = this.nextNumber;
    this.nextNumber += 1;
    const pr: StoredPullRequest = {
      number,
      url: `${this.prUrlPrefix}/${number}`,
      repository: input.repository,
      head: input.head,
      base: input.base,
      title: input.title,
      body: input.body,
    };
    this.openPullRequests.push(pr);
    return { number, url: pr.url };
  }

  async updatePullRequest(cwd: string, input: UpdatePullRequestInput): Promise<void> {
    this.calls.updatePullRequest.push({ cwd, input });
    if (this.updateError !== null) {
      throw new Error(this.updateError);
    }
    const pr = this.openPullRequests.find(
      (candidate) =>
        candidate.number === input.number &&
        candidate.repository.toLowerCase() === input.repository.toLowerCase(),
    );
    if (pr === undefined) {
      throw new Error(`no open pull request #${input.number} in ${input.repository}`);
    }
    pr.title = input.title;
    pr.body = input.body;
  }

  async mergePullRequest(cwd: string, input: MergePullRequestInput): Promise<void> {
    this.calls.mergePullRequest.push({ cwd, input });
    if (this.mergeError !== null) {
      throw new Error(this.mergeError);
    }
    const index = this.openPullRequests.findIndex((pr) => pr.number === input.number);
    if (index !== -1) {
      this.openPullRequests.splice(index, 1);
    }
  }

  async addPullRequestComment(cwd: string, input: AddPullRequestCommentInput): Promise<void> {
    this.calls.addPullRequestComment.push({ cwd, input });
    if (this.commentError !== null) {
      throw new Error(this.commentError);
    }
    const pr = this.openPullRequests.find(
      (candidate) =>
        candidate.number === input.number &&
        candidate.repository.toLowerCase() === input.repository.toLowerCase(),
    );
    if (pr === undefined) {
      throw new Error(`no open pull request #${input.number} in ${input.repository}`);
    }
    this.comments.push({ ...input });
  }
}

export class InMemoryClock implements ClockPort {
  current: string;

  constructor(current = "2026-12-29T08:00:00.000Z") {
    this.current = current;
  }

  now(): string {
    return this.current;
  }
}

export interface InMemoryProcessStep {
  result?: Partial<ProcessResult>;
  error?: string;
  after?: () => void | Promise<void>;
}

export class InMemoryProcess implements ProcessPort {
  readonly calls: Array<{ cwd: string; command: string }> = [];
  private readonly steps = new Map<string, InMemoryProcessStep[]>();
  defaultExitCode: number | null = 0;

  on(command: string, step: InMemoryProcessStep): this {
    const queue = this.steps.get(command) ?? [];
    queue.push(step);
    this.steps.set(command, queue);
    return this;
  }

  async run(cwd: string, command: string): Promise<ProcessResult> {
    this.calls.push({ cwd, command });
    const queue = this.steps.get(command);
    const step = queue?.shift();
    if (step?.after !== undefined) {
      await step.after();
    }
    if (step?.error !== undefined) {
      throw new Error(step.error);
    }
    const exitCode =
      step?.result?.exitCode !== undefined ? step.result.exitCode : this.defaultExitCode;
    return {
      exitCode,
      stdoutDigest: step?.result?.stdoutDigest ?? "a".repeat(64),
      stderrDigest: step?.result?.stderrDigest ?? "b".repeat(64),
    };
  }
}
