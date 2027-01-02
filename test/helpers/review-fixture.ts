import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hashConfig } from "../../src/core/config.ts";
import { serializeRedTestEvidence, type RedTestEvidence } from "../../src/core/evidence.ts";
import { makeTempDir, removeTempDir, runGit, runProcess, runProcessWithInput } from "./temp.ts";

export const repoRoot = resolve(import.meta.dirname, "../..");
export const cliPath = join(repoRoot, "src/cli.ts");
export const subagentStopHookPath = join(repoRoot, "src/hooks/claude-code/subagent-stop.ts");
export const fakeGhScript = join(import.meta.dirname, "fake-gh.ts");
export const GITHUB_REMOTE = "https://github.com/acme/loomcode.git";
export const REVIEW_BRANCH = "task/11-independent-read-only-reviewer-review-packet-and-subagentsto";
export const REVIEW_RELEASE = "release/v0.1.0";
export const REVIEW_STORY_ID = 11;
export const REVIEWER_TYPE = "loomcode:reviewer";

export interface FakeGhComment {
  number: number;
  repository: string;
  body: string;
}

export interface FakeGhState {
  pullRequests: Array<{
    number: number;
    head: string;
    base: string;
    repository: string;
    title?: string;
    body?: string;
    state?: "open" | "merged" | "closed";
    headOid?: string;
    mergeCommit?: { oid: string } | null;
  }>;
  comments: FakeGhComment[];
}

export async function readFakeGhState(dir: string): Promise<FakeGhState> {
  return JSON.parse(await readFile(join(dir, ".git/loomcode-fake-gh.json"), "utf8")) as FakeGhState;
}

export const BACKLOG_TEXT = [
  "# Backlog",
  "",
  "## Story 11 — Independent read-only reviewer, review packet, and SubagentStop verdict binding",
  "",
  "**Scenario:** As a developer, I want an independent read-only reviewer.",
  "",
  "**Acceptance criteria:**",
  "",
  "- A fixed review packet is written for the round.",
  "- The verdict is bound to the open round.",
  "",
  "## Story 12 — PR review comments",
  "",
  "- Post findings on the pull request.",
  "",
].join("\n");

export function configText(): string {
  return `${JSON.stringify(
    {
      checks: [
        { name: "test", kind: "test", command: "test -f changed.txt" },
        { name: "lint", kind: "lint", command: "printf 'lint ok\\n'" },
      ],
      coverageTarget: 90,
      secretScan: true,
      versionFiles: [],
      initialVersion: "v0.1.0",
    },
    null,
    2,
  )}\n`;
}

export function stateText(storyType: "behavior" | "refactor" | "docs" = "refactor"): string {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      releaseBranch: REVIEW_RELEASE,
      activeStory: {
        id: REVIEW_STORY_ID,
        title: "Independent read-only reviewer, review packet, and SubagentStop verdict binding",
        type: storyType,
        branch: REVIEW_BRANCH,
      },
      releaseRun: null,
    },
    null,
    2,
  )}\n`;
}

export function verdictJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: "PASS",
    findings: [],
    ...overrides,
  });
}

export async function configureIdentity(dir: string): Promise<void> {
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test Developer"],
    ["commit.gpgsign", "false"],
  ] as const) {
    const result = await runGit(["config", key, value], dir);
    assert.equal(result.code, 0, result.stderr);
  }
}

export function runReviewCli(cwd: string, ...args: string[]) {
  return runProcess(process.execPath, [cliPath, ...args], cwd);
}

export function runSubagentStopHook(cwd: string, input: string, env?: NodeJS.ProcessEnv) {
  return runProcessWithInput(process.execPath, [subagentStopHookPath], cwd, input, env);
}

export async function readStateFile(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(dir, ".loomcode/state.json"), "utf8")) as Record<
    string,
    unknown
  >;
}

export interface ReviewRepo {
  dir: string;
  origin: string;
  head: string;
}

export async function setupReviewRepo(
  options: {
    storyType?: "behavior" | "refactor" | "docs";
    verify?: boolean;
  } = {},
): Promise<ReviewRepo> {
  const origin = await makeTempDir("loomcode-review-origin-");
  assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
  assert.equal(
    (await runGit(["symbolic-ref", "HEAD", `refs/heads/${REVIEW_RELEASE}`], origin)).code,
    0,
  );

  const dir = await makeTempDir("loomcode-review-");
  assert.equal((await runGit(["init", "-q", "-b", "main"], dir)).code, 0);
  await configureIdentity(dir);
  assert.equal((await runGit(["remote", "add", "origin", GITHUB_REMOTE], dir)).code, 0);
  assert.equal((await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir)).code, 0);

  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(join(dir, "loomcode.config.json"), configText());
  await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
  await writeFile(join(dir, "README.md"), "# demo\n");
  await writeFile(join(dir, "docs/requirements.md"), "# Requirements\n\nR6.1-R6.3 review.\n");
  await writeFile(join(dir, "docs/architecture.md"), "# Architecture\n\nHooks use SubagentStop.\n");
  await writeFile(join(dir, "docs/backlog.md"), BACKLOG_TEXT);
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  assert.equal((await runGit(["branch", REVIEW_RELEASE], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "origin", "main", REVIEW_RELEASE], dir)).code, 0);
  assert.equal(
    (await runGit(["checkout", "-q", "-b", REVIEW_BRANCH, REVIEW_RELEASE], dir)).code,
    0,
  );

  await mkdir(join(dir, "docs/design"), { recursive: true });
  await writeFile(join(dir, "changed.txt"), "changed\n");
  await writeFile(join(dir, "docs/design/review.md"), "# Review design\n\nRound binding.\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "story work"], dir)).code, 0);
  const head = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

  await mkdir(join(dir, ".loomcode"), { recursive: true });
  await writeFile(join(dir, ".loomcode/state.json"), stateText(options.storyType ?? "refactor"));
  if (options.storyType === "behavior" && options.verify !== false) {
    const redEvidence: RedTestEvidence = {
      schemaVersion: 1,
      storyId: REVIEW_STORY_ID,
      commit: head,
      configHash: hashConfig(configText()),
      recordedAt: "2026-12-29T07:00:00.000Z",
      failedChecks: [
        {
          name: "test",
          kind: "test",
          command: "test -f changed.txt",
          exitCode: 1,
          stdoutDigest: "e".repeat(64),
          stderrDigest: "f".repeat(64),
        },
      ],
    };
    await mkdir(join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}`), { recursive: true });
    await writeFile(
      join(dir, `.loomcode/evidence/${REVIEW_STORY_ID}/red.json`),
      serializeRedTestEvidence(redEvidence),
    );
  }

  if (options.verify !== false) {
    const verified = await runReviewCli(dir, "verify");
    assert.equal(verified.code, 0, verified.stderr);
  }
  assert.equal((await runGit(["push", "-q", "origin", REVIEW_BRANCH], dir)).code, 0);
  const created = await runProcess(
    process.execPath,
    [
      fakeGhScript,
      "pr",
      "create",
      "--repo",
      "acme/loomcode",
      "--base",
      REVIEW_RELEASE,
      "--head",
      REVIEW_BRANCH,
      "--title",
      "Story 11: Independent read-only reviewer",
      "--body",
      "Story PR body\n",
    ],
    dir,
  );
  assert.equal(created.code, 0, created.stderr);

  return { dir, origin, head };
}

export async function cleanupReviewRepo(repo: ReviewRepo): Promise<void> {
  await removeTempDir(repo.dir);
  await removeTempDir(repo.origin);
}
