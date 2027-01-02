import { readFile } from "node:fs/promises";
import { ClockSystem } from "./adapters/clock-system.ts";
import { FsNode } from "./adapters/fs-node.ts";
import { GhCli } from "./adapters/gh-cli.ts";
import { ProcessNode } from "./adapters/process-node.ts";
import { GitCli } from "./adapters/git-cli.ts";
import { approveProject, checkApproval } from "./app/approve.ts";
import { initProject } from "./app/init.ts";
import { mergeStory } from "./app/merge.ts";
import { openDocsPullRequest, openStoryPullRequest } from "./app/pr.ts";
import { pushBranch } from "./app/push.ts";
import { getReviewStatus, openReviewRound } from "./app/review.ts";
import { readState } from "./app/state-file.ts";
import { abortStory, startStory, type StoryOptions } from "./app/story.ts";
import { verifyRedStory, verifyStory } from "./app/verify.ts";
import type { CheckInput } from "./core/config.ts";
import { formatCheckStatus } from "./core/evidence.ts";
import { ensureClaudeSettings, shouldSkipClaudeSettings } from "./hosts/claude-code/settings.ts";
import type { FsPort } from "./ports/fs.ts";
import type { GitPort } from "./ports/git.ts";

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const USAGE = [
  "Usage: loomcode <command> [options]",
  "",
  "Commands:",
  "  init             Initialize LoomCode in the current repository",
  "  approve          Record content-hash approval (developer-only)",
  "  approval-status  Report derived approval state (read-only)",
  "  story            Start the next backlog story on a task branch, or abort it with --abort",
  "  verify           Run configured checks on a clean tree and record evidence",
  "  verify --red     Run only test checks and record failing red-test evidence",
  "  push             Run the pre-push secret scan and push the story or docs branch",
  "  pr               Open or update the story pull request with notes and evidence, or a docs-only pull request with --docs",
  "  review           Open a local review round and write its fixed review packet",
  "  review --status  Report the recorded review verdict and findings",
  "  merge            Merge the verified story pull request and clean up the task branches",
  "",
  "Verify options:",
  "  --red    Run only test checks and record failing red-test evidence (TDD red phase)",
  "",
  "Init options:",
  "  --check <kind>:<name>=<shell command>    Record a confirmed check (repeatable)",
  "                                           kind: test, lint, format, typecheck, coverage",
  "",
  "Story options:",
  "  --version <vX.Y.Z>    Next release version when creating a new release branch",
  "  --abort                Abort the active story, delete task branches, and clear state",
  "",
  "PR options:",
  "  --notes-file <path|->    Implementation notes and acceptance criteria mapping",
  "  --docs                   Open or update a docs-only pull request (no notes, evidence, or review)",
  "",
  "Review options:",
  "  --status                 Report the recorded review verdict instead of opening a round",
].join("\n");

type CheckArgResult = { ok: true; check: CheckInput } | { ok: false; error: string };

const CHECK_FORMAT = "<kind>:<name>=<command>";

function invalidCheckArg(raw: string): CheckArgResult {
  return { ok: false, error: `Invalid --check value '${raw}': expected ${CHECK_FORMAT}` };
}

function parseCheckArg(raw: string): CheckArgResult {
  const equalsIndex = raw.indexOf("=");
  if (equalsIndex === -1) {
    return invalidCheckArg(raw);
  }
  const left = raw.slice(0, equalsIndex);
  const command = raw.slice(equalsIndex + 1);
  const colonIndex = left.indexOf(":");
  if (colonIndex === -1) {
    return invalidCheckArg(raw);
  }
  return {
    ok: true,
    check: {
      kind: left.slice(0, colonIndex),
      name: left.slice(colonIndex + 1),
      command,
    },
  };
}

function parseInitArgs(
  args: string[],
): { ok: true; checks: CheckInput[] } | { ok: false; error: string } {
  const checks: CheckInput[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== "--check") {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    const value = args[index + 1];
    if (value === undefined) {
      return { ok: false, error: `Missing value for --check: expected ${CHECK_FORMAT}` };
    }
    const parsed = parseCheckArg(value);
    if (!parsed.ok) {
      return parsed;
    }
    checks.push(parsed.check);
    index += 1;
  }
  return { ok: true, checks };
}

