import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

type FakePullRequestState = "open" | "merged" | "closed";

interface FakePullRequest {
  number: number;
  url: string;
  repository: string;
  head: string;
  base: string;
  headOid: string;
  title: string;
  body: string;
  state: FakePullRequestState;
  mergeCommit: { oid: string } | null;
}

interface FakeState {
  nextNumber: number;
  pullRequests: FakePullRequest[];
  comments: FakeComment[];
}

interface FakeComment {
  number: number;
  repository: string;
  body: string;
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function git(args: string[], cwd: string): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    fail(`fake gh git ${args.join(" ")} failed: ${(err.stderr ?? err.message ?? "").trim()}`);
  }
}

function gitSucceeds(args: string[], cwd: string): boolean {
  try {
    execFileSync("git", args, { cwd, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function gitDir(cwd: string): string {
  return git(["rev-parse", "--git-dir"], cwd);
}

function statePath(cwd: string): string {
  return join(resolve(cwd, gitDir(cwd)), "loomcode-fake-gh.json");
}

function loadState(cwd: string): FakeState {
  const path = statePath(cwd);
  if (!existsSync(path)) {
    return { nextNumber: 1, pullRequests: [], comments: [] };
  }
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<FakeState>;
  return {
    nextNumber: parsed.nextNumber ?? 1,
    pullRequests: (parsed.pullRequests ?? []).map((pr) => ({
      ...pr,
      state: pr.state ?? "open",
      mergeCommit: pr.mergeCommit ?? null,
    })),
    comments: parsed.comments ?? [],
  };
}

function saveState(cwd: string, state: FakeState): void {
  const path = statePath(cwd);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

function option(args: string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) {
    return null;
  }
  return args[index + 1] ?? null;
}

function readBody(args: string[]): string | null {
  const bodyFile = option(args, "--body-file");
  if (bodyFile !== null) {
    return bodyFile === "-" ? readFileSync(0, "utf8") : readFileSync(bodyFile, "utf8");
  }
  return option(args, "--body");
}

function repositorySlug(cwd: string, remote: string): string | null {
  let rawUrls: string[];
  try {
    rawUrls = execFileSync("git", ["remote", "get-url", "--all", remote], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
  } catch {
    return null;
  }
  const urls = new Set<string>();
  for (const url of rawUrls) {
    const insteadOf = /^(.*?)([^/\s]+)$/.exec(url);
    let rewritten = url;
    if (insteadOf !== null) {
      let best: { prefix: string; replacement: string } | null = null;
      try {
        const lines = execFileSync("git", ["config", "--get-regexp", "^url\\..*\\.insteadof$"], {
          cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }).split(/\r?\n/);
        for (const line of lines) {
          const match = /^url\.(.*)\.insteadof (.*)$/.exec(line.trim());
          if (match?.[1] === undefined || match[2] === undefined) continue;
          const replacement = match[1];
          const prefix = match[2];
          if (url.startsWith(prefix) && (best === null || prefix.length > best.prefix.length)) {
            best = { prefix, replacement };
          }
        }
      } catch {
        // No insteadOf rewrites.
      }
      if (best !== null) {
        rewritten = `${best.replacement}${url.slice(best.prefix.length)}`;
      }
    }
    urls.add(rewritten);
  }
  const slugs = new Set<string>();
  for (const url of urls) {
    const match =
      /^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url) ??
      /^(?:ssh:\/\/)?git@github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(url);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      slugs.add(`${match[1]}/${match[2]}`.toLowerCase());
    }
  }
  if (slugs.size !== 1) {
    return null;
  }
  return [...slugs][0] as string;
}

function requireRepository(cwd: string, args: string[]): string | null {
  const requested = option(args, "--repo");
  if (requested === null) {
    return null;
  }
  let remotes: string[];
  try {
    remotes = execFileSync("git", ["remote"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return requested;
  }
  const slugs = remotes
    .map((remote) => repositorySlug(cwd, remote))
    .filter((slug): slug is string => slug !== null);
  if (slugs.length === 0) {
    return requested;
  }
  if (!slugs.includes(requested.toLowerCase())) {
    fail(`fake gh: repository ${requested} does not match any configured remote`);
  }
  return requested;
}

function remoteFor(cwd: string, base: string): string {
  try {
    const configured = execFileSync("git", ["config", "--get", `branch.${base}.remote`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (configured.length > 0 && configured !== ".") {
      return configured;
    }
  } catch {
    // Fall back to the first configured remote below.
  }
  const remotes = git(["remote"], cwd)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const first = remotes[0];
  if (first === undefined) {
    fail("fake gh: repository has no Git remote");
  }
  return first;
}

function remoteSha(cwd: string, remote: string, ref: string): string | null {
  const output = git(["ls-remote", remote, ref], cwd);
  const line = output.split(/\r?\n/)[0];
  if (line === undefined || line.length === 0) {
    return null;
  }
  const sha = line.split(/\s+/)[0];
  return sha ?? null;
}

function listPullRequests(args: string[]): void {
  requireRepository(process.cwd(), args);
  const override = process.env.FAKE_GH_LIST_STDOUT;
  if (override !== undefined) {
    process.stdout.write(override);
    return;
  }
  const head = option(args, "--head");
  const base = option(args, "--base");
  const requestedState = option(args, "--state") ?? "open";
  if (!["open", "merged", "closed", "all"].includes(requestedState)) {
    process.stdout.write("[]\n");
    return;
  }
  const state = loadState(process.cwd());
  const matches = state.pullRequests
    .filter(
      (pr) =>
        (requestedState === "all" || pr.state === requestedState) &&
        (head === null || pr.head === head) &&
        (base === null || pr.base === base),
    )
    .map((pr) => ({
      number: pr.number,
      url: pr.url,
      state: pr.state.toUpperCase(),
      headRefName: pr.head,
      baseRefName: pr.base,
      isCrossRepository: false,
      mergeCommit: pr.mergeCommit ?? null,
    }));
  process.stdout.write(`${JSON.stringify(matches)}\n`);
}

function viewPullRequest(args: string[]): void {
  const override = process.env.FAKE_GH_VIEW_STDOUT;
  if (override !== undefined) {
    process.stdout.write(override);
    return;
  }
  const cwd = process.cwd();
  const repository = requireRepository(cwd, args);
  const number = Number(args[0]);
  if (!Number.isInteger(number) || number <= 0) {
    fail("fake gh pr view: missing pull request number");
  }
  const state = loadState(cwd);
  const pr = state.pullRequests.find((candidate) => candidate.number === number);
  if (pr === undefined) {
    fail(`fake gh pr view: no pull request #${number}`);
  }
  if (repository !== null && pr.repository.toLowerCase() !== repository.toLowerCase()) {
    fail(`fake gh pr view: pull request #${number} belongs to ${pr.repository}, not ${repository}`);
  }
  process.stdout.write(
    `${JSON.stringify({
      number: pr.number,
      url: pr.url,
      state: pr.state.toUpperCase(),
      headRefName: pr.head,
      baseRefName: pr.base,
      headRefOid: pr.headOid,
      mergeCommit: pr.mergeCommit ?? null,
      isCrossRepository: false,
    })}\n`,
  );
}

function createPullRequest(args: string[]): void {
  const override = process.env.FAKE_GH_CREATE_STDOUT;
  if (override !== undefined) {
    process.stdout.write(override);
    return;
  }
  const cwd = process.cwd();
  const repository = requireRepository(cwd, args);
  const base = option(args, "--base");
  const head = option(args, "--head");
  if (base === null || head === null) {
    fail("fake gh pr create: --base and --head are required");
  }
  const remote = remoteFor(cwd, base);
  const headOid = remoteSha(cwd, remote, `refs/heads/${head}`);
  if (headOid === null) {
    fail(`fake gh pr create: remote branch ${head} does not exist`);
  }
  const baseOid = remoteSha(cwd, remote, `refs/heads/${base}`);
  if (baseOid === null) {
    fail(`fake gh pr create: remote base branch ${base} does not exist`);
  }
  if (gitSucceeds(["merge-base", "--is-ancestor", headOid, baseOid], cwd)) {
    fail(`fake gh pr create: head branch ${head} has no new commits relative to ${base}`);
  }
  const state = loadState(cwd);
  if (
    state.pullRequests.some(
      (candidate) =>
        candidate.state === "open" && candidate.head === head && candidate.base === base,
    )
  ) {
    fail(`fake gh pr create: a pull request for ${head} -> ${base} already exists`);
  }
  const number = state.nextNumber;
  state.nextNumber += 1;
  const url = `https://github.com/acme/loomcode/pull/${number}`;
  const title = option(args, "--title") ?? "";
  const body = readBody(args) ?? "";
  state.pullRequests.push({
    number,
    url,
    repository: repository ?? "acme/loomcode",
    head,
    base,
    headOid,
    title,
    body,
    state: "open",
    mergeCommit: null,
  });
  saveState(cwd, state);
  process.stdout.write(`${url}\n`);
}

function editPullRequest(args: string[]): void {
  const cwd = process.cwd();
  const repository = requireRepository(cwd, args);
  const number = Number(args[0]);
  if (!Number.isInteger(number) || number <= 0) {
    fail("fake gh pr edit: missing pull request number");
  }
  const title = option(args, "--title");
  const body = readBody(args);
  if (title === null || body === null) {
    fail("fake gh pr edit: --title and --body (or --body-file) are required");
  }
  const state = loadState(cwd);
  const pr = state.pullRequests.find((candidate) => candidate.number === number);
  if (pr === undefined || pr.state !== "open") {
    fail(`fake gh pr edit: no open pull request #${number}`);
  }
  if (repository !== null && pr.repository.toLowerCase() !== repository.toLowerCase()) {
    fail(`fake gh pr edit: pull request #${number} belongs to ${pr.repository}, not ${repository}`);
  }
  pr.title = title;
  pr.body = body;
  saveState(cwd, state);
  process.stdout.write(`Edited pull request #${number}\n`);
}

function addPullRequestComment(args: string[]): void {
  const cwd = process.cwd();
  const repository = requireRepository(cwd, args);
  const number = Number(args[0]);
  if (!Number.isInteger(number) || number <= 0) {
    fail("fake gh pr comment: missing pull request number");
  }
  const body = readBody(args);
  if (body === null) {
    fail("fake gh pr comment: --body (or --body-file) is required");
  }
  const state = loadState(cwd);
  const pr = state.pullRequests.find((candidate) => candidate.number === number);
  if (pr === undefined || pr.state !== "open") {
    fail(`fake gh pr comment: no open pull request #${number}`);
  }
  if (repository !== null && pr.repository.toLowerCase() !== repository.toLowerCase()) {
    fail(
      `fake gh pr comment: pull request #${number} belongs to ${pr.repository}, not ${repository}`,
    );
  }
  state.comments.push({ number, repository: pr.repository, body });
  saveState(cwd, state);
  process.stdout.write(
    `https://github.com/${pr.repository}/pull/${number}#issuecomment-${state.comments.length}\n`,
  );
}

function mergePullRequest(args: string[]): void {
  const cwd = process.cwd();
  const repository = requireRepository(cwd, args);
  const number = Number(args[0]);
  if (!Number.isInteger(number) || number <= 0) {
    fail("fake gh pr merge: missing pull request number");
  }
  if (!args.includes("--merge")) {
    fail("fake gh pr merge: expected --merge");
  }
  const state = loadState(cwd);
  const pr = state.pullRequests.find((candidate) => candidate.number === number);
  if (pr === undefined || pr.state !== "open") {
    fail(`fake gh pr merge: no open pull request #${number}`);
  }
  if (repository !== null && pr.repository.toLowerCase() !== repository.toLowerCase()) {
    fail(
      `fake gh pr merge: pull request #${number} belongs to ${pr.repository}, not ${repository}`,
    );
  }
  const remote = remoteFor(cwd, pr.base);
  const headNow = remoteSha(cwd, remote, `refs/heads/${pr.head}`);
  if (headNow === null) {
    fail(`fake gh pr merge: remote head branch ${pr.head} does not exist`);
  }
  const expectedHead = option(args, "--match-head-commit");
  if (expectedHead !== null && expectedHead !== headNow) {
    fail(`fake gh pr merge: head commit ${expectedHead} does not match ${headNow}`);
  }
  const baseOid = remoteSha(cwd, remote, `refs/heads/${pr.base}`);
  if (baseOid === null) {
    fail(`fake gh pr merge: remote base branch ${pr.base} does not exist`);
  }
  const tree = git(["merge-tree", "--write-tree", baseOid, headNow], cwd).split(/\r?\n/)[0];
  if (tree === undefined || tree.length === 0) {
    fail("fake gh pr merge: merge-tree did not produce a tree");
  }
  const mergeOid = git(
    [
      "commit-tree",
      tree,
      "-p",
      baseOid,
      "-p",
      headNow,
      "-m",
      `Merge pull request #${pr.number} from ${pr.head}`,
    ],
    cwd,
  );
  git(["push", "-q", remote, `${mergeOid}:refs/heads/${pr.base}`], cwd);
  pr.headOid = headNow;
  pr.state = "merged";
  pr.mergeCommit = { oid: mergeOid };
  saveState(cwd, state);
  process.stdout.write(`Merged pull request #${number}\n`);
}

function main(argv: string[]): void {
  const logPath = process.env.FAKE_GH_LOG;
  if (logPath !== undefined) {
    appendFileSync(logPath, `${JSON.stringify({ cwd: process.cwd(), args: argv })}\n`);
  }
  const [command, subcommand, ...rest] = argv;
  if (command !== "pr" || subcommand === undefined) {
    fail(`fake gh: unsupported command ${argv.join(" ")}`);
  }
  if (process.env.FAKE_GH_FAIL === subcommand) {
    const mode = process.env.FAKE_GH_FAIL_MODE;
    const message = process.env.FAKE_GH_FAIL_MESSAGE ?? `fake gh simulated ${subcommand} failure`;
    if (mode === "silent") {
      process.exit(1);
    }
    if (mode === "stdout") {
      process.stdout.write(`${message}\n`);
      process.exit(1);
    }
    fail(message);
  }
  if (subcommand === "list") {
    listPullRequests(rest);
    return;
  }
  if (subcommand === "view") {
    viewPullRequest(rest);
    return;
  }
  if (subcommand === "create") {
    createPullRequest(rest);
    return;
  }
  if (subcommand === "edit") {
    editPullRequest(rest);
    return;
  }
  if (subcommand === "comment") {
    addPullRequestComment(rest);
    return;
  }
  if (subcommand === "merge") {
    mergePullRequest(rest);
    return;
  }
  fail(`fake gh: unsupported subcommand ${subcommand}`);
}

if (process.argv[1] !== undefined && /fake-gh\.ts$/.test(process.argv[1])) {
  main(process.argv.slice(2));
}
