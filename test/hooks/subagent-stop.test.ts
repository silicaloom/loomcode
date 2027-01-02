import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installFakeGh } from "../helpers/fake-gh-install.ts";
import {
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
  await Promise.all(repos.splice(0).map(cleanupReviewRepo));
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

after(async () => {
  if (fakeGhBinDir !== null) {
    await removeTempDir(fakeGhBinDir);
  }
});

async function repo(): Promise<ReviewRepo> {
  const created = await setupReviewRepo();
  repos.push(created);
  return created;
}

function payload(
  cwd: string | undefined,
  message: string,
  overrides: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    agent_id: "reviewer-agent",
    agent_type: REVIEWER_TYPE,
    ...(cwd === undefined ? {} : { cwd }),
    last_assistant_message: message,
    ...overrides,
  });
}

describe("SubagentStop hook", () => {
  it("exits 0 silently for malformed or incomplete payloads", async () => {
    const dir = await makeTempDir("loomcode-hook-empty-");
    dirs.push(dir);
    const inputs = [
      "",
      "{not json",
      "[]",
      "null",
      JSON.stringify({ cwd: dir }),
      JSON.stringify({
        cwd: dir,
        agent_id: "agent-1",
        agent_type: REVIEWER_TYPE,
        last_assistant_message: 42,
      }),
      JSON.stringify({
        cwd: dir,
        agent_id: 7,
        agent_type: REVIEWER_TYPE,
        last_assistant_message: "{}",
      }),
      JSON.stringify({
        cwd: dir,
        agent_id: "agent-1",
        agent_type: null,
        last_assistant_message: "{}",
      }),
    ];
    for (const input of inputs) {
      const result = await runSubagentStopHook(dir, input);
      assert.equal(result.code, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
  });

  it("ignores verdicts from non-reviewer agents and invalid agent ids", async () => {
    const dir = await makeTempDir("loomcode-hook-empty-");
    dirs.push(dir);

    const wrongType = await runSubagentStopHook(
      dir,
      payload(dir, verdictJson(), { agent_type: "general-purpose" }),
    );
    assert.equal(wrongType.code, 0);
    assert.equal(wrongType.stdout, "");
    assert.match(wrongType.stderr, /agent_type/i);

    const blankId = await runSubagentStopHook(
      dir,
      payload(dir, verdictJson(), { agent_id: "   " }),
    );
    assert.equal(blankId.code, 0);
    assert.equal(blankId.stdout, "");
    assert.match(blankId.stderr, /agent_id/i);

    const controlId = await runSubagentStopHook(
      dir,
      payload(dir, verdictJson(), { agent_id: "bad\nid" }),
    );
    assert.equal(controlId.code, 0);
    assert.equal(controlId.stdout, "");
    assert.match(controlId.stderr, /agent_id/i);
  });

  it("records a valid verdict using the payload cwd from a repository subdirectory", async () => {
    const { dir, head } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);
    const subdir = join(dir, "nested");
    await mkdir(subdir);

    const result = await runSubagentStopHook(subdir, payload(subdir, verdictJson()));
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Recorded review verdict for story 11 round 1: PASS/);
    assert.equal(result.stderr, "");

    const evidence = JSON.parse(
      await readFile(join(dir, ".loomcode/evidence/11/review-1.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(evidence.agentId, "reviewer-agent");
    assert.equal(evidence.agentType, REVIEWER_TYPE);
    assert.equal(evidence.commit, head);
    assert.equal((await readStateFile(dir)).reviewRound, null);
    const fakeGh = await readFakeGhState(dir);
    assert.equal(fakeGh.comments.length, 1);
    assert.equal(fakeGh.comments[0]?.number, 1);
    assert.match(fakeGh.comments[0]?.body ?? "", /Verdict: PASS/);
    assert.match(fakeGh.comments[0]?.body ?? "", new RegExp(`Reviewed commit: \`${head}\``));
  });

  it("falls back to the process working directory when the payload has no cwd", async () => {
    const { dir } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);

    const result = await runSubagentStopHook(dir, payload(undefined, verdictJson()));
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Recorded review verdict for story 11 round 1: PASS/);
    assert.equal((await readStateFile(dir)).reviewRound, null);
    assert.equal((await readFakeGhState(dir)).comments.length, 1);
  });

  it("ignores malformed verdicts and binds extra keys to the open round", async () => {
    const { dir, head } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);

    const prose = await runSubagentStopHook(dir, payload(dir, "Looks fine to me."));
    assert.equal(prose.code, 0);
    assert.equal(prose.stdout, "");
    assert.match(prose.stderr, /Invalid reviewer verdict/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);

    const malformedVerdict = await runSubagentStopHook(
      dir,
      payload(dir, JSON.stringify({ verdict: "LGTM", findings: [] })),
    );
    assert.equal(malformedVerdict.code, 0);
    assert.equal(malformedVerdict.stdout, "");
    assert.match(malformedVerdict.stderr, /verdict/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);
    assert.equal((await readFakeGhState(dir)).comments.length, 0);

    const result = await runSubagentStopHook(
      dir,
      payload(dir, verdictJson({ storyId: 12, round: 2, commit: "2".repeat(40) })),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Recorded review verdict for story 11 round 1: PASS/);
    assert.equal((await readStateFile(dir)).reviewRound, null);
    const evidence = JSON.parse(
      await readFile(join(dir, ".loomcode/evidence/11/review-1.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(evidence.storyId, 11);
    assert.equal(evidence.round, 1);
    assert.equal(evidence.commit, head);
    assert.equal((await readFakeGhState(dir)).comments.length, 1);
  });

  it("ignores verdicts when the repository or verification evidence drifted", async () => {
    const { dir } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);

    const verificationPath = join(dir, ".loomcode/evidence/11/verification.json");
    const originalVerification = await readFile(verificationPath, "utf8");
    await writeFile(verificationPath, "{not json");
    const corrupt = await runSubagentStopHook(dir, payload(dir, verdictJson()));
    assert.equal(corrupt.code, 0);
    assert.equal(corrupt.stdout, "");
    assert.match(corrupt.stderr, /corrupted/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);
    await writeFile(verificationPath, originalVerification);

    await writeFile(join(dir, "changed.txt"), "dirty\n");
    const dirty = await runSubagentStopHook(dir, payload(dir, verdictJson()));
    assert.equal(dirty.code, 0);
    assert.equal(dirty.stdout, "");
    assert.match(dirty.stderr, /uncommitted changes/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);
    assert.equal((await runGit(["checkout", "--", "changed.txt"], dir)).code, 0);
    assert.equal((await readFakeGhState(dir)).comments.length, 0);

    const valid = await runSubagentStopHook(dir, payload(dir, verdictJson()));
    assert.equal(valid.code, 0, valid.stderr);
    assert.equal((await readStateFile(dir)).reviewRound, null);
    assert.equal((await readFakeGhState(dir)).comments.length, 1);
  });

  it("fails closed without closing the round when the pull request cannot be commented on", async () => {
    const { dir } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);
    process.env.FAKE_GH_FAIL = "comment";
    try {
      const result = await runSubagentStopHook(dir, payload(dir, verdictJson()));
      assert.equal(result.code, 0);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /review comment/i);
      assert.notEqual((await readStateFile(dir)).reviewRound, null);
      await assert.rejects(
        readFile(join(dir, ".loomcode/evidence/11/review-1.json"), "utf8"),
      );
      assert.equal((await readFakeGhState(dir)).comments.length, 0);
    } finally {
      delete process.env.FAKE_GH_FAIL;
    }
  });

  it("ignores a verdict when no review round is open", async () => {
    const { dir } = await repo();
    const result = await runSubagentStopHook(dir, payload(dir, verdictJson()));
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /no review round is open/i);
  });
});