function rejectOptions(args: string[]): string | null {
  const first = args[0];
  if (first !== undefined) {
    return `Unknown option: ${first}`;
  }
  return null;
}

type SettingsSkipDecision = { ok: true; skip: boolean } | { ok: false; message: string };

async function resolveSettingsSkip(
  fs: FsPort,
  git: GitPort,
  root: string,
  checksProvided: boolean,
): Promise<SettingsSkipDecision> {
  if (!checksProvided) {
    return { ok: true, skip: false };
  }
  let currentBranch: string | null;
  try {
    currentBranch = await git.getCurrentBranch(root);
  } catch (error) {
    return { ok: false, message: `Cannot determine current branch: ${errorDetail(error)}` };
  }
  if (currentBranch === null || !currentBranch.startsWith("task/")) {
    return { ok: true, skip: false };
  }
  const stateResult = await readState(fs, root);
  if (!stateResult.ok) {
    return { ok: false, message: stateResult.message };
  }
  return {
    ok: true,
    skip: shouldSkipClaudeSettings({
      checksProvided,
      currentBranch,
      hasActiveStory: stateResult.state.activeStory !== null,
    }),
  };
}

async function runInit(args: string[]): Promise<number> {
  const parsedArgs = parseInitArgs(args);
  if (!parsedArgs.ok) {
    process.stderr.write(`Error: ${parsedArgs.error}\n${USAGE}\n`);
    return 1;
  }

  const fs = new FsNode();
  const git = new GitCli();
  const result = await initProject({ fs, git }, process.cwd(), {
    checks: parsedArgs.checks,
  });
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const skipDecision = await resolveSettingsSkip(
    fs,
    git,
    result.root,
    parsedArgs.checks.length > 0,
  );
  if (!skipDecision.ok) {
    process.stderr.write(`Error: ${skipDecision.message}\n`);
    return 1;
  }

  let settingsLine: string;
  if (skipDecision.skip) {
    settingsLine = "  preserved .claude/settings.json (skipped: active story on task branch)";
  } else {
    const settings = await ensureClaudeSettings(fs, result.root);
    if (!settings.ok) {
      process.stderr.write(`Error: ${settings.message}\n`);
      return 1;
    }
    settingsLine = `  ${settings.status} ${settings.path}`;
  }

  const lines = [`Initialized LoomCode at ${result.root}`];
  for (const path of result.created) {
    lines.push(`  created ${path}`);
  }
  for (const path of result.preserved) {
    lines.push(`  preserved ${path}`);
  }
  for (const path of result.updated) {
    lines.push(`  updated ${path}`);
  }
  lines.push(settingsLine);
  for (const check of result.recordedChecks) {
    lines.push(`  recorded check ${check.name} (${check.kind}): ${check.command}`);
  }
  lines.push(`  ${result.gitignoreUpdated ? "updated" : "unchanged"} .gitignore`);
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function runApprove(args: string[]): Promise<number> {
  const optionError = rejectOptions(args);
  if (optionError !== null) {
    process.stderr.write(`Error: ${optionError}\n${USAGE}\n`);
    return 1;
  }

  const result = await approveProject(
    { fs: new FsNode(), git: new GitCli(), github: new GhCli() },
    process.cwd(),
  );
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const lines = [
    `Approval recorded at ${result.root}`,
    `  base branch ${result.baseBranch}`,
    ...Object.entries(result.files).map(([path, hash]) => `  ${path} ${hash}`),
  ];
  if (result.merged) {
    lines.push(`  approval branch ${result.branch}`);
    lines.push(
      `  ${result.recordPath} ${result.committed ? "committed" : "already committed"} on ${result.branch}`,
    );
    lines.push(`  merged ${result.prUrl} into ${result.baseBranch} on ${result.remote}`);
  } else {
    lines.push(`  ${result.recordPath} already on ${result.baseBranch}`);
  }
  for (const warning of result.warnings) {
    lines.push(`  warning: ${warning}`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function runApprovalStatus(args: string[]): Promise<number> {
  const optionError = rejectOptions(args);
  if (optionError !== null) {
    process.stderr.write(`Error: ${optionError}\n${USAGE}\n`);
    return 1;
  }

  const result = await checkApproval({ fs: new FsNode(), git: new GitCli() }, process.cwd());
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const lines = [`Approval state: ${result.status}`];
  if (result.status === "draft") {
    lines.push("  no approval record at loomcode.approvals.json");
  }
  for (const path of result.drifted) {
    lines.push(`  drifted ${path}`);
  }
  if (result.status === "approved") {
    lines.push("  all approved files match recorded hashes");
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return result.status === "approved" ? 0 : 1;
}

function parseStoryArgs(
  args: string[],
): { ok: true; abort: boolean; options: StoryOptions } | { ok: false; error: string } {
  let version: string | undefined;
  let abort = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--abort") {
      if (abort) {
        return { ok: false, error: "Duplicate option: --abort" };
      }
      if (version !== undefined) {
        return { ok: false, error: "Cannot combine --abort with --version" };
      }
      abort = true;
      continue;
    }
    if (arg !== "--version") {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    if (version !== undefined) {
      return { ok: false, error: "Duplicate option: --version" };
    }
    if (abort) {
      return { ok: false, error: "Cannot combine --abort with --version" };
    }
    const value = args[index + 1];
    if (value === undefined) {
      return { ok: false, error: "Missing value for --version: expected vX.Y.Z" };
    }
    version = value;
    index += 1;
  }
  return {
    ok: true,
    abort,
    options: version === undefined ? {} : { version },
  };
}

async function runStory(args: string[]): Promise<number> {
  const parsedArgs = parseStoryArgs(args);
  if (!parsedArgs.ok) {
    process.stderr.write(`Error: ${parsedArgs.error}\n${USAGE}\n`);
    return 1;
  }

  if (parsedArgs.abort) {
    const result = await abortStory(
      { fs: new FsNode(), git: new GitCli(), github: new GhCli() },
      process.cwd(),
    );
    if (!result.ok) {
      process.stderr.write(`Error: ${result.message}\n`);
      return 1;
    }
    const lines = [
      `Aborted story ${result.story.id}: ${result.story.title}`,
      `  branch ${result.story.branch}`,
      `  base ${result.releaseBranch}`,
      `  remote ${result.remote}`,
      `  ${result.deletedLocalBranch ? "local task branch deleted" : "local task branch not present"}`,
      `  ${result.deletedRemoteBranch ? "remote task branch deleted" : "remote task branch not present"}`,
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }

  const result = await startStory(
    { fs: new FsNode(), git: new GitCli(), github: new GhCli() },
    process.cwd(),
    parsedArgs.options,
  );
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }
  if (result.status === "all-complete") {
    const line =
      result.releaseBranch === null
        ? "All backlog stories are already complete on main; no release branch was created."
        : `All backlog stories are complete on ${result.releaseBranch}. Run /loomcode:release.`;
    process.stdout.write(`${line}\n`);
    return 0;
  }

  const lines = [
    `Started story ${result.story.id}: ${result.story.title}`,
    `  branch ${result.branch}`,
    `  base ${result.releaseBranch}${result.releaseBranchCreated ? " (created from synced main)" : " (synced from remote)"}`,
    `  remote ${result.remote}`,
  ];
  if (result.clearedCompletedReleaseRun) {
    lines.push("  cleared completed release run record");
  }
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function runVerify(args: string[]): Promise<number> {
  let red = false;
  for (const arg of args) {
    if (arg === "--red") {
      if (red) {
        process.stderr.write(`Error: Duplicate option: --red\n${USAGE}\n`);
        return 1;
      }
      red = true;
      continue;
    }
    process.stderr.write(`Error: Unknown option: ${arg}\n${USAGE}\n`);
    return 1;
  }

  const deps = {
    fs: new FsNode(),
    git: new GitCli(),
    runner: new ProcessNode(),
    clock: new ClockSystem(),
  };

  if (red) {
    const result = await verifyRedStory(deps, process.cwd());
    if (!result.ok) {
      process.stderr.write(`Error: ${result.message}\n`);
      return 1;
    }
    const lines = [
      `Recorded red-test evidence for story ${result.storyId} at ${result.evidence.commit}`,
      `  config ${result.evidence.configHash}`,
      ...result.failedChecks.map(
        (check) => `  check ${check.name} (${check.kind}): ${formatCheckStatus(check)}`,
      ),
      `  evidence ${result.evidencePath}`,
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }

  const result = await verifyStory(deps, process.cwd());

  if (!result.ok && result.checks !== undefined) {
    for (const check of result.checks) {
      process.stdout.write(`  check ${check.name} (${check.kind}): ${formatCheckStatus(check)}\n`);
    }
  }
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const lines = [
    `Verified story ${result.storyId} at ${result.evidence.commit}`,
    `  config ${result.evidence.configHash}`,
    ...result.checks.map(
      (check) => `  check ${check.name} (${check.kind}): ${formatCheckStatus(check)}`,
    ),
    `  evidence ${result.evidencePath}`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function runPush(args: string[]): Promise<number> {
  const optionError = rejectOptions(args);
  if (optionError !== null) {
    process.stderr.write(`Error: ${optionError}\n${USAGE}\n`);
    return 1;
  }

  const result = await pushBranch({ fs: new FsNode(), git: new GitCli() }, process.cwd());
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const scanStatus =
    result.scan === "enabled"
      ? "secret scan: enabled (no findings)"
      : "secret scan: disabled (loomcode.config.json)";
  process.stdout.write(
    [`Pushed ${result.branch} to ${result.remote}`, `  ${scanStatus}`].join("\n") + "\n",
  );
  return 0;
}

type ParsedPrArgs =
  | { ok: true; mode: "story"; notesFile: string }
  | { ok: true; mode: "docs" }
  | { ok: false; error: string };

function parsePrArgs(args: string[]): ParsedPrArgs {
  let notesFile: string | undefined;
  let docs = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--docs") {
      if (docs) {
        return { ok: false, error: "Duplicate option: --docs" };
      }
      docs = true;
      continue;
    }
    if (arg !== "--notes-file") {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    if (notesFile !== undefined) {
      return { ok: false, error: "Duplicate option: --notes-file" };
    }
    const value = args[index + 1];
    if (value === undefined) {
      return { ok: false, error: "Missing value for --notes-file: expected <path|->" };
    }
    notesFile = value;
    index += 1;
  }
  if (docs && notesFile !== undefined) {
    return { ok: false, error: "Cannot combine --docs with --notes-file" };
  }
  if (docs) {
    return { ok: true, mode: "docs" };
  }
  if (notesFile === undefined) {
    return { ok: false, error: "Missing required option: --notes-file <path|-> or --docs" };
  }
  return { ok: true, mode: "story", notesFile };
}

async function readNotes(notesFile: string): Promise<string> {
  if (notesFile === "-") {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  return readFile(notesFile, "utf8");
}

async function runPr(args: string[]): Promise<number> {
  const parsedArgs = parsePrArgs(args);
  if (!parsedArgs.ok) {
    process.stderr.write(`Error: ${parsedArgs.error}\n${USAGE}\n`);
    return 1;
  }

  if (parsedArgs.mode === "docs") {
    const result = await openDocsPullRequest(
      { fs: new FsNode(), git: new GitCli(), github: new GhCli() },
      process.cwd(),
    );
    if (!result.ok) {
      process.stderr.write(`Error: ${result.message}\n`);
      return 1;
    }
    const label = result.action === "created" ? "Created" : "Updated";
    const lines = [
      `${label} pull request #${result.number}: ${result.url}`,
      `  repository ${result.repository} (${result.remote})`,
      `  ${result.head} -> ${result.base}`,
      `  commit ${result.commit}`,
      ...result.warnings.map((warning) => `  warning: ${warning}`),
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }

  let notes: string;
  try {
    notes = await readNotes(parsedArgs.notesFile);
  } catch (error) {
    process.stderr.write(
      `Error: Cannot read notes from ${parsedArgs.notesFile}: ${errorDetail(error)}\n`,
    );
    return 1;
  }

  const result = await openStoryPullRequest(
    { fs: new FsNode(), git: new GitCli(), github: new GhCli() },
    process.cwd(),
    notes,
  );
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const label = result.action === "created" ? "Created" : "Updated";
  const lines = [
    `${label} pull request #${result.number}: ${result.url}`,
    `  repository ${result.repository} (${result.remote})`,
    `  ${result.head} -> ${result.base}`,
    `  commit ${result.commit}`,
    `  config ${result.configHash}`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

type ParsedReviewArgs = { ok: true; status: boolean } | { ok: false; error: string };

function parseReviewArgs(args: string[]): ParsedReviewArgs {
  let status = false;
  for (const arg of args) {
    if (arg !== "--status") {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    if (status) {
      return { ok: false, error: "Duplicate option: --status" };
    }
    status = true;
  }
  return { ok: true, status };
}

async function runReview(args: string[]): Promise<number> {
  const parsedArgs = parseReviewArgs(args);
  if (!parsedArgs.ok) {
    process.stderr.write(`Error: ${parsedArgs.error}\n${USAGE}\n`);
    return 1;
  }

  const deps = { fs: new FsNode(), git: new GitCli(), clock: new ClockSystem() };
  if (parsedArgs.status) {
    const result = await getReviewStatus(deps, process.cwd());
    if (!result.ok) {
      process.stderr.write(`Error: ${result.message}\n`);
      return 1;
    }
    if (result.status === "pending") {
      process.stderr.write(
        `Error: Review round ${result.round} for story ${result.storyId} is pending; no verdict has been recorded at ${result.evidencePath}.\n`,
      );
      return 1;
    }
    const lines = [
      `Review verdict for story ${result.storyId} round ${result.round}: ${result.verdict}`,
      `  commit ${result.commit}`,
      `  config ${result.configHash}`,
      `  agent ${result.agentId} (${result.agentType})`,
      `  evidence ${result.evidencePath}`,
    ];
    if (result.findings.length === 0) {
      lines.push("  no findings");
    } else {
      lines.push("  findings:");
      for (const finding of result.findings) {
        lines.push(
          `    - [${finding.severity}/${finding.category}] ${finding.summary} (${finding.citation})`,
        );
      }
    }
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }

  const result = await openReviewRound(deps, process.cwd());
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }
  const lines = [
    `Opened review round ${result.round} for story ${result.storyId}: ${result.storyTitle}`,
    `  commit ${result.commit}`,
    `  config ${result.configHash}`,
    `  packet ${result.packetPath}`,
    `  diff ${result.diffPath}`,
    "  files:",
    ...result.packetFiles.map((path) => `    ${path}`),
    `  verdict ${result.evidencePath}`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function runMerge(args: string[]): Promise<number> {
  const optionError = rejectOptions(args);
  if (optionError !== null) {
    process.stderr.write(`Error: ${optionError}\n${USAGE}\n`);
    return 1;
  }

  const result = await mergeStory(
    { fs: new FsNode(), git: new GitCli(), github: new GhCli() },
    process.cwd(),
  );
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const lines = [
    `Merged story ${result.story.id} pull request #${result.prNumber}`,
    `  pull request ${result.prUrl}`,
    `  Merge commit: ${result.mergeCommitSha}`,
    `  Synced ${result.releaseBranch} to ${result.releaseHeadSha}`,
    `  local task branch ${result.story.branch} ${result.deletedLocalBranch ? "deleted" : "already absent"}`,
    `  remote task branch ${result.remote}/${result.story.branch} ${result.deletedRemoteBranch ? "deleted" : "already absent"}`,
    "  Cleared activeStory and reviewRound in .loomcode/state.json",
    `  Inspect evidence at ${result.evidenceDir}/ and the PR review comment on pull request #${result.prNumber}`,
    `Stopped after this merged story; it does not start the next story automatically. Inspect ${result.evidenceDir}/ and the PR review comment before continuing.`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  if (command === "init") {
    return runInit(args);
  }
  if (command === "approve") {
    return runApprove(args);
  }
  if (command === "approval-status") {
    return runApprovalStatus(args);
  }
  if (command === "story") {
    return runStory(args);
  }
  if (command === "verify") {
    return runVerify(args);
  }
  if (command === "push") {
    return runPush(args);
  }
  if (command === "pr") {
    return runPr(args);
  }
  if (command === "review") {
    return runReview(args);
  }
  if (command === "merge") {
    return runMerge(args);
  }
  process.stderr.write(`${USAGE}\n`);
  return 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`Error: ${errorDetail(error)}\n`);
  process.exitCode = 1;
}
