import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  REVIEWER_TYPE,
  cleanupReviewRepo,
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

afterEach(async () => {
  await Promise.all(repos.splice(0).map(cleanupReviewRepo));
  await Promise.all(dirs.splice(0).map(removeTempDir));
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
      payload(dir, verdictJson(1), { agent_type: "general-purpose" }),
    );
    assert.equal(wrongType.code, 0);
    assert.equal(wrongType.stdout, "");
    assert.match(wrongType.stderr, /agent_type/i);

    const blankId = await runSubagentStopHook(
      dir,
      payload(dir, verdictJson(1), { agent_id: "   " }),
    );
    assert.equal(blankId.code, 0);
    assert.equal(blankId.stdout, "");
    assert.match(blankId.stderr, /agent_id/i);

    const controlId = await runSubagentStopHook(
      dir,
      payload(dir, verdictJson(1), { agent_id: "bad\nid" }),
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

    const result = await runSubagentStopHook(
      subdir,
      payload(subdir, verdictJson(1, { commit: head })),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Recorded review verdict for story 11 round 1: PASS/);
    assert.equal(result.stderr, "");

    const evidence = JSON.parse(
      await readFile(join(dir, ".loomcode/evidence/11/review-1.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.equal(evidence.agentId, "reviewer-agent");
    assert.equal(evidence.agentType, REVIEWER_TYPE);
    assert.equal((await readStateFile(dir)).reviewRound, null);
  });

  it("falls back to the process working directory when the payload has no cwd", async () => {
    const { dir, head } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);

    const result = await runSubagentStopHook(
      dir,
      payload(undefined, verdictJson(1, { commit: head })),
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Recorded review verdict for story 11 round 1: PASS/);
    assert.equal((await readStateFile(dir)).reviewRound, null);
  });

  it("ignores matching-schema verdicts that do not bind to the open round", async () => {
    const { dir, head } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ storyId: 12 }, /story 12, expected 11/i],
      [{ round: 2 }, /round 2, expected 1/i],
      [{ commit: "2".repeat(40) }, /commit/i],
    ];
    for (const [overrides, expected] of cases) {
      const result = await runSubagentStopHook(
        dir,
        payload(dir, verdictJson(1, { commit: head, ...overrides })),
      );
      assert.equal(result.code, 0);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, expected);
      assert.notEqual((await readStateFile(dir)).reviewRound, null);
    }

    const prose = await runSubagentStopHook(dir, payload(dir, "Looks fine to me."));
    assert.equal(prose.code, 0);
    assert.equal(prose.stdout, "");
    assert.match(prose.stderr, /Invalid reviewer verdict/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);

    const malformedVerdict = await runSubagentStopHook(
      dir,
      payload(
        dir,
        JSON.stringify({ storyId: 11, round: 1, commit: head, verdict: "LGTM", findings: [] }),
      ),
    );
    assert.equal(malformedVerdict.code, 0);
    assert.equal(malformedVerdict.stdout, "");
    assert.match(malformedVerdict.stderr, /verdict/i);
  });

  it("ignores verdicts when the repository or verification evidence drifted", async () => {
    const { dir, head } = await repo();
    assert.equal((await runReviewCli(dir, "review")).code, 0);

    const verificationPath = join(dir, ".loomcode/evidence/11/verification.json");
    const originalVerification = await readFile(verificationPath, "utf8");
    await writeFile(verificationPath, "{not json");
    const corrupt = await runSubagentStopHook(dir, payload(dir, verdictJson(1, { commit: head })));
    assert.equal(corrupt.code, 0);
    assert.equal(corrupt.stdout, "");
    assert.match(corrupt.stderr, /corrupted/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);
    await writeFile(verificationPath, originalVerification);

    await writeFile(join(dir, "changed.txt"), "dirty\n");
    const dirty = await runSubagentStopHook(dir, payload(dir, verdictJson(1, { commit: head })));
    assert.equal(dirty.code, 0);
    assert.equal(dirty.stdout, "");
    assert.match(dirty.stderr, /uncommitted changes/i);
    assert.notEqual((await readStateFile(dir)).reviewRound, null);
    assert.equal((await runGit(["checkout", "--", "changed.txt"], dir)).code, 0);

    const valid = await runSubagentStopHook(dir, payload(dir, verdictJson(1, { commit: head })));
    assert.equal(valid.code, 0, valid.stderr);
    assert.equal((await readStateFile(dir)).reviewRound, null);
  });

  it("ignores a verdict when no review round is open", async () => {
    const { dir, head } = await repo();
    const result = await runSubagentStopHook(dir, payload(dir, verdictJson(1, { commit: head })));
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /no review round is open/i);
  });
});
