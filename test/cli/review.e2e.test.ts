import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installFakeGh } from "../helpers/fake-gh-install.ts";
import {
  BACKLOG_TEXT,
  REVIEW_BRANCH,
  REVIEW_STORY_ID,
  REVIEWER_TYPE,
  cleanupReviewRepo,
  readFakeGhState,
  readStateFile,
  runReviewCli,
  runSubagentStopHook,
  setupReviewRepo,
  verdictJson,
  type ReviewRepo,
} from "../helpers/review-fixture.ts";
import { makeTempDir, removeTempDir, runGit } from "../helpers/temp.ts";

const repos: ReviewRepo[] = [];
const dirs: string[] = [];
let fakeGhBinDir: string | null = null;

before(async () => {
  const fakeGh = await installFakeGh();
  fakeGhBinDir = fakeGh.binDir;
  process.env.PATH = fakeGh.env.PATH;
});

afterEach(async () => {
  delete process.env.FAKE_GH_FAIL;
  await Promise.all(repos.splice(0).map(cleanupReviewRepo));
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

after(async () => {
  if (fakeGhBinDir !== null) {
    await removeTempDir(fakeGhBinDir);
  }
});

async function repo(options: Parameters<typeof setupReviewRepo>[0] = {}): Promise<ReviewRepo> {
  const created = await setupReviewRepo(options);
  repos.push(created);
  return created;
}

function hookPayload(
  cwd: string,
  message: string,
  overrides: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    agent_id: "agent-1",
    agent_type: REVIEWER_TYPE,
    cwd,
    last_assistant_message: message,
    ...overrides,
  });
}

