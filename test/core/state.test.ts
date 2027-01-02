import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  completedStoryIdsFromMergedPullRequests,
  createEmptyState,
  parseBacklog,
  parseState,
  selectCompletionBaseTag,
  selectNextStory,
  serializeState,
  storyIdFromTaskBranch,
  storyTaskBranchName,
  validateMergedPullRequests,
  type MergedPullRequestRecord,
} from "../../src/core/state.ts";

const TABLE_5 = `# Backlog

| # | Story | Type | Scope | Requirements |
| --- | --- | --- | --- | --- |
| 1 | Walking skeleton | behavior | core | R1.1 |
| 2 | Story lifecycle | refactor | app | R5.1 |
| 3 | Release notes \\| docs | docs | docs | R9.1 |
`;

describe("core/state parseBacklog", () => {
  it("parses the four-column template and extra columns in any order", () => {
    const four = parseBacklog(
      "| Type | # | Story |\n|:---|---:|---|\n| behavior | 1 | First |\n| docs | 2 | Second |\n",
    );
    assert.deepEqual(four, {
      ok: true,
      stories: [
        { id: 1, title: "First", type: "behavior" },
        { id: 2, title: "Second", type: "docs" },
      ],
    });
    assert.deepEqual(parseBacklog(TABLE_5), {
      ok: true,
      stories: [
        { id: 1, title: "Walking skeleton", type: "behavior" },
        { id: 2, title: "Story lifecycle", type: "refactor" },
        { id: 3, title: "Release notes | docs", type: "docs" },
      ],
    });
  });

  it("unescapes escaped backslashes without consuming the cell delimiter", () => {
    const text = "| # | Story | Type |\n| --- | --- | --- |\n| 1 | Path C:\\\\ | behavior |\n";
    assert.deepEqual(parseBacklog(text), {
      ok: true,
      stories: [{ id: 1, title: "Path C:\\", type: "behavior" }],
    });
  });

  it("handles CRLF line endings and stops at the end of the table", () => {
    const text =
      "# Backlog\r\n\r\n| # | Story | Type |\r\n| --- | --- | --- |\r\n| 1 | First | behavior |\r\n\r\nNotes after the table.\r\n";
    assert.deepEqual(parseBacklog(text), {
      ok: true,
      stories: [{ id: 1, title: "First", type: "behavior" }],
    });
  });

  it("ignores example story tables inside fenced code blocks", () => {
    const text = [
      "# Backlog",
      "",
      "```markdown",
      "| # | Story | Type |",
      "| --- | --- | --- |",
      "| 1 | Example backtick | behavior |",
      "```",
      "",
      "~~~md",
      "| # | Story | Type |",
      "| --- | --- | --- |",
      "| 1 | Example tilde | docs |",
      "~~~",
      "",
      "| # | Story | Type |",
      "| --- | --- | --- |",
      "| 1 | Real story | behavior |",
      "",
    ].join("\n");
    assert.deepEqual(parseBacklog(text), {
      ok: true,
      stories: [{ id: 1, title: "Real story", type: "behavior" }],
    });
  });

  it("fails closed on missing, duplicated, or malformed tables", () => {
    const cases: Array<[string, RegExp]> = [
      ["# Backlog\n\nNo table here.\n", /no story table/i],
      [
        "| # | Story | Type |\n| --- | --- | --- |\n| 1 | A | behavior |\n\n| # | Story | Type |\n| --- | --- | --- |\n| 2 | B | docs |\n",
        /multiple story tables.*lines 1, 5/i,
      ],
      ["| # | Story | Type |\n| 1 | A | behavior |\n", /separator row/i],
      ["| # | Story | Type |\n| --- | --- |\n| 1 | A | behavior |\n", /separator row/i],
      ["| # | Story | Type |\n| --- | --- | --- |\n| 1 | A |\n", /expected 3 columns/i],
      ["| # | Story | Type |\n| --- | --- | --- |\n| 0 | A | behavior |\n", /positive integer/i],
      ["| # | Story | Type |\n| --- | --- | --- |\n| x | A | behavior |\n", /positive integer/i],
      [
        "| # | Story | Type |\n| --- | --- | --- |\n| 1 | A | behavior |\n| 1 | B | docs |\n",
        /duplicate story ID 1/i,
      ],
      [
        "| # | Story | Type |\n| --- | --- | --- |\n| 1 |  | behavior |\n",
        /title must not be empty/i,
      ],
      ["| # | Story | Type |\n| --- | --- | --- |\n| 1 | A | feature |\n", /invalid story type/i],
      [
        "| # | Story | Type |\n| --- | --- | --- |\n| 2 | B | behavior |\n| 1 | A | docs |\n",
        /greater than the previous story ID 2/i,
      ],
      [
        "| # | Story | Type |\n| --- | --- | --- |\n| 1 | A | behavior |\n3 | B | docs |\n",
        /Line 4: malformed story table row/i,
      ],
      ["| # | Story | Type |\n| --- | --- | --- |\n", /no stories/i],
    ];
    for (const [text, expected] of cases) {
      const parsed = parseBacklog(text);
      assert.equal(parsed.ok, false, text);
      assert.match(parsed.ok ? "" : parsed.error, expected);
    }
  });
});

