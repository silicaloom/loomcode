import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  APPROVAL_FILE,
  createApprovalRecord,
  serializeApprovalRecord,
  type ApprovalTarget,
} from "../../src/core/approval.ts";
import { makeTempDir, removeTempDir, runGit, runProcess } from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const cliPath = join(repoRoot, "src/cli.ts");
const GITHUB_REMOTE = "https://github.com/acme/loomcode.git";
const BRANCH = "task/8-pre-push-secret-scan-loomcode-push";
const RELEASE = "release/v0.1.0";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

async function configureIdentity(dir: string): Promise<void> {
  for (const [key, value] of [
    ["user.email", "test@example.com"],
    ["user.name", "Test Developer"],
    ["commit.gpgsign", "false"],
  ] as const) {
    const result = await runGit(["config", key, value], dir);
    assert.equal(result.code, 0, result.stderr);
  }
}

function configJson(secretScan = true): string {
  return `${JSON.stringify(
    {
      checks: [{ name: "test", kind: "test", command: "printf 'ok\\n'" }],
      coverageTarget: 90,
      secretScan,
      versionFiles: [],
      initialVersion: "v0.1.0",
    },
    null,
    2,
  )}\n`;
}

async function writeState(dir: string): Promise<void> {
  await mkdir(join(dir, ".loomcode"), { recursive: true });
  await writeFile(
    join(dir, ".loomcode/state.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        releaseBranch: RELEASE,
        activeStory: {
          id: 8,
          title: "Pre-push secret scan",
          type: "behavior",
          branch: BRANCH,
        },
        releaseRun: null,
      },
      null,
      2,
    )}\n`,
  );
}

async function setupRepo(
  secretScan = true,
  options: { approved?: boolean } = {},
): Promise<{ dir: string; origin: string }> {
  const origin = await makeTempDir("loomcode-origin-");
  dirs.push(origin);
  assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
  assert.equal((await runGit(["symbolic-ref", "HEAD", `refs/heads/${RELEASE}`], origin)).code, 0);

  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", "main"], dir)).code, 0);
  await configureIdentity(dir);
  assert.equal((await runGit(["remote", "add", "origin", GITHUB_REMOTE], dir)).code, 0);
  assert.equal((await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir)).code, 0);
  await writeFile(join(dir, "loomcode.config.json"), configJson(secretScan));
  if (options.approved === true) {
    await mkdir(join(dir, "docs"), { recursive: true });
    const contents: Record<ApprovalTarget, string> = {
      "docs/requirements.md": "# Requirements\n",
      "docs/architecture.md": "# Architecture\n",
      "loomcode.config.json": configJson(secretScan),
    };
    for (const target of Object.keys(contents) as ApprovalTarget[]) {
      await writeFile(join(dir, target), contents[target]);
    }
    await writeFile(
      join(dir, APPROVAL_FILE),
      serializeApprovalRecord(createApprovalRecord(contents)),
    );
  }
  await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
  await writeFile(join(dir, "README.md"), "# demo\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  assert.equal((await runGit(["branch", RELEASE], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "origin", "main", RELEASE], dir)).code, 0);
  assert.equal((await runGit(["checkout", "-q", "-b", BRANCH, RELEASE], dir)).code, 0);
  await writeState(dir);
  return { dir, origin };
}

function token(prefix: string, length: number): string {
  const chars = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0iL3oR6X9u";
  const repeated = chars.repeat(Math.ceil(length / chars.length)).slice(0, length);
  return `${prefix}${repeated}`;
}

function runCli(cwd: string, ...args: string[]) {
  return runProcess(process.execPath, [cliPath, ...args], cwd);
}

async function commitFile(dir: string, path: string, content: string): Promise<void> {
  await mkdir(join(dir, path, ".."), { recursive: true });
  await writeFile(join(dir, path), content);
  assert.equal((await runGit(["add", path], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", `add ${path}`], dir)).code, 0);
}

async function remoteBranchExists(origin: string, branch: string): Promise<boolean> {
  const result = await runGit(["branch", "--list", branch], origin);
  return result.stdout.includes(branch);
}

describe("cli push e2e", () => {
  it("blocks a push when an added line contains a secret and never echoes it", async () => {
    const { dir, origin } = await setupRepo();
    const secret = token("ghp_", 36);
    await commitFile(dir, "src/config.ts", `const a = 1;\nconst token = "${secret}";\n`);

    const result = await runCli(dir, "push");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Error:.*Push blocked/i);
    assert.match(result.stderr, /github-pat src\/config\.ts:2/);
    assert.equal(result.stderr.includes(secret), false);
    assert.equal(result.stdout.includes(secret), false);
    assert.equal(await remoteBranchExists(origin, BRANCH), false);
  });

  it("pushes a clean branch and reports the scan as enabled", async () => {
    const { dir, origin } = await setupRepo();
    await commitFile(dir, "src/app.ts", "export const ok = true;\n");

    const result = await runCli(dir, "push");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Pushed task\/8-pre-push-secret-scan-loomcode-push to origin/);
    assert.match(result.stdout, /secret scan: enabled \(no findings\)/);
    assert.equal(await remoteBranchExists(origin, BRANCH), true);
  });

  it("skips the scan when secretScan is disabled and config is approved", async () => {
    const { dir, origin } = await setupRepo(false, { approved: true });
    const secret = token("ghp_", 36);
    await commitFile(dir, "src/config.ts", `const token = "${secret}";\n`);

    const result = await runCli(dir, "push");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /secret scan: disabled \(loomcode\.config\.json\)/);
    assert.equal(result.stdout.includes(secret), false);
    assert.equal(await remoteBranchExists(origin, BRANCH), true);
  });

  it("blocks secretScan disabled when the config is not approved", async () => {
    const { dir, origin } = await setupRepo(false);
    const secret = token("ghp_", 36);
    await commitFile(dir, "src/config.ts", `const token = "${secret}";\n`);

    const result = await runCli(dir, "push");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /secretScan disabled.*approval is draft/i);
    assert.equal(result.stderr.includes(secret), false);
    assert.equal(await remoteBranchExists(origin, BRANCH), false);
  });

  it("blocks an unapproved config edit that disables secretScan", async () => {
    const { dir, origin } = await setupRepo(true, { approved: true });
    await commitFile(dir, "loomcode.config.json", configJson(false));
    const secret = token("ghp_", 36);
    await commitFile(dir, "src/config.ts", `const token = "${secret}";\n`);

    const result = await runCli(dir, "push");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /secretScan disabled.*approval is stale/i);
    assert.equal(result.stderr.includes(secret), false);
    assert.equal(await remoteBranchExists(origin, BRANCH), false);
  });

  it("only scans lines added by the story branch, not the release baseline", async () => {
    const { dir } = await setupRepo();
    const secret = token("ghp_", 36);
    await commitFile(dir, "src/app.ts", "export const ok = true;\n");
    assert.equal((await runGit(["checkout", "-q", RELEASE], dir)).code, 0);
    await commitFile(dir, "src/baseline.ts", `baseline ${secret} still here\n`);
    assert.equal((await runGit(["checkout", "-q", BRANCH], dir)).code, 0);
    await commitFile(dir, "src/other.ts", "export const other = true;\n");

    const result = await runCli(dir, "push");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /secret scan: enabled \(no findings\)/);
  });

  it("rejects unknown options and requires an active story on its branch", async () => {
    const { dir } = await setupRepo();
    const bad = await runCli(dir, "push", "--force");
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Unknown option: --force/);

    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    const wrong = await runCli(dir, "push");
    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /not the active story branch/);
  });

  it("does not modify the working tree or state when blocking", async () => {
    const { dir } = await setupRepo();
    const secret = token("ghp_", 36);
    await commitFile(dir, "src/config.ts", `const token = "${secret}";\n`);
    const before = await readFile(join(dir, ".loomcode/state.json"), "utf8");
    const result = await runCli(dir, "push");
    assert.equal(result.code, 1);
    assert.equal(await readFile(join(dir, ".loomcode/state.json"), "utf8"), before);
    const status = await runGit(["status", "--porcelain"], dir);
    assert.equal(status.stdout, "");
  });

  it("allows pushing a greenfield Walking Skeleton branch after recording checks with secretScan disabled", async () => {
    const origin = await makeTempDir("loomcode-origin-");
    dirs.push(origin);
    assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
    assert.equal((await runGit(["symbolic-ref", "HEAD", `refs/heads/${RELEASE}`], origin)).code, 0);

    const dir = await makeTempDir();
    dirs.push(dir);
    assert.equal((await runGit(["init", "-q", "-b", "main"], dir)).code, 0);
    await configureIdentity(dir);
    assert.equal((await runGit(["remote", "add", "origin", GITHUB_REMOTE], dir)).code, 0);
    assert.equal((await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir)).code, 0);
    const emptyConfig = `${JSON.stringify(
      {
        checks: [],
        coverageTarget: 90,
        secretScan: false,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;
    await mkdir(join(dir, "docs"), { recursive: true });
    const contents: Record<ApprovalTarget, string> = {
      "docs/requirements.md": "# Requirements\n",
      "docs/architecture.md": "# Architecture\n",
      "loomcode.config.json": emptyConfig,
    };
    for (const target of Object.keys(contents) as ApprovalTarget[]) {
      await writeFile(join(dir, target), contents[target]);
    }
    await writeFile(
      join(dir, APPROVAL_FILE),
      serializeApprovalRecord(createApprovalRecord(contents)),
    );
    await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
    assert.equal((await runGit(["branch", RELEASE], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main", RELEASE], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "-b", BRANCH, RELEASE], dir)).code, 0);
    await writeState(dir);

    const initResult = await runCli(dir, "init", "--check", "test:test=printf 'ok\\n'");
    assert.equal(initResult.code, 0, initResult.stderr);
    assert.equal((await runGit(["add", "loomcode.config.json"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "record checks"], dir)).code, 0);

    const pushResult = await runCli(dir, "push");
    assert.equal(pushResult.code, 0, pushResult.stderr);
    assert.match(pushResult.stdout, /secret scan: disabled/);
    assert.equal(await remoteBranchExists(origin, BRANCH), true);
  });
});

const DOCS_BRANCH = "docs/update-guide";

async function writeDocsState(dir: string): Promise<void> {
  await mkdir(join(dir, ".loomcode"), { recursive: true });
  await writeFile(
    join(dir, ".loomcode/state.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        releaseBranch: null,
        activeStory: null,
        releaseRun: null,
      },
      null,
      2,
    )}\n`,
  );
}

interface DocsRepoOptions {
  secretScan?: boolean;
  approved?: boolean;
  releaseBranch?: boolean;
  base?: "main" | "release";
  beforeDocsBranch?: (dir: string) => Promise<void>;
}

async function setupDocsRepo(
  options: DocsRepoOptions = {},
): Promise<{ dir: string; origin: string }> {
  const secretScan = options.secretScan ?? true;
  const origin = await makeTempDir("loomcode-docs-origin-");
  dirs.push(origin);
  assert.equal((await runGit(["init", "--bare", "-q"], origin)).code, 0);
  assert.equal((await runGit(["symbolic-ref", "HEAD", "refs/heads/main"], origin)).code, 0);

  const dir = await makeTempDir();
  dirs.push(dir);
  assert.equal((await runGit(["init", "-q", "-b", "main"], dir)).code, 0);
  await configureIdentity(dir);
  assert.equal((await runGit(["remote", "add", "origin", GITHUB_REMOTE], dir)).code, 0);
  assert.equal((await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir)).code, 0);
  await writeFile(join(dir, "loomcode.config.json"), configJson(secretScan));
  if (options.approved === true) {
    await mkdir(join(dir, "docs"), { recursive: true });
    const contents: Record<ApprovalTarget, string> = {
      "docs/requirements.md": "# Requirements\n",
      "docs/architecture.md": "# Architecture\n",
      "loomcode.config.json": configJson(secretScan),
    };
    for (const target of Object.keys(contents) as ApprovalTarget[]) {
      await writeFile(join(dir, target), contents[target]);
    }
    await writeFile(
      join(dir, APPROVAL_FILE),
      serializeApprovalRecord(createApprovalRecord(contents)),
    );
  }
  await writeFile(join(dir, ".gitignore"), ".loomcode/\n");
  await writeFile(join(dir, "README.md"), "# demo\n");
  await mkdir(join(dir, "docs/design"), { recursive: true });
  await writeFile(join(dir, "docs/design/guide.md"), "# Guide\n");
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  if (options.releaseBranch === true) {
    assert.equal((await runGit(["branch", RELEASE], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", RELEASE], dir)).code, 0);
  }
  assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
  if (options.beforeDocsBranch !== undefined) {
    await options.beforeDocsBranch(dir);
  }
  const start = options.base === "release" ? RELEASE : "main";
  assert.equal((await runGit(["checkout", "-q", "-b", DOCS_BRANCH, start], dir)).code, 0);
  await writeDocsState(dir);
  return { dir, origin };
}

async function commitDocsFile(dir: string, path: string, content: string): Promise<void> {
  await commitFile(dir, path, content);
}

describe("cli push docs branches e2e", () => {
  it("pushes a docs branch after scanning added lines relative to main", async () => {
    const { dir, origin } = await setupDocsRepo();
    await commitDocsFile(dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");
    const stateBefore = await readFile(join(dir, ".loomcode/state.json"), "utf8");

    const result = await runCli(dir, "push");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Pushed docs\/update-guide to origin/);
    assert.match(result.stdout, /secret scan: enabled \(no findings\)/);
    assert.equal(await remoteBranchExists(origin, DOCS_BRANCH), true);
    assert.equal(await readFile(join(dir, ".loomcode/state.json"), "utf8"), stateBefore);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
  });

  it("blocks secrets on a docs branch and never echoes them", async () => {
    const { dir, origin } = await setupDocsRepo();
    const secret = token("ghp_", 36);
    await commitDocsFile(dir, "docs/design/guide.md", `token = "${secret}";\n`);
    const stateBefore = await readFile(join(dir, ".loomcode/state.json"), "utf8");

    const result = await runCli(dir, "push");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Error:.*Push blocked/i);
    assert.match(result.stderr, /github-pat docs\/design\/guide\.md:1/);
    assert.equal(result.stderr.includes(secret), false);
    assert.equal(result.stdout.includes(secret), false);
    assert.equal(await remoteBranchExists(origin, DOCS_BRANCH), false);
    assert.equal(await readFile(join(dir, ".loomcode/state.json"), "utf8"), stateBefore);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
  });

  it("uses the active release branch as the docs scan baseline", async () => {
    const secret = token("ghp_", 36);
    const { dir, origin } = await setupDocsRepo({
      releaseBranch: true,
      base: "release",
      beforeDocsBranch: async (repoDir) => {
        assert.equal((await runGit(["checkout", "-q", RELEASE], repoDir)).code, 0);
        await commitDocsFile(repoDir, "docs/baseline.md", `baseline ${secret}\n`);
        assert.equal((await runGit(["push", "-q", "origin", RELEASE], repoDir)).code, 0);
      },
    });
    await commitDocsFile(dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");

    const result = await runCli(dir, "push");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /secret scan: enabled \(no findings\)/);
    assert.equal(result.stdout.includes(secret), false);
    assert.equal(await remoteBranchExists(origin, DOCS_BRANCH), true);
  });

  it("rejects docs pushes when no story is in progress and the branch is not docs/*", async () => {
    const { dir, origin } = await setupDocsRepo();
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    const onMain = await runCli(dir, "push");
    assert.equal(onMain.code, 1);
    assert.match(onMain.stderr, /No active story/i);
    assert.match(onMain.stderr, /docs\/\*/);

    assert.equal((await runGit(["checkout", "-q", "-b", "feature/notes"], dir)).code, 0);
    const onFeature = await runCli(dir, "push");
    assert.equal(onFeature.code, 1);
    assert.match(onFeature.stderr, /docs\/\*/);
    assert.equal(await remoteBranchExists(origin, "feature/notes"), false);
  });

  it("enforces clean tree and active story gates on docs branches", async () => {
    const dirtyRepo = await setupDocsRepo();
    await writeFile(join(dirtyRepo.dir, "docs/design/guide.md"), "# Guide\n\nDirty\n");
    const dirty = await runCli(dirtyRepo.dir, "push");
    assert.equal(dirty.code, 1);
    assert.match(dirty.stderr, /uncommitted changes/);
    assert.equal(await remoteBranchExists(dirtyRepo.origin, DOCS_BRANCH), false);

    const activeRepo = await setupDocsRepo();
    await commitDocsFile(activeRepo.dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");
    await writeFile(
      join(activeRepo.dir, ".loomcode/state.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          releaseBranch: RELEASE,
          activeStory: {
            id: 10,
            title: "Docs-only PR flow",
            type: "behavior",
            branch: "task/10-docs-only-pr-flow",
          },
          releaseRun: null,
        },
        null,
        2,
      )}\n`,
    );
    const active = await runCli(activeRepo.dir, "push");
    assert.equal(active.code, 1);
    assert.match(active.stderr, /not the active story branch/);
    assert.equal(await remoteBranchExists(activeRepo.origin, DOCS_BRANCH), false);
  });

  it("skips the scan on docs branches when secretScan is disabled and approved", async () => {
    const { dir, origin } = await setupDocsRepo({ secretScan: false, approved: true });
    const secret = token("ghp_", 36);
    await commitDocsFile(dir, "docs/design/guide.md", `token = "${secret}"\n`);

    const result = await runCli(dir, "push");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /secret scan: disabled \(loomcode\.config\.json\)/);
    assert.equal(result.stdout.includes(secret), false);
    assert.equal(await remoteBranchExists(origin, DOCS_BRANCH), true);
  });

  it("allows docs pushes with secretScan disabled when only docs/backlog.md changed", async () => {
    const { dir, origin } = await setupDocsRepo({ secretScan: false, approved: true });
    await commitDocsFile(dir, "docs/backlog.md", "# Backlog changed\n");

    const result = await runCli(dir, "push");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /secret scan: disabled \(loomcode\.config\.json\)/);
    assert.equal(await remoteBranchExists(origin, DOCS_BRANCH), true);
  });

  it("blocks docs pushes with secretScan disabled when approval is missing or stale", async () => {
    const unapproved = await setupDocsRepo({ secretScan: false });
    await commitDocsFile(unapproved.dir, "docs/design/guide.md", "# Guide\n\nUpdated.\n");
    const missing = await runCli(unapproved.dir, "push");
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /secretScan disabled.*approval is draft/i);
    assert.equal(await remoteBranchExists(unapproved.origin, DOCS_BRANCH), false);

    const drifted = await setupDocsRepo({ secretScan: false, approved: true });
    await commitDocsFile(drifted.dir, "docs/requirements.md", "# Requirements changed\n");
    const stale = await runCli(drifted.dir, "push");
    assert.equal(stale.code, 1);
    assert.match(stale.stderr, /secretScan disabled.*approval is stale/i);
    assert.match(stale.stderr, /docs\/requirements\.md/);
    assert.equal(await remoteBranchExists(drifted.origin, DOCS_BRANCH), false);
  });
});
