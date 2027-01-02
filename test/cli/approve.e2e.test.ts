import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  APPROVAL_FILE,
  APPROVAL_TARGETS,
  createApprovalRecord,
  parseApprovalRecord,
  serializeApprovalRecord,
  type ApprovalTarget,
} from "../../src/core/approval.ts";
import { createDefaultConfig, serializeConfig } from "../../src/core/config.ts";
import { sha256NormalizedHex } from "../../src/core/hash.ts";
import { installFakeGh } from "../helpers/fake-gh-install.ts";
import { makeTempDir, removeTempDir, runGit, runProcess } from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const cliPath = join(repoRoot, "src/cli.ts");

const CONTENTS: Record<ApprovalTarget, string> = {
  "docs/requirements.md": "# Requirements\n",
  "docs/architecture.md": "# Architecture\n",
  "loomcode.config.json": serializeConfig(createDefaultConfig()),
};

const dirs: string[] = [];
let fakeGhBinDir: string | null = null;
before(async () => {
  const fakeGh = await installFakeGh();
  fakeGhBinDir = fakeGh.binDir;
  process.env.PATH = fakeGh.env.PATH;
});
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});
after(async () => {
  if (fakeGhBinDir !== null) {
    await removeTempDir(fakeGhBinDir);
  }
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

async function writePlanningFiles(dir: string): Promise<void> {
  await mkdir(join(dir, "docs"), { recursive: true });
  for (const target of APPROVAL_TARGETS) {
    await writeFile(join(dir, target), CONTENTS[target]);
  }
}

const GITHUB_REMOTE = "https://github.com/acme/loomcode.git";

async function setupRepo(
  branch = "main",
  remoteName = "origin",
): Promise<{ dir: string; origin: string }> {
  const origin = await makeTempDir("loomcode-origin-");
  dirs.push(origin);
  const bare = await runGit(["init", "--bare", "-q"], origin);
  assert.equal(bare.code, 0, bare.stderr);
  const head = await runGit(["symbolic-ref", "HEAD", `refs/heads/${branch}`], origin);
  assert.equal(head.code, 0, head.stderr);

  const dir = await makeTempDir();
  dirs.push(dir);
  const init = await runGit(["init", "-q", "-b", branch], dir);
  assert.equal(init.code, 0, init.stderr);
  await configureIdentity(dir);
  const remote = await runGit(["remote", "add", remoteName, GITHUB_REMOTE], dir);
  assert.equal(remote.code, 0, remote.stderr);
  const rewrite = await runGit(["config", `url.${origin}.insteadOf`, GITHUB_REMOTE], dir);
  assert.equal(rewrite.code, 0, rewrite.stderr);
  await writePlanningFiles(dir);
  assert.equal((await runGit(["add", "."], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "initial"], dir)).code, 0);
  assert.equal((await runGit(["push", "-q", "-u", remoteName, branch], dir)).code, 0);
  return { dir, origin };
}

function runCli(cwd: string, ...args: string[]) {
  return runProcess(process.execPath, [cliPath, ...args], cwd);
}

async function readApproval(dir: string): Promise<{
  files: Record<ApprovalTarget, string>;
}> {
  const parsed = parseApprovalRecord(await readFile(join(dir, APPROVAL_FILE), "utf8"));
  assert.ok(parsed.ok, parsed.ok ? undefined : parsed.error);
  return { files: parsed.record.files };
}

describe("cli approve e2e", () => {
  it("commits approval on an approval branch, merges a pull request, and lets a fresh clone see it", async () => {
    const { dir, origin } = await setupRepo();
    const before = await readApprovalMissing(dir);
    assert.equal(before, true);

    const result = await runCli(dir, "approve");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Approval recorded/);
    assert.match(result.stdout, /docs\/requirements\.md/);
    assert.match(result.stdout, /loomcode\.config\.json/);
    assert.match(result.stdout, /approval branch loomcode\/approval/);
    assert.match(
      result.stdout,
      /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into main on origin/,
    );

    const approval = await readApproval(dir);
    assert.equal(Object.keys(approval.files).length, 3);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
    const commit = await runGit(["log", "-1", "--format=%s"], dir);
    assert.equal(commit.stdout.trim(), "Merge pull request #1 from loomcode/approval");
    const history = await runGit(["log", "--format=%s", "-3"], dir);
    assert.match(history.stdout, /chore: record LoomCode approval/);
    const localHead = await runGit(["rev-parse", "HEAD"], dir);
    const remoteHead = await runGit(["rev-parse", "refs/heads/main"], origin);
    assert.equal(localHead.stdout.trim(), remoteHead.stdout.trim());
    assert.equal((await runGit(["branch", "--list", "loomcode/approval"], dir)).stdout.trim(), "");
    const remoteRefs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(remoteRefs.stdout, /loomcode\/approval/);

    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    const cloned = await runGit(["clone", "-q", origin, clone], cloneParent);
    assert.equal(cloned.code, 0, cloned.stderr);

    const cloneStatus = await runCli(clone, "approval-status");
    assert.equal(cloneStatus.code, 0, cloneStatus.stderr);
    assert.match(cloneStatus.stdout, /Approval state: approved/);

    await writeFile(join(clone, "docs/architecture.md"), "# Architecture changed\n");
    const stale = await runCli(clone, "approval-status");
    assert.equal(stale.code, 1);
    assert.match(stale.stdout, /Approval state: stale/);
    assert.match(stale.stdout, /drifted docs\/architecture\.md/);
  });

  it("reports draft and invalid approval records", async () => {
    const { dir } = await setupRepo();
    const draft = await runCli(dir, "approval-status");
    assert.equal(draft.code, 1);
    assert.match(draft.stdout, /Approval state: draft/);
    assert.match(draft.stdout, /no approval record/);

    await writeFile(join(dir, APPROVAL_FILE), "{ invalid");
    const invalid = await runCli(dir, "approval-status");
    assert.equal(invalid.code, 1);
    assert.match(invalid.stderr, /invalid loomcode\.approvals\.json/i);
  });

  it("re-approves after a committed planning change and replaces hashes", async () => {
    const { dir } = await setupRepo();
    assert.equal((await runCli(dir, "approve")).code, 0);
    const first = await readApproval(dir);

    await writeFile(join(dir, "docs/requirements.md"), "# Requirements v2\n");
    assert.equal((await runGit(["add", "docs/requirements.md"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "docs: change requirements"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
    const stale = await runCli(dir, "approval-status");
    assert.equal(stale.code, 1);
    assert.match(stale.stdout, /Approval state: stale/);

    const second = await runCli(dir, "approve");
    assert.equal(second.code, 0, second.stderr);
    const updated = await readApproval(dir);
    assert.notEqual(updated.files["docs/requirements.md"], first.files["docs/requirements.md"]);
    assert.equal((await runCli(dir, "approval-status")).code, 0);
  });

  it("fails closed on a legacy four-key record and replaces it cleanly with the three-key format", async () => {
    const { dir } = await setupRepo();
    const legacyFiles = {
      ...createApprovalRecord(CONTENTS).files,
      "docs/backlog.md": sha256NormalizedHex("# Backlog\n"),
    };
    const legacyText = `${JSON.stringify({ schemaVersion: 1, files: legacyFiles }, null, 2)}\n`;
    await writeFile(join(dir, APPROVAL_FILE), legacyText);
    assert.equal((await runGit(["add", APPROVAL_FILE], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "legacy approval"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);

    const status = await runCli(dir, "approval-status");
    assert.equal(status.code, 1);
    assert.match(
      status.stderr,
      /invalid loomcode\.approvals\.json.*unknown path\(s\): docs\/backlog\.md/i,
    );

    const approved = await runCli(dir, "approve");
    assert.equal(approved.code, 0, approved.stderr);
    const record = await readApproval(dir);
    assert.deepEqual(Object.keys(record.files), [...APPROVAL_TARGETS]);
    assert.equal((await runCli(dir, "approval-status")).code, 0);
  });

  it("refuses dirty trees and non-base branches without writing an approval record", async () => {
    const dirty = await setupRepo();
    await writeFile(join(dirty.dir, "notes.txt"), "uncommitted\n");
    const dirtyResult = await runCli(dirty.dir, "approve");
    assert.equal(dirtyResult.code, 1);
    assert.match(dirtyResult.stderr, /uncommitted|clean/i);
    assert.equal(await readApprovalMissing(dirty.dir), true);

    const branch = await setupRepo();
    assert.equal((await runGit(["checkout", "-q", "-b", "task/4-approve"], branch.dir)).code, 0);
    const branchResult = await runCli(branch.dir, "approve");
    assert.equal(branchResult.code, 1);
    assert.match(branchResult.stderr, /active base branch/i);
    assert.equal(await readApprovalMissing(branch.dir), true);
  });

  it("refuses a pending approval branch whose changes include unexpected whitespace paths", async () => {
    const { dir, origin } = await setupRepo();
    const baseHead = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    assert.equal((await runGit(["checkout", "-q", "-b", "loomcode/approval"], dir)).code, 0);
    await writeFile(
      join(dir, APPROVAL_FILE),
      serializeApprovalRecord(createApprovalRecord(CONTENTS)),
    );
    await writeFile(join(dir, "loomcode.approvals.json "), "unexpected\n");
    assert.equal((await runGit(["add", "."], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "pending approval"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "loomcode/approval"], dir)).code, 0);
    assert.equal((await runGit(["checkout", "-q", "main"], dir)).code, 0);
    assert.equal((await runGit(["branch", "-D", "loomcode/approval"], dir)).code, 0);

    const result = await runCli(dir, "approve");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Refusing to merge pending remote branch/);
    assert.match(result.stderr, /changes outside the approval allowlist/);
    assert.equal((await runGit(["rev-parse", "HEAD"], dir)).stdout.trim(), baseHead);
    assert.equal((await runGit(["rev-parse", "refs/heads/main"], origin)).stdout.trim(), baseHead);
    assert.equal(await readApprovalMissing(dir), true);
  });

  it("keeps the local approval commit when push fails and retries cleanly", async () => {
    const { dir, origin } = await setupRepo();
    const hookPath = join(origin, "hooks", "pre-receive");
    await writeFile(hookPath, "#!/bin/sh\necho 'push rejected by test' >&2\nexit 1\n");
    await chmod(hookPath, 0o755);

    const failed = await runCli(dir, "approve");
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /push|failed/i);
    assert.equal(await readApprovalMissing(dir), true);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
    const branch = await runGit(["branch", "--list", "loomcode/approval"], dir);
    assert.match(branch.stdout, /loomcode\/approval/);

    await rm(hookPath);
    const retried = await runCli(dir, "approve");
    assert.equal(retried.code, 0, retried.stderr);
    assert.match(retried.stdout, /already committed on loomcode\/approval/);
    assert.match(
      retried.stdout,
      /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into main on origin/,
    );
    const commitCount = await runGit(["rev-list", "--count", "HEAD"], dir);
    assert.equal(commitCount.stdout.trim(), "3");
    assert.equal(await readApprovalMissing(dir), false);
  });

  it("reruns idempotently after an approval pull request is merged manually", async () => {
    const { dir } = await setupRepo();
    process.env.FAKE_GH_FAIL = "merge";
    let failed;
    try {
      failed = await runCli(dir, "approve");
    } finally {
      delete process.env.FAKE_GH_FAIL;
    }
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /was not merged/);
    assert.equal(await readApprovalMissing(dir), true);
    const approvalHead = (await runGit(["rev-parse", "loomcode/approval"], dir)).stdout.trim();
    const manual = await runProcess(
      "gh",
      [
        "pr",
        "merge",
        "1",
        "--repo",
        "acme/loomcode",
        "--merge",
        "--match-head-commit",
        approvalHead,
      ],
      dir,
    );
    assert.equal(manual.code, 0, manual.stderr);
    assert.equal(
      (await runGit(["push", "-q", "origin", "--delete", "loomcode/approval"], dir)).code,
      0,
    );

    const rerun = await runCli(dir, "approve");
    assert.equal(rerun.code, 0, rerun.stderr);
    assert.match(rerun.stdout, /already on main/);
    assert.doesNotMatch(rerun.stdout, /merged/);
    assert.equal(await readApprovalMissing(dir), false);
    const commits = await runGit(["rev-list", "--count", "HEAD"], dir);
    assert.equal(commits.stdout.trim(), "3");
    const branches = await runGit(["branch", "--list", "loomcode/approval"], dir);
    assert.equal(branches.stdout.trim(), "");
  });

  it("merges an approval pull request after the base branch advances", async () => {
    const { dir, origin } = await setupRepo();
    process.env.FAKE_GH_FAIL = "merge";
    let failed;
    try {
      failed = await runCli(dir, "approve");
    } finally {
      delete process.env.FAKE_GH_FAIL;
    }
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /was not merged/);

    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", origin, clone], cloneParent)).code, 0);
    await configureIdentity(clone);
    await writeFile(join(clone, "notes.txt"), "base advance\n");
    assert.equal((await runGit(["add", "notes.txt"], clone)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "base advance"], clone)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], clone)).code, 0);

    const retried = await runCli(dir, "approve");
    assert.equal(retried.code, 0, retried.stderr);
    assert.match(
      retried.stdout,
      /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into main on origin/,
    );
    const remoteNotes = await runGit(["show", "main:notes.txt"], origin);
    assert.equal(remoteNotes.code, 0, remoteNotes.stderr);
    assert.equal(remoteNotes.stdout.trim(), "base advance");
    assert.equal(await readApprovalMissing(dir), false);
    const parents = await runGit(["rev-list", "--parents", "-1", "main"], dir);
    assert.equal(parents.stdout.trim().split(/\s+/).length, 3);
  });

  it("stays idempotent when merged remote approval branch cleanup keeps failing", async () => {
    const { dir, origin } = await setupRepo();
    const hookPath = join(origin, "hooks", "pre-receive");
    await writeFile(
      hookPath,
      [
        "#!/bin/sh",
        "status=0",
        "while read old new ref; do",
        '  if [ "$new" = "0000000000000000000000000000000000000000" ] && [ "$ref" = "refs/heads/loomcode/approval" ]; then',
        "    echo 'delete forbidden' >&2",
        "    status=1",
        "  fi",
        "done",
        "exit $status",
        "",
      ].join("\n"),
    );
    await chmod(hookPath, 0o755);

    const first = await runCli(dir, "approve");
    assert.equal(first.code, 0, first.stderr);
    assert.match(
      first.stdout,
      /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into main on origin/,
    );
    assert.match(
      first.stdout,
      /warning: Failed to delete remote origin\/loomcode\/approval: .*delete forbidden/,
    );

    const second = await runCli(dir, "approve");
    assert.equal(second.code, 0, second.stderr);
    assert.match(second.stdout, /already on main/);
    assert.doesNotMatch(second.stdout, /merged https/);
    assert.match(
      second.stdout,
      /warning: Failed to delete merged remote origin\/loomcode\/approval: .*delete forbidden/,
    );
    const prs = await runProcess(
      "gh",
      [
        "pr",
        "list",
        "--repo",
        "acme/loomcode",
        "--state",
        "open",
        "--json",
        "number,url,headRefName,baseRefName,isCrossRepository",
      ],
      dir,
    );
    assert.equal(prs.code, 0, prs.stderr);
    assert.deepEqual(JSON.parse(prs.stdout), []);
    const commits = await runGit(["rev-list", "--count", "HEAD"], dir);
    assert.equal(commits.stdout.trim(), "3");
  });

  it("refuses to approve when the base branch is ahead of or diverged from the remote", async () => {
    const ahead = await setupRepo();
    await writeFile(join(ahead.dir, "local.txt"), "ahead\n");
    assert.equal((await runGit(["add", "local.txt"], ahead.dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "local"], ahead.dir)).code, 0);
    const aheadResult = await runCli(ahead.dir, "approve");
    assert.equal(aheadResult.code, 1);
    assert.match(aheadResult.stderr, /ahead of .*refusing to sync/);
    assert.equal(await readApprovalMissing(ahead.dir), true);
    const aheadBranches = await runGit(["branch", "--list", "loomcode/approval"], ahead.dir);
    assert.equal(aheadBranches.stdout.trim(), "");

    const diverged = await setupRepo();
    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", diverged.origin, clone], cloneParent)).code, 0);
    await configureIdentity(clone);
    await writeFile(join(clone, "remote.txt"), "remote\n");
    assert.equal((await runGit(["add", "remote.txt"], clone)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "remote"], clone)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], clone)).code, 0);
    await writeFile(join(diverged.dir, "local.txt"), "local\n");
    assert.equal((await runGit(["add", "local.txt"], diverged.dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "local"], diverged.dir)).code, 0);
    const divergedResult = await runCli(diverged.dir, "approve");
    assert.equal(divergedResult.code, 1);
    assert.match(divergedResult.stderr, /diverged from .*refusing to sync/);
    assert.equal(await readApprovalMissing(diverged.dir), true);
  });

  it("records approval on the active release branch", async () => {
    const { dir, origin } = await setupRepo("release/v0.1.0");
    assert.equal((await runGit(["branch", "main"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "-u", "origin", "main"], dir)).code, 0);
    const result = await runCli(dir, "approve");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /base branch release\/v0\.1\.0/);
    assert.match(
      result.stdout,
      /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into release\/v0\.1\.0 on origin/,
    );

    const refs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.match(refs.stdout, /refs\/heads\/release\/v0\.1\.0/);
    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", origin, clone], cloneParent)).code, 0);
    assert.equal((await runCli(clone, "approval-status")).code, 0);
  });

  it("fetches and prunes the selected remote before resolving the active base branch", async () => {
    const { dir, origin } = await setupRepo();
    assert.equal((await runGit(["branch", "release/v0.1.0", "main"], origin)).code, 0);
    const remoteOnly = await runCli(dir, "approve");
    assert.equal(remoteOnly.code, 1);
    assert.match(remoteOnly.stderr, /active base branch 'release\/v0\.1\.0'/);
    assert.equal(await readApprovalMissing(dir), true);
    assert.equal((await runGit(["branch", "-D", "release/v0.1.0"], origin)).code, 0);

    const pruned = await runCli(dir, "approve");
    assert.equal(pruned.code, 0, pruned.stderr);
    assert.match(pruned.stdout, /base branch main/);
  });

  it("pushes approval to a named GitHub remote other than origin", async () => {
    const { dir, origin } = await setupRepo("main", "upstream");
    const result = await runCli(dir, "approve");
    assert.equal(result.code, 0, result.stderr);
    assert.match(
      result.stdout,
      /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into main on upstream/,
    );

    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", origin, clone], cloneParent)).code, 0);
    const status = await runCli(clone, "approval-status");
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, /Approval state: approved/);
  });

  it(
    "rejects a committed symlink approval path without touching its target",
    { skip: process.platform === "win32" },
    async () => {
      const { dir } = await setupRepo();
      const outsideDir = await makeTempDir();
      dirs.push(outsideDir);
      const outsideTarget = join(outsideDir, "approval.json");
      await symlink(outsideTarget, join(dir, APPROVAL_FILE));
      assert.equal((await runGit(["add", APPROVAL_FILE], dir)).code, 0);
      assert.equal(
        (await runGit(["commit", "-q", "-m", "chore: add approval symlink"], dir)).code,
        0,
      );
      assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);

      const result = await runCli(dir, "approve");
      assert.equal(result.code, 1);
      assert.match(result.stderr, /regular file.*symlink/i);
      assert.equal(await readApprovalMissing(outsideDir), true);
      const status = await runGit(["status", "--porcelain"], dir);
      assert.equal(status.stdout, "");
      const kind = await runGit(["ls-files", "--stage", APPROVAL_FILE], dir);
      assert.match(kind.stdout, /^120000 /m);
    },
  );

  it("fails closed when an identical approval file is untracked and ignored", async () => {
    const { dir, origin } = await setupRepo();
    const serialized = serializeApprovalRecord(createApprovalRecord(CONTENTS));
    await writeFile(join(dir, APPROVAL_FILE), serialized);
    await writeFile(join(dir, ".git", "info", "exclude"), `${APPROVAL_FILE}\n`);

    const result = await runCli(dir, "approve");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /loomcode\.approvals\.json.*not tracked/i);
    const localStatus = await runCli(dir, "approval-status");
    assert.equal(localStatus.code, 1);
    assert.match(localStatus.stderr, /loomcode\.approvals\.json.*not committed/i);
    assert.equal((await runGit(["rev-list", "--count", "HEAD"], dir)).stdout.trim(), "1");
    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", origin, clone], cloneParent)).code, 0);
    assert.match((await runCli(clone, "approval-status")).stdout, /Approval state: draft/);
  });

  it("fails closed when an approval target is ignored and untracked", async () => {
    const { dir } = await setupRepo();
    assert.equal((await runGit(["rm", "--cached", "-q", "docs/requirements.md"], dir)).code, 0);
    await writeFile(join(dir, ".gitignore"), "docs/requirements.md\n");
    assert.equal((await runGit(["add", ".gitignore"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "stop tracking requirements"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);

    const result = await runCli(dir, "approve");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /docs\/requirements\.md.*not tracked/i);
    assert.equal(await readApprovalMissing(dir), true);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
  });

  it("fails closed when a remote has an additional non-GitHub push URL", async () => {
    const { dir } = await setupRepo();
    assert.equal(
      (await runGit(["remote", "set-url", "--push", "origin", GITHUB_REMOTE], dir)).code,
      0,
    );
    assert.equal(
      (await runGit(["remote", "set-url", "--add", "--push", "origin", "/tmp/non-github.git"], dir))
        .code,
      0,
    );

    const result = await runCli(dir, "approve");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /no github remote/i);
    assert.equal(await readApprovalMissing(dir), true);
    assert.equal((await runGit(["rev-list", "--count", "HEAD"], dir)).stdout.trim(), "1");
  });

  it("bundles allowlisted draft edits into a single approval pull request", async () => {
    const { dir, origin } = await setupRepo();
    await writeFile(join(dir, "docs/requirements.md"), "# Requirements v2\n");
    await writeFile(join(dir, "docs/backlog.md"), "# Backlog draft\n");
    await mkdir(join(dir, ".claude"), { recursive: true });
    await writeFile(join(dir, ".claude/settings.json"), '{"permissions":{"ask":[]}}\n');
    await writeFile(join(dir, ".gitignore"), ".loomcode/\n");

    const result = await runCli(dir, "approve");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Approval recorded/);
    assert.match(result.stdout, /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into main/);

    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
    assert.equal(
      (await runGit(["show", "HEAD:docs/requirements.md"], dir)).stdout,
      "# Requirements v2\n",
    );
    assert.equal(
      (await runGit(["show", "HEAD:docs/backlog.md"], dir)).stdout,
      "# Backlog draft\n",
    );
    assert.equal(
      (await runGit(["show", "HEAD:.claude/settings.json"], dir)).stdout,
      '{"permissions":{"ask":[]}}\n',
    );
    assert.equal((await runGit(["show", "HEAD:.gitignore"], dir)).stdout, ".loomcode/\n");
    assert.equal(
      (await runGit(["log", "-1", "--format=%s"], dir)).stdout.trim(),
      "Merge pull request #1 from loomcode/approval",
    );
    const localHead = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
    const remoteHead = (await runGit(["rev-parse", "refs/heads/main"], origin)).stdout.trim();
    assert.equal(localHead, remoteHead);
    assert.equal((await runGit(["branch", "--list", "loomcode/approval"], dir)).stdout.trim(), "");
    const remoteRefs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(remoteRefs.stdout, /loomcode\/approval/);

    const status = await runCli(dir, "approval-status");
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, /Approval state: approved/);

    const cloneParent = await makeTempDir();
    dirs.push(cloneParent);
    const clone = join(cloneParent, "clone");
    assert.equal((await runGit(["clone", "-q", origin, clone], cloneParent)).code, 0);
    assert.equal(await readFile(join(clone, "docs/requirements.md"), "utf8"), "# Requirements v2\n");
    assert.equal(
      await readFile(join(clone, ".claude/settings.json"), "utf8"),
      '{"permissions":{"ask":[]}}\n',
    );
    const cloneStatus = await runCli(clone, "approval-status");
    assert.equal(cloneStatus.code, 0, cloneStatus.stderr);
    assert.match(cloneStatus.stdout, /Approval state: approved/);
  });

  it("rolls back bundled drafts and deletes a new approval branch when push fails", async () => {
    const { dir, origin } = await setupRepo();
    await writeFile(join(dir, "docs/backlog.md"), "# Backlog v1\n");
    assert.equal((await runGit(["add", "docs/backlog.md"], dir)).code, 0);
    assert.equal((await runGit(["commit", "-q", "-m", "add backlog"], dir)).code, 0);
    assert.equal((await runGit(["push", "-q", "origin", "main"], dir)).code, 0);
    const baseHead = (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();

    await writeFile(join(dir, "docs/requirements.md"), "# Requirements draft\n");
    await writeFile(join(dir, "docs/backlog.md"), "# Backlog draft\n");
    await mkdir(join(dir, ".claude"), { recursive: true });
    await writeFile(join(dir, ".claude/settings.json"), '{"draft":true}\n');
    await writeFile(join(dir, ".gitignore"), ".loomcode/\n");

    const hookPath = join(origin, "hooks", "pre-receive");
    await writeFile(hookPath, "#!/bin/sh\necho 'push rejected by test' >&2\nexit 1\n");
    await chmod(hookPath, 0o755);

    const failed = await runCli(dir, "approve");
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /push|rejected/i);
    assert.equal((await runGit(["rev-parse", "HEAD"], dir)).stdout.trim(), baseHead);
    assert.equal(await readApprovalMissing(dir), true);
    assert.equal((await runGit(["branch", "--list", "loomcode/approval"], dir)).stdout.trim(), "");
    const remoteRefs = await runGit(["for-each-ref", "--format=%(refname)", "refs/heads"], origin);
    assert.doesNotMatch(remoteRefs.stdout, /loomcode\/approval/);
    assert.equal(
      await readFile(join(dir, "docs/requirements.md"), "utf8"),
      "# Requirements draft\n",
    );
    assert.equal(await readFile(join(dir, "docs/backlog.md"), "utf8"), "# Backlog draft\n");
    assert.equal(
      await readFile(join(dir, ".claude/settings.json"), "utf8"),
      '{"draft":true}\n',
    );
    assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), ".loomcode/\n");
    const status = (await runGit(["status", "--porcelain"], dir)).stdout;
    assert.match(status, /^ M docs\/backlog\.md$/m);
    assert.match(status, /^ M docs\/requirements\.md$/m);
    assert.match(status, /^\?\? \.claude\/settings\.json$/m);
    assert.match(status, /^\?\? \.gitignore$/m);
  });

  it("keeps a pushed bundled branch after merge failure and rejects new local edits on retry", async () => {
    const { dir } = await setupRepo();
    await writeFile(join(dir, "docs/requirements.md"), "# Requirements draft\n");
    process.env.FAKE_GH_FAIL = "merge";
    let failed;
    try {
      failed = await runCli(dir, "approve");
    } finally {
      delete process.env.FAKE_GH_FAIL;
    }
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /was not merged/);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
    assert.equal(
      await readFile(join(dir, "docs/requirements.md"), "utf8"),
      "# Requirements\n",
    );
    assert.equal(await readApprovalMissing(dir), true);
    const approvalBranch = await runGit(["branch", "--list", "loomcode/approval"], dir);
    assert.match(approvalBranch.stdout, /loomcode\/approval/);

    await writeFile(join(dir, "docs/backlog.md"), "# New local edit\n");
    const blocked = await runCli(dir, "approve");
    assert.equal(blocked.code, 1);
    assert.match(
      blocked.stderr,
      /pending approval branch.*local changes|local changes.*pending/i,
    );

    await rm(join(dir, "docs/backlog.md"));
    const retried = await runCli(dir, "approve");
    assert.equal(retried.code, 0, retried.stderr);
    assert.match(
      retried.stdout,
      /merged https:\/\/github\.com\/acme\/loomcode\/pull\/1 into main/,
    );
    assert.equal(
      await readFile(join(dir, "docs/requirements.md"), "utf8"),
      "# Requirements draft\n",
    );
    assert.equal(await readApprovalMissing(dir), false);
    assert.equal((await runCli(dir, "approval-status")).code, 0);
    assert.equal((await runGit(["status", "--porcelain"], dir)).stdout, "");
    assert.equal((await runGit(["branch", "--list", "loomcode/approval"], dir)).stdout.trim(), "");
  });

  it("rejects unknown options for approve and approval-status", async () => {
    const { dir } = await setupRepo();
    for (const args of [
      ["approve", "--force"],
      ["approval-status", "--json"],
    ]) {
      const result = await runCli(dir, ...args);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /unknown option|usage/i);
    }
  });
});

async function readApprovalMissing(dir: string): Promise<boolean> {
  try {
    await readFile(join(dir, APPROVAL_FILE), "utf8");
    return false;
  } catch {
    return true;
  }
}
