import { ClockSystem } from "./adapters/clock-system.ts";
import { FsNode } from "./adapters/fs-node.ts";
import { GhCli } from "./adapters/gh-cli.ts";
import { ProcessNode } from "./adapters/process-node.ts";
import { GitCli } from "./adapters/git-cli.ts";
import { approveProject, checkApproval } from "./app/approve.ts";
import { initProject } from "./app/init.ts";
import { pushBranch } from "./app/push.ts";
import { startStory, type StoryOptions } from "./app/story.ts";
import { verifyRedStory, verifyStory } from "./app/verify.ts";
import type { CheckInput } from "./core/config.ts";

const USAGE = [
  "Usage: loomcode <command> [options]",
  "",
  "Commands:",
  "  init             Initialize LoomCode in the current repository",
  "  approve          Record content-hash approval (developer-only)",
  "  approval-status  Report derived approval state (read-only)",
  "  story            Start the next backlog story on a task branch",
  "  verify           Run configured checks on a clean tree and record evidence",
  "  verify --red     Run only test checks and record failing red-test evidence",
  "  push             Run the pre-push secret scan and push the story branch",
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

async function runInit(args: string[]): Promise<number> {
  const parsedArgs = parseInitArgs(args);
  if (!parsedArgs.ok) {
    process.stderr.write(`Error: ${parsedArgs.error}\n${USAGE}\n`);
    return 1;
  }

  const result = await initProject({ fs: new FsNode(), git: new GitCli() }, process.cwd(), {
    checks: parsedArgs.checks,
  });
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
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
): { ok: true; options: StoryOptions } | { ok: false; error: string } {
  let version: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== "--version") {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    if (version !== undefined) {
      return { ok: false, error: "Duplicate option: --version" };
    }
    const value = args[index + 1];
    if (value === undefined) {
      return { ok: false, error: "Missing value for --version: expected vX.Y.Z" };
    }
    version = value;
    index += 1;
  }
  return { ok: true, options: version === undefined ? {} : { version } };
}

async function runStory(args: string[]): Promise<number> {
  const parsedArgs = parseStoryArgs(args);
  if (!parsedArgs.ok) {
    process.stderr.write(`Error: ${parsedArgs.error}\n${USAGE}\n`);
    return 1;
  }

  const result = await startStory(
    { fs: new FsNode(), git: new GitCli() },
    process.cwd(),
    parsedArgs.options,
  );
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }
  if (result.status === "all-complete") {
    process.stdout.write(
      `All backlog stories are complete on ${result.releaseBranch}. Run /loomcode:release.\n`,
    );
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

function checkStatus(check: { exitCode: number | null }): string {
  return check.exitCode === null ? "terminated by signal" : `exit ${check.exitCode}`;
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
        (check) => `  check ${check.name} (${check.kind}): ${checkStatus(check)}`,
      ),
      `  evidence ${result.evidencePath}`,
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }

  const result = await verifyStory(deps, process.cwd());

  if (!result.ok && result.checks !== undefined) {
    for (const check of result.checks) {
      process.stdout.write(`  check ${check.name} (${check.kind}): ${checkStatus(check)}\n`);
    }
  }
  if (!result.ok) {
    process.stderr.write(`Error: ${result.message}\n`);
    return 1;
  }

  const lines = [
    `Verified story ${result.storyId} at ${result.evidence.commit}`,
    `  config ${result.evidence.configHash}`,
    ...result.checks.map((check) => `  check ${check.name} (${check.kind}): ${checkStatus(check)}`),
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
  process.stderr.write(`${USAGE}\n`);
  return 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Error: ${detail}\n`);
  process.exitCode = 1;
}