describe("core/state merged pull request completion", () => {
  const MERGE_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const MERGE2_SHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const MERGE3_SHA = "cccccccccccccccccccccccccccccccccccccccc";

  function record(overrides: Partial<MergedPullRequestRecord> = {}): MergedPullRequestRecord {
    return {
      number: 1,
      url: "https://github.com/acme/loomcode/pull/1",
      headRefName: "task/1-walking-skeleton",
      baseRefName: "release/v0.1.0",
      isCrossRepository: false,
      mergeCommitOid: MERGE_SHA,
      ...overrides,
    };
  }

  it("extracts story IDs from task branches only", () => {
    assert.equal(storyIdFromTaskBranch("task/1-walking-skeleton"), 1);
    assert.equal(storyIdFromTaskBranch("task/18-exact-sha-merge"), 18);
    assert.equal(storyIdFromTaskBranch("task/9007199254740991-slug"), 9007199254740991);
    assert.equal(storyIdFromTaskBranch("task/0-slug"), null);
    assert.equal(storyIdFromTaskBranch("task/01-slug"), null);
    assert.equal(storyIdFromTaskBranch("task/x-slug"), null);
    assert.equal(storyIdFromTaskBranch("task/-slug"), null);
    assert.equal(storyIdFromTaskBranch("feature/1-slug"), null);
    assert.equal(storyIdFromTaskBranch("task/9007199254740992-slug"), null);
    assert.equal(storyIdFromTaskBranch("main"), null);
  });

  it("validates merged pull request records and ignores non-task heads", () => {
    const validated = validateMergedPullRequests(
      [
        record(),
        record({
          number: 2,
          url: "https://github.com/acme/loomcode/pull/2",
          headRefName: "task/1-walking-skeleton-follow-up",
          mergeCommitOid: MERGE2_SHA,
        }),
        record({
          number: 3,
          url: "https://github.com/acme/loomcode/pull/3",
          headRefName: "docs/release-notes",
          mergeCommitOid: MERGE3_SHA,
        }),
      ],
      "release/v0.1.0",
    );
    assert.deepEqual(validated, {
      ok: true,
      candidates: [
        { storyId: 1, mergeCommitOid: MERGE_SHA },
        { storyId: 1, mergeCommitOid: MERGE2_SHA },
      ],
    });
  });

  it("fails closed on malformed, cross-repository, wrong-base, and missing merge commit records", () => {
    const cases: Array<[unknown, RegExp]> = [
      [null, /object/i],
      [record({ number: 0 }), /number/i],
      [record({ number: 1.5 }), /number/i],
      [record({ url: "" }), /url/i],
      [record({ headRefName: "" }), /head branch/i],
      [record({ baseRefName: "" }), /base branch/i],
      [record({ isCrossRepository: true }), /cross-repository/i],
      [record({ isCrossRepository: "false" as unknown as boolean }), /cross-repository/i],
      [record({ baseRefName: "main" }), /base branch.*main.*release\/v0\.1\.0/i],
      [record({ mergeCommitOid: null }), /merge commit/i],
      [record({ mergeCommitOid: "abc" }), /merge commit/i],
      [record({ mergeCommitOid: MERGE_SHA.toUpperCase() }), /merge commit/i],
      [
        record({
          number: 1,
          headRefName: "not-a-task-branch",
          isCrossRepository: true,
        }),
        /cross-repository/i,
      ],
    ];
    for (const [input, expected] of cases) {
      const validated = validateMergedPullRequests(
        [input as MergedPullRequestRecord],
        "release/v0.1.0",
      );
      assert.equal(validated.ok, false, String(expected));
      assert.match(validated.ok ? "" : validated.error, expected);
    }
  });

  it("deduplicates and sorts completed story IDs from eligible merge commits", () => {
    const candidates = [
      { storyId: 5, mergeCommitOid: MERGE_SHA },
      { storyId: 2, mergeCommitOid: MERGE2_SHA },
      { storyId: 5, mergeCommitOid: MERGE3_SHA },
      { storyId: 3, mergeCommitOid: MERGE_SHA },
    ];
    assert.deepEqual(
      completedStoryIdsFromMergedPullRequests(candidates, [MERGE_SHA, MERGE2_SHA]),
      [2, 3, 5],
    );
    assert.deepEqual(completedStoryIdsFromMergedPullRequests(candidates, []), []);
    assert.deepEqual(completedStoryIdsFromMergedPullRequests([], [MERGE_SHA]), []);
  });

  it("selects the completion base tag fail-closed", () => {
    assert.deepEqual(selectCompletionBaseTag([], []), { ok: true, baseTag: null });
    assert.deepEqual(selectCompletionBaseTag(["other"], ["other"]), {
      ok: true,
      baseTag: null,
    });
    assert.deepEqual(selectCompletionBaseTag(["v0.1.0", "v0.2.0", "other"], ["v0.1.0", "v0.2.0"]), {
      ok: true,
      baseTag: "v0.2.0",
    });
    assert.deepEqual(selectCompletionBaseTag(["v0.2.0", "v0.1.0"], ["v0.1.0"]), {
      ok: true,
      baseTag: "v0.1.0",
    });
    const unreachable = selectCompletionBaseTag(["v0.1.0", "v0.2.0"], []);
    assert.equal(unreachable.ok, false);
    assert.match(unreachable.ok ? "" : unreachable.error, /none is reachable/i);
    const onlyNonVersion = selectCompletionBaseTag(["v0.1.0"], ["other"]);
    assert.equal(onlyNonVersion.ok, false);
  });

  it("selects the next incomplete story in backlog order", () => {
    const stories = [
      { id: 1, title: "One", type: "behavior" as const },
      { id: 2, title: "Two", type: "refactor" as const },
      { id: 3, title: "Three", type: "docs" as const },
    ];
    assert.deepEqual(selectNextStory(stories, [2]), stories[0]);
    assert.deepEqual(selectNextStory(stories, [1]), stories[1]);
    assert.equal(selectNextStory(stories, [1, 2, 3]), null);
    assert.equal(selectNextStory(stories, [1, 2, 3, 99]), null);
  });

  it("builds task branch slugs", () => {
    assert.equal(
      storyTaskBranchName({ id: 5, title: "Story: TDD Loop & Design!", type: "behavior" }),
      "task/5-story-tdd-loop-design",
    );
    assert.equal(
      storyTaskBranchName({ id: 2, title: "Crème brûlée — naïve café", type: "docs" }),
      "task/2-creme-brulee-naive-cafe",
    );
    assert.equal(storyTaskBranchName({ id: 7, title: "!!!", type: "docs" }), "task/7-story");
    const long = storyTaskBranchName({
      id: 8,
      title: "a".repeat(80),
      type: "refactor",
    });
    assert.equal(long, `task/8-${"a".repeat(60)}`);
  });
});