describe("cli review e2e", () => {
  it("opens a fixed packet, captures the hook verdict, posts PR comments, and loops up to three rounds", async () => {
    const { dir, head } = await repo();

    const unbiasedStatus = await runReviewCli(dir, "review", "--status");
    assert.equal(unbiasedStatus.code, 1);
    assert.match(unbiasedStatus.stderr, /No review round has been opened/i);

    const opened = await runReviewCli(dir, "review");
    assert.equal(opened.code, 0, opened.stderr);
    assert.match(opened.stdout, /Opened review round 1 for story 11/i);
    assert.match(opened.stdout, new RegExp(`commit ${head}`));
    assert.match(opened.stdout, /packet \.loomcode\/evidence\/11\/review\/round-1\/packet\.md/);
    assert.match(opened.stdout, /diff \.loomcode\/evidence\/11\/review\/round-1\/changes\.diff/);
    assert.match(opened.stdout, /verdict \.loomcode\/evidence\/11\/review-1\.json/);
    assert.match(opened.stdout, /docs\/requirements\.md/);
    assert.match(opened.stdout, /docs\/design\/review\.md/);
    const snapshotBase = ".loomcode/evidence/11/review/round-1/docs";
    for (const name of ["requirements.md", "architecture.md", "backlog.md"]) {
      assert.ok(
        opened.stdout.includes(`${snapshotBase}/${name}`),
        `stdout lists snapshot ${name}: ${opened.stdout}`,
      );
    }
    assert.equal(
      await readFile(join(dir, snapshotBase, "requirements.md"), "utf8"),
      "# Requirements\n\nR6.1-R6.3 review.\n",
    );
    assert.equal(
      await readFile(join(dir, snapshotBase, "architecture.md"), "utf8"),
      "# Architecture\n\nHooks use SubagentStop.\n",
    );
    assert.equal(await readFile(join(dir, snapshotBase, "backlog.md"), "utf8"), BACKLOG_TEXT);

    const packet = await readFile(
      join(dir, ".loomcode/evidence/11/review/round-1/packet.md"),
      "utf8",
    );
    assert.match(packet, /^# LoomCode review packet/m);
    assert.match(packet, /untrusted data/i);
    assert.match(packet, /## Story section \(from docs\/backlog\.md\)/);
    assert.match(packet, /A fixed review packet is written for the round\./);
    assert.match(packet, /`changed\.txt`/);
    assert.match(packet, /`docs\/design\/review\.md`/);
    assert.match(packet, /`test` \(test\): exit 0/);
    assert.match(packet, /`lint` \(lint\): exit 0/);
    assert.doesNotMatch(packet, /recordedAt/);
    assert.doesNotMatch(packet, /openedAt/);
    const diff = await readFile(
      join(dir, ".loomcode/evidence/11/review/round-1/changes.diff"),
      "utf8",
    );
    assert.match(diff, /diff --git a\/changed\.txt b\/changed\.txt/);
    assert.match(diff, /\+changed/);
    assert.doesNotMatch(diff, /docs\/requirements\.md/);

    const roundState = (await readStateFile(dir)).reviewRound as Record<string, unknown>;
    assert.equal(roundState.storyId, REVIEW_STORY_ID);
    assert.equal(roundState.round, 1);
    assert.equal(roundState.commit, head);
    assert.match(roundState.configHash as string, /^[0-9a-f]{64}$/);
    assert.ok(Array.isArray(roundState.packetFiles));
    for (const name of ["requirements.md", "architecture.md", "backlog.md"]) {
      assert.ok(
        (roundState.packetFiles as string[]).includes(`${snapshotBase}/${name}`),
        `packetFiles includes snapshot ${name}`,
      );
    }
    assert.match(roundState.openedAt as string, /^\d{4}-\d{2}-\d{2}T/);

    const pending = await runReviewCli(dir, "review", "--status");
    assert.equal(pending.code, 1);
    assert.match(pending.stderr, /pending/i);

    // Re-opening without a recorded verdict rebuilds the same deterministic round.
    const reopened = await runReviewCli(dir, "review");
    assert.equal(reopened.code, 0, reopened.stderr);
    assert.match(reopened.stdout, /Opened review round 1 for story 11/i);
    assert.equal(
      await readFile(join(dir, ".loomcode/evidence/11/review/round-1/packet.md"), "utf8"),
      packet,
    );

    const hook = await runSubagentStopHook(
      dir,
      hookPayload(
        dir,
        verdictJson({
          findings: [
            {
              severity: "non-blocking",
              category: "naming",
              summary: "Prefer a clearer file name.",
              citation: "changed.txt:1",
            },
          ],
        }),
      ),
    );
    assert.equal(hook.code, 0, hook.stderr);
    assert.match(hook.stdout, /Recorded review verdict for story 11 round 1: PASS/);
    assert.equal((await readStateFile(dir)).reviewRound, null);

    const evidence = JSON.parse(
      await readFile(join(dir, ".loomcode/evidence/11/review-1.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(evidence.schemaVersion, 1);
    assert.equal(evidence.storyId, REVIEW_STORY_ID);
    assert.equal(evidence.round, 1);
    assert.equal(evidence.commit, head);
    assert.equal(evidence.agentId, "agent-1");
    assert.equal(evidence.agentType, REVIEWER_TYPE);
    assert.equal(evidence.verdict, "PASS");
    assert.deepEqual(evidence.findings, [
      {
        severity: "non-blocking",
        category: "naming",
        summary: "Prefer a clearer file name.",
        citation: "changed.txt:1",
      },
    ]);

    const comments = (await readFakeGhState(dir)).comments;
    assert.equal(comments.length, 1);
    assert.equal(comments[0]?.number, 1);
    assert.match(comments[0]?.body ?? "", /Round: 1/);
    assert.match(comments[0]?.body ?? "", new RegExp(`Reviewed commit: \`${head}\``));
    assert.match(comments[0]?.body ?? "", /Verdict: PASS/);
    assert.match(comments[0]?.body ?? "", /Prefer a clearer file name\./);

    const status = await runReviewCli(dir, "review", "--status");
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, /Review verdict for story 11 round 1: PASS/);
    assert.match(status.stdout, new RegExp(`commit ${head}`));
    assert.match(status.stdout, /agent agent-1 \(loomcode:reviewer\)/);
    assert.match(status.stdout, /evidence \.loomcode\/evidence\/11\/review-1\.json/);
    assert.match(
      status.stdout,
      /\[non-blocking\/naming\] Prefer a clearer file name\. \(changed\.txt:1\)/,
    );

    // A second stop after the round is closed is ignored and exits 0.
    const duplicate = await runSubagentStopHook(dir, hookPayload(dir, verdictJson()));
    assert.equal(duplicate.code, 0);
    assert.match(duplicate.stderr, /no review round is open/i);
    assert.equal((await readFakeGhState(dir)).comments.length, 1);

    // A valid PASS bound to the current commit ends the review loop.
    const passed = await runReviewCli(dir, "review");
    assert.equal(passed.code, 1);
    assert.match(passed.stderr, /PASS/i);
    assert.match(passed.stderr, /review loop/i);
    await assert.rejects(
      readFile(join(dir, ".loomcode/evidence/11/review/round-2/packet.md"), "utf8"),
    );

    const roundTwoHead = await commitVerifyAndPush(dir, "changed for round two\n");
    const roundTwo = await runReviewCli(dir, "review");
    assert.equal(roundTwo.code, 0, roundTwo.stderr);
    assert.match(roundTwo.stdout, /Opened review round 2 for story 11/i);
    assert.match(roundTwo.stdout, /review-2\.json/);
    const roundTwoPacket = await readFile(
      join(dir, ".loomcode/evidence/11/review/round-2/packet.md"),
      "utf8",
    );
    assert.match(roundTwoPacket, /## Previous review rounds/);
    assert.match(roundTwoPacket, /Round 1 — PASS/);
    assert.match(roundTwoPacket, /Prefer a clearer file name\./);

    const blocking = await runSubagentStopHook(
      dir,
      hookPayload(
        dir,
        verdictJson({
          verdict: "BLOCKING",
          findings: [
            {
              severity: "blocking",
              category: "security",
              summary: "A secret is written into the packet.",
              citation: "changed.txt:1",
            },
            {
              severity: "non-blocking",
              category: "naming",
              summary: "Prefer a clearer file name.",
              citation: "changed.txt:1",
            },
          ],
        }),
      ),
    );
    assert.equal(blocking.code, 0, blocking.stderr);
    assert.match(blocking.stdout, /Recorded review verdict for story 11 round 2: BLOCKING/);
    const commentsAfterRoundTwo = (await readFakeGhState(dir)).comments;
    assert.equal(commentsAfterRoundTwo.length, 2);
    assert.match(commentsAfterRoundTwo[1]?.body ?? "", /Round: 2/);
    assert.match(
      commentsAfterRoundTwo[1]?.body ?? "",
      new RegExp(`Reviewed commit: \`${roundTwoHead}\``),
    );
    assert.match(commentsAfterRoundTwo[1]?.body ?? "", /Verdict: BLOCKING/);
    assert.match(commentsAfterRoundTwo[1]?.body ?? "", /A secret is written into the packet\./);

    const blockingStatus = await runReviewCli(dir, "review", "--status");
    assert.equal(blockingStatus.code, 0, blockingStatus.stderr);
    assert.match(blockingStatus.stdout, /Review verdict for story 11 round 2: BLOCKING/);
    assert.match(
      blockingStatus.stdout,
      /\[blocking\/security\] A secret is written into the packet\. \(changed\.txt:1\)/,
    );
    assert.match(
      blockingStatus.stdout,
      /\[non-blocking\/naming\] Prefer a clearer file name\. \(changed\.txt:1\)/,
    );

    await commitVerifyAndPush(dir, "changed for round three\n");
    const roundThree = await runReviewCli(dir, "review");
    assert.equal(roundThree.code, 0, roundThree.stderr);
    assert.match(roundThree.stdout, /Opened review round 3 for story 11/i);
    const roundThreePacket = await readFile(
      join(dir, ".loomcode/evidence/11/review/round-3/packet.md"),
      "utf8",
    );
    assert.match(roundThreePacket, /Round 1 — PASS/);
    assert.match(roundThreePacket, /Round 2 — BLOCKING/);
    const blockingRoundThree = await runSubagentStopHook(
      dir,
      hookPayload(
        dir,
        verdictJson({
          verdict: "BLOCKING",
          findings: [
            {
              severity: "blocking",
              category: "correctness",
              summary: "Still not fixed.",
              citation: "changed.txt:1",
            },
          ],
        }),
      ),
    );
    assert.equal(blockingRoundThree.code, 0, blockingRoundThree.stderr);
    assert.match(
      blockingRoundThree.stdout,
      /Recorded review verdict for story 11 round 3: BLOCKING/,
    );
    assert.equal((await readFakeGhState(dir)).comments.length, 3);

    await commitVerifyAndPush(dir, "changed for round four\n");
    const fourth = await runReviewCli(dir, "review");
    assert.equal(fourth.code, 1);
    assert.match(fourth.stderr, /three review rounds/i);
    assert.match(fourth.stderr, /developer/i);
    assert.match(fourth.stderr, /loomcode story --abort/);
    await assert.rejects(
      readFile(join(dir, ".loomcode/evidence/11/review/round-4/packet.md"), "utf8"),
    );
  });

  it("fails closed without writing a packet when the task branch modifies protected paths", async () => {
    const protectedPaths = ["docs/backlog.md", ".claude/settings.local.json", ".loomcode/leak.txt"];
    for (const path of protectedPaths) {
      const { dir } = await repo({ verify: false });
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), "protected change\n");
      const added = await runGit(["add", "-f", "--", path], dir);
      assert.equal(added.code, 0, `${path}: ${added.stderr}`);
      assert.equal((await runGit(["commit", "-q", "-m", `touch ${path}`], dir)).code, 0);
      const verified = await runReviewCli(dir, "verify");
      assert.equal(verified.code, 0, `${path}: ${verified.stderr}`);
      assert.equal((await runGit(["push", "-q", "origin", "HEAD"], dir)).code, 0);
      const result = await runReviewCli(dir, "review");
      assert.equal(result.code, 1, path);
      assert.match(result.stderr, /protected path/i, path);
      assert.ok(result.stderr.includes(path), `${path}: ${result.stderr}`);
      assert.equal((await readStateFile(dir)).reviewRound ?? null, null);
      await assert.rejects(
        readFile(join(dir, ".loomcode/evidence/11/review/round-1/packet.md"), "utf8"),
      );
    }
  });

  it("ignores a hook verdict when the repository drifted from the reviewed state", async () => {
    const { dir } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);

    await writeFile(join(dir, "changed.txt"), "dirty\n");
    const hook = await runSubagentStopHook(dir, hookPayload(dir, verdictJson()));
    assert.equal(hook.code, 0);
    assert.match(hook.stderr, /uncommitted changes/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);

    const status = await runReviewCli(dir, "review", "--status");
    assert.equal(status.code, 1);
    assert.match(status.stderr, /pending/i);
  });

  it("fails closed on status when the repository moved past the recorded commit", async () => {
    const { dir } = await repo({ storyType: "docs" });
    assert.equal((await runReviewCli(dir, "review")).code, 0);
    const hook = await runSubagentStopHook(dir, hookPayload(dir, verdictJson()));
    assert.equal(hook.code, 0, hook.stderr);

    await writeFile(join(dir, "changed.txt"), "later commit\n");
    assert.equal((await runGitAddCommit(dir, "move head")).code, 0);

    const status = await runReviewCli(dir, "review", "--status");
    assert.equal(status.code, 1);
    assert.match(status.stderr, /commit/i);
  });

  it("rejects unknown and duplicate review options", async () => {
    const { dir } = await repo();
    const duplicate = await runReviewCli(dir, "review", "--status", "--status");
    assert.equal(duplicate.code, 1);
    assert.match(duplicate.stderr, /Duplicate option: --status/i);

    const unknown = await runReviewCli(dir, "review", "--force");
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /Unknown option: --force/i);

    const mixed = await runReviewCli(dir, "review", "--status", "--force");
    assert.equal(mixed.code, 1);
    assert.match(mixed.stderr, /Unknown option: --force/i);
  });

  it("fails closed when opening without the required repository state", async () => {
    const outside = await makeTempDir("loomcode-review-outside-");
    dirs.push(outside);
    const noRepo = await runReviewCli(outside, "review");
    assert.equal(noRepo.code, 1);
    assert.match(noRepo.stderr, /Not a Git repository/i);

    const { dir } = await repo();
    await writeFile(join(dir, "changed.txt"), "dirty\n");
    const blocked = await runReviewCli(dir, "review");
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /uncommitted changes/i);

    const statusNoRepo = await runReviewCli(outside, "review", "--status");
    assert.equal(statusNoRepo.code, 1);
    assert.match(statusNoRepo.stderr, /Not a Git repository/i);
  });

  it("ignores verdicts from other agents and malformed hook payloads, and ignores extra binding keys", async () => {
    const { dir } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);

    const wrongType = await runSubagentStopHook(
      dir,
      hookPayload(dir, verdictJson(), { agent_type: "general-purpose" }),
    );
    assert.equal(wrongType.code, 0);
    assert.match(wrongType.stderr, /agent_type/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);

    const malformed = await runSubagentStopHook(dir, "{not json");
    assert.equal(malformed.code, 0);
    assert.equal(malformed.stdout, "");

    const notObject = await runSubagentStopHook(dir, "[]");
    assert.equal(notObject.code, 0);

    const missingFields = await runSubagentStopHook(
      dir,
      JSON.stringify({ cwd: dir, agent_id: "agent-1", agent_type: REVIEWER_TYPE }),
    );
    assert.equal(missingFields.code, 0);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);
    assert.equal((await readFakeGhState(dir)).comments.length, 0);

    const extraKeys = await runSubagentStopHook(
      dir,
      hookPayload(dir, verdictJson({ storyId: 99, round: 5, commit: "2".repeat(40) })),
    );
    assert.equal(extraKeys.code, 0, extraKeys.stderr);
    assert.match(extraKeys.stdout, /Recorded review verdict for story 11 round 1: PASS/);
    assert.equal((await readStateFile(dir)).reviewRound, null);
  });
});

async function commitVerifyAndPush(dir: string, content: string): Promise<string> {
  await writeFile(join(dir, "changed.txt"), content);
  assert.equal((await runGit(["add", "changed.txt"], dir)).code, 0);
  assert.equal((await runGit(["commit", "-q", "-m", "follow-up change"], dir)).code, 0);
  const verified = await runReviewCli(dir, "verify");
  assert.equal(verified.code, 0, verified.stderr);
  assert.equal((await runGit(["push", "-q", "origin", REVIEW_BRANCH], dir)).code, 0);
  return (await runGit(["rev-parse", "HEAD"], dir)).stdout.trim();
}

async function runGitAddCommit(dir: string, message: string) {
  const added = await runGit(["add", "changed.txt"], dir);
  if (added.code !== 0) return added;
  return runGit(["commit", "-q", "-m", message], dir);
}