describe("core/state state schema", () => {
  it("serializes and parses the canonical empty and active states", () => {
    const empty = createEmptyState();
    assert.equal(
      serializeState(empty),
      '{\n  "schemaVersion": 1,\n  "releaseBranch": null,\n  "activeStory": null,\n  "releaseRun": null,\n  "reviewRound": null\n}\n',
    );
    assert.deepEqual(parseState(serializeState(empty)), { ok: true, state: empty });

    const active = {
      schemaVersion: 1 as const,
      releaseBranch: "release/v0.1.0",
      activeStory: {
        id: 5,
        title: "Story lifecycle",
        type: "refactor" as const,
        branch: "task/5-story-lifecycle",
      },
      releaseRun: { status: "completed" as const },
      reviewRound: {
        storyId: 5,
        round: 1,
        commit: "1".repeat(40),
        configHash: "a".repeat(64),
        packetFiles: [".loomcode/evidence/5/review/round-1/packet.md"],
        openedAt: "2026-12-29T08:00:00.000Z",
      },
    };
    const serialized = serializeState(active);
    assert.match(serialized, /"releaseBranch": "release\/v0\.1\.0"/);
    assert.match(serialized, /"reviewRound": \{\n {4}"storyId": 5/);
    assert.ok(serialized.endsWith("\n"));
    assert.deepEqual(parseState(serialized), { ok: true, state: active });
  });

  it("accepts legacy state without reviewRound and rejects invalid review rounds", () => {
    const base = {
      schemaVersion: 1,
      releaseBranch: null,
      activeStory: null,
      releaseRun: null,
    };
    const legacy = parseState(JSON.stringify(base));
    assert.deepEqual(legacy, {
      ok: true,
      state: { ...base, reviewRound: null },
    });

    const activeStory = {
      id: 5,
      title: "Story lifecycle",
      type: "refactor",
      branch: "task/5-story-lifecycle",
    };
    const validRound = {
      storyId: 5,
      round: 1,
      commit: "1".repeat(40),
      configHash: "a".repeat(64),
      packetFiles: ["packet.md"],
      openedAt: "2026-12-29T08:00:00.000Z",
    };
    const cases: Array<[unknown, RegExp]> = [
      [{ ...base, reviewRound: "round" }, /reviewRound must be null or an object/i],
      [{ ...base, reviewRound: { ...validRound } }, /reviewRound requires an active story/i],
      [
        { ...base, activeStory, reviewRound: { ...validRound, storyId: 6 } },
        /reviewRound\.storyId must match activeStory\.id/i,
      ],
      [
        { ...base, activeStory, reviewRound: { ...validRound, extra: true } },
        /reviewRound has unknown field/i,
      ],
      [
        { ...base, activeStory, reviewRound: { ...validRound, round: 0 } },
        /reviewRound\.round must be a positive integer/i,
      ],
      [
        { ...base, activeStory, reviewRound: { ...validRound, commit: "abc" } },
        /reviewRound\.commit must be a lowercase 40-character commit SHA/i,
      ],
      [
        { ...base, activeStory, reviewRound: { ...validRound, configHash: "abc" } },
        /reviewRound\.configHash must be a lowercase SHA-256 hash/i,
      ],
      [
        { ...base, activeStory, reviewRound: { ...validRound, packetFiles: [] } },
        /reviewRound\.packetFiles must be a non-empty array/i,
      ],
      [
        {
          ...base,
          activeStory,
          reviewRound: { ...validRound, packetFiles: ["packet.md", "packet.md"] },
        },
        /duplicate packet file/i,
      ],
      [
        { ...base, activeStory, reviewRound: { ...validRound, packetFiles: [""] } },
        /packetFiles\[0\] must be a non-empty string/i,
      ],
      [
        { ...base, activeStory, reviewRound: { ...validRound, openedAt: "now" } },
        /reviewRound\.openedAt must be an ISO-8601 UTC timestamp/i,
      ],
    ];
    for (const [value, expected] of cases) {
      const parsed = parseState(JSON.stringify(value));
      assert.equal(parsed.ok, false, JSON.stringify(value));
      assert.match(parsed.ok ? "" : parsed.error, expected);
    }
  });

  it("fails closed on invalid state documents", () => {
    const base = {
      schemaVersion: 1,
      releaseBranch: null,
      activeStory: null,
      releaseRun: null,
    };
    const cases: Array<[unknown, RegExp]> = [
      ["{", /invalid JSON/i],
      [[], /must be a JSON object/i],
      [{ ...base, extra: true }, /unknown field.*extra/i],
      [{ schemaVersion: 1, releaseBranch: null, activeStory: null }, /missing field.*releaseRun/i],
      [{ ...base, schemaVersion: 2 }, /schemaVersion must be 1/i],
      [{ ...base, releaseBranch: "main" }, /releaseBranch must be null/i],
      [{ ...base, activeStory: [] }, /activeStory must be null or an object/i],
      [
        { ...base, activeStory: { id: 0, title: "x", type: "docs", branch: "task/1-x" } },
        /activeStory\.id must be a positive integer/i,
      ],
      [
        {
          ...base,
          activeStory: { id: 1, title: " ", type: "docs", branch: "task/1-x" },
        },
        /activeStory\.title/i,
      ],
      [
        {
          ...base,
          activeStory: { id: 1, title: "x", type: "feature", branch: "task/1-x" },
        },
        /activeStory\.type/i,
      ],
      [
        {
          ...base,
          activeStory: { id: 1, title: "x", type: "docs", branch: "feature/x" },
        },
        /activeStory\.branch must match/i,
      ],
      [
        {
          ...base,
          activeStory: { id: 1, title: "x", type: "docs", branch: "task/2-x" },
        },
        /story ID must match/i,
      ],
      [
        {
          ...base,
          activeStory: {
            id: 1,
            title: "x",
            type: "docs",
            branch: "task/1-x",
            extra: true,
          },
        },
        /activeStory has unknown field/i,
      ],
      [{ ...base, releaseRun: { status: "pending" } }, /releaseRun\.status/i],
      [{ ...base, releaseRun: { status: "completed", extra: 1 } }, /releaseRun has unknown field/i],
    ];
    for (const [value, expected] of cases) {
      const parsed = parseState(typeof value === "string" ? value : JSON.stringify(value));
      assert.equal(parsed.ok, false, JSON.stringify(value));
      assert.match(parsed.ok ? "" : parsed.error, expected);
    }
  });
});
