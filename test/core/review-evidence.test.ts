import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BLOCKING_CATEGORIES,
  NON_BLOCKING_CATEGORIES,
  REVIEWER_AGENT_TYPE,
  parseReviewVerdictEvidence,
  parseReviewerVerdict,
  serializeReviewVerdictEvidence,
  validateReviewVerdictEvidence,
  validateReviewerVerdictBinding,
  type ReviewFinding,
  type ReviewerVerdict,
  type ReviewVerdictEvidence,
} from "../../src/core/evidence.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const CONFIG_HASH = "0123456789abcdef".repeat(4);
const OTHER_HASH = "fedcba9876543210".repeat(4);
const RECORDED_AT = "2026-12-29T08:00:00.000Z";

const PASS_VERDICT: ReviewerVerdict = {
  storyId: 11,
  round: 1,
  commit: COMMIT,
  verdict: "PASS",
  findings: [
    {
      severity: "non-blocking",
      category: "naming",
      summary: "Consider a clearer helper name.",
      citation: "src/app/review.ts:12",
    },
  ],
};

const BLOCKING_VERDICT: ReviewerVerdict = {
  storyId: 11,
  round: 2,
  commit: COMMIT,
  verdict: "BLOCKING",
  findings: [
    {
      severity: "blocking",
      category: "correctness",
      summary: "The verdict is recorded after the round is cleared.",
      citation: "src/app/review.ts:98",
    },
    {
      severity: "non-blocking",
      category: "style",
      summary: "Prefer early returns.",
      citation: "src/app/review.ts:40",
    },
  ],
};

function verdictJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...PASS_VERDICT, ...overrides });
}

function parseMutation(
  mutate: (raw: Record<string, unknown>) => void,
): ReturnType<typeof parseReviewerVerdict> {
  const raw = JSON.parse(verdictJson()) as Record<string, unknown>;
  mutate(raw);
  return parseReviewerVerdict(JSON.stringify(raw));
}

function rawFinding(raw: Record<string, unknown>, index: number): Record<string, unknown> {
  return (raw.findings as Record<string, unknown>[])[index] as Record<string, unknown>;
}

function evidence(overrides: Partial<ReviewVerdictEvidence> = {}): ReviewVerdictEvidence {
  return {
    schemaVersion: 1,
    storyId: 11,
    commit: COMMIT,
    configHash: CONFIG_HASH,
    recordedAt: RECORDED_AT,
    round: 2,
    agentId: "agent-123",
    agentType: REVIEWER_AGENT_TYPE,
    verdict: BLOCKING_VERDICT.verdict,
    findings: BLOCKING_VERDICT.findings,
    ...overrides,
  };
}

describe("core/evidence reviewer output", () => {
  it("parses bare and single-fenced JSON verdicts with blocking and non-blocking findings", () => {
    const bare = parseReviewerVerdict(verdictJson());
    assert.equal(bare.ok, true);
    assert.deepEqual(bare.ok ? bare.verdict : null, PASS_VERDICT);

    const blocking = parseReviewerVerdict(JSON.stringify(BLOCKING_VERDICT));
    assert.equal(blocking.ok, true);
    assert.deepEqual(blocking.ok ? blocking.verdict : null, BLOCKING_VERDICT);

    for (const text of [
      `\`\`\`json\n${verdictJson()}\n\`\`\``,
      `  \`\`\`\n${verdictJson()}\n\`\`\`\n`,
      `\`\`\`json\r\n${verdictJson()}\r\n\`\`\``,
    ]) {
      const parsed = parseReviewerVerdict(text);
      assert.equal(parsed.ok, true, text);
      assert.deepEqual(parsed.ok ? parsed.verdict : null, PASS_VERDICT);
    }
  });

  it("rejects prose around the verdict and malformed fences", () => {
    for (const text of [
      "",
      "not json",
      `Here is the verdict: ${verdictJson()}`,
      `${verdictJson()} thanks`,
      `\`\`\`text\n${verdictJson()}\n\`\`\``,
      `\`\`\`json\n${verdictJson()}`,
      `\`\`\`json\n${verdictJson()}\n\`\`\`\n\`\`\`json\n${verdictJson()}\n\`\`\``,
    ]) {
      assert.equal(parseReviewerVerdict(text).ok, false, text);
    }
  });

  it("rejects malformed verdict envelopes and fields", () => {
    const cases: Array<
      [ReturnType<typeof parseMutation> | ReturnType<typeof parseReviewerVerdict>, RegExp]
    > = [
      [parseReviewerVerdict("[]"), /must be a JSON object/i],
      [parseReviewerVerdict("{"), /Invalid JSON/i],
      [parseMutation((raw) => delete raw.verdict), /missing field.*verdict/i],
      [
        parseMutation((raw) => {
          raw.extra = 1;
        }),
        /unknown field.*extra/i,
      ],
      [
        parseMutation((raw) => {
          raw.storyId = 0;
        }),
        /storyId must be a positive integer/i,
      ],
      [
        parseMutation((raw) => {
          raw.round = 1.5;
        }),
        /round must be a positive integer/i,
      ],
      [
        parseMutation((raw) => {
          raw.commit = "ABC";
        }),
        /commit must be a lowercase 40-character/i,
      ],
      [
        parseMutation((raw) => {
          raw.verdict = "OK";
        }),
        /verdict must be PASS or BLOCKING/i,
      ],
      [
        parseMutation((raw) => {
          raw.findings = {};
        }),
        /findings must be an array/i,
      ],
      [
        parseMutation((raw) => {
          raw.findings = [null];
        }),
        /findings\[0\] must be an object/i,
      ],
      [
        parseMutation((raw) => {
          rawFinding(raw, 0).extra = true;
        }),
        /findings\[0\] has unknown field/i,
      ],
      [
        parseMutation((raw) => delete rawFinding(raw, 0).citation),
        /findings\[0\] is missing field.*citation/i,
      ],
      [
        parseMutation((raw) => {
          rawFinding(raw, 0).severity = "major";
        }),
        /findings\[0\] severity must be blocking or non-blocking/i,
      ],
      [
        parseMutation((raw) => {
          rawFinding(raw, 0).summary = " ";
        }),
        /findings\[0\] summary must be a non-empty string/i,
      ],
      [
        parseMutation((raw) => {
          rawFinding(raw, 0).citation = "a\nb";
        }),
        /findings\[0\] citation must not contain control characters/i,
      ],
      [
        parseMutation((raw) => {
          rawFinding(raw, 0).category = "not-a-category";
        }),
        /findings\[0\] category/i,
      ],
      [
        parseMutation((raw) => {
          raw.verdict = "BLOCKING";
          rawFinding(raw, 0).severity = "blocking";
          rawFinding(raw, 0).category = "style";
        }),
        /blocking finding must use a blocking category/i,
      ],
      [
        parseMutation((raw) => {
          raw.findings = [
            {
              severity: "non-blocking",
              category: "security",
              summary: "x",
              citation: "y",
            },
          ];
        }),
        /non-blocking finding must use a non-blocking category/i,
      ],
      [
        parseMutation((raw) => {
          raw.verdict = "BLOCKING";
          raw.findings = [];
        }),
        /BLOCKING verdict requires at least one blocking finding/i,
      ],
      [
        parseMutation((raw) => {
          raw.verdict = "PASS";
          raw.findings = [
            {
              severity: "blocking",
              category: "security",
              summary: "Secret committed",
              citation: "secrets.txt:1",
            },
          ];
        }),
        /PASS verdict requires zero blocking findings/i,
      ],
    ];
    for (const [parsed, expected] of cases) {
      assert.equal(parsed.ok, false, String(expected));
      assert.match(parsed.ok ? "" : parsed.error, expected);
    }
  });

  it("accepts every declared category with the matching severity", () => {
    for (const category of BLOCKING_CATEGORIES) {
      const parsed = parseReviewerVerdict(
        JSON.stringify({
          storyId: 11,
          round: 1,
          commit: COMMIT,
          verdict: "BLOCKING",
          findings: [{ severity: "blocking", category, summary: "s", citation: "c" }],
        }),
      );
      assert.equal(parsed.ok, true, category);
    }
    for (const category of NON_BLOCKING_CATEGORIES) {
      const parsed = parseReviewerVerdict(
        JSON.stringify({
          storyId: 11,
          round: 1,
          commit: COMMIT,
          verdict: "PASS",
          findings: [{ severity: "non-blocking", category, summary: "s", citation: "c" }],
        }),
      );
      assert.equal(parsed.ok, true, category);
    }
  });

  it("validates story, round, and commit binding", () => {
    assert.deepEqual(
      validateReviewerVerdictBinding(PASS_VERDICT, { storyId: 11, round: 1, commit: COMMIT }),
      { ok: true },
    );
    const story = validateReviewerVerdictBinding(PASS_VERDICT, {
      storyId: 12,
      round: 1,
      commit: COMMIT,
    });
    assert.equal(story.ok, false);
    assert.equal(story.ok ? "" : story.reason, "story-mismatch");
    assert.match(story.ok ? "" : story.message, /story 11, expected 12/i);

    const round = validateReviewerVerdictBinding(PASS_VERDICT, {
      storyId: 11,
      round: 2,
      commit: COMMIT,
    });
    assert.equal(round.ok, false);
    assert.equal(round.ok ? "" : round.reason, "round-mismatch");
    assert.match(round.ok ? "" : round.message, /round 1, expected 2/i);

    const commit = validateReviewerVerdictBinding(PASS_VERDICT, {
      storyId: 11,
      round: 1,
      commit: OTHER_COMMIT,
    });
    assert.equal(commit.ok, false);
    assert.equal(commit.ok ? "" : commit.reason, "commit-mismatch");
    assert.match(commit.ok ? "" : commit.message, /commit/i);
  });
});

describe("core/evidence review verdict records", () => {
  it("serializes canonically and parses round-trips", () => {
    const serialized = serializeReviewVerdictEvidence(evidence());
    assert.equal(
      serialized,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          storyId: 11,
          commit: COMMIT,
          configHash: CONFIG_HASH,
          recordedAt: RECORDED_AT,
          round: 2,
          agentId: "agent-123",
          agentType: REVIEWER_AGENT_TYPE,
          verdict: "BLOCKING",
          findings: BLOCKING_VERDICT.findings,
        },
        null,
        2,
      )}\n`,
    );
    assert.deepEqual(parseReviewVerdictEvidence(serialized), {
      ok: true,
      evidence: evidence(),
    });

    const pass = evidence({ verdict: "PASS", findings: PASS_VERDICT.findings });
    assert.deepEqual(parseReviewVerdictEvidence(serializeReviewVerdictEvidence(pass)), {
      ok: true,
      evidence: pass,
    });
  });

  it("rejects malformed or inconsistent review verdict records", () => {
    const rawBase = JSON.parse(serializeReviewVerdictEvidence(evidence())) as Record<
      string,
      unknown
    >;
    const mutate = (change: (raw: Record<string, unknown>) => void) => {
      const raw = JSON.parse(JSON.stringify(rawBase)) as Record<string, unknown>;
      change(raw);
      return parseReviewVerdictEvidence(JSON.stringify(raw));
    };
    const cases: Array<[ReturnType<typeof mutate>, RegExp]> = [
      [
        mutate((raw) => {
          raw.schemaVersion = 2;
        }),
        /schemaVersion must be 1/i,
      ],
      [mutate((raw) => delete raw.round), /missing field.*round/i],
      [
        mutate((raw) => {
          raw.round = 0;
        }),
        /round must be a positive integer/i,
      ],
      [
        mutate((raw) => {
          raw.agentId = " ";
        }),
        /agentId must be a non-empty string/i,
      ],
      [
        mutate((raw) => {
          raw.agentId = "a\u0000b";
        }),
        /agentId must not contain control/i,
      ],
      [
        mutate((raw) => {
          raw.agentType = "other";
        }),
        /agentType must be loomcode:reviewer/i,
      ],
      [
        mutate((raw) => {
          raw.verdict = "MAYBE";
        }),
        /verdict must be PASS or BLOCKING/i,
      ],
      [
        mutate((raw) => {
          raw.findings = "none";
        }),
        /findings must be an array/i,
      ],
      [
        mutate((raw) => {
          raw.findings = [];
        }),
        /BLOCKING verdict requires/i,
      ],
      [
        mutate((raw) => {
          raw.verdict = "PASS";
          raw.findings = [
            {
              severity: "blocking",
              category: "security",
              summary: "x",
              citation: "y",
            },
          ];
        }),
        /PASS verdict requires zero blocking findings/i,
      ],
      [
        mutate((raw) => {
          raw.findings = [
            {
              severity: "non-blocking",
              category: "security",
              summary: "x",
              citation: "y",
            },
          ];
        }),
        /non-blocking finding must use a non-blocking category/i,
      ],
    ];
    for (const [parsed, expected] of cases) {
      assert.equal(parsed.ok, false, String(expected));
      assert.match(parsed.ok ? "" : parsed.error, expected);
    }
    assert.equal(parseReviewVerdictEvidence("{").ok, false);
  });

  it("validates evidence against story, commit, and config hash", () => {
    assert.deepEqual(
      validateReviewVerdictEvidence(evidence(), {
        storyId: 11,
        commit: COMMIT,
        configHash: CONFIG_HASH,
      }),
      { ok: true },
    );
    const story = validateReviewVerdictEvidence(evidence(), {
      storyId: 12,
      commit: COMMIT,
      configHash: CONFIG_HASH,
    });
    assert.equal(story.ok, false);
    assert.equal(story.ok ? "" : story.reason, "story-mismatch");
    const commit = validateReviewVerdictEvidence(evidence(), {
      storyId: 11,
      commit: OTHER_COMMIT,
      configHash: CONFIG_HASH,
    });
    assert.equal(commit.ok, false);
    assert.equal(commit.ok ? "" : commit.reason, "commit-mismatch");
    assert.match(commit.ok ? "" : commit.message, /bound to commit/i);
    const config = validateReviewVerdictEvidence(evidence(), {
      storyId: 11,
      commit: COMMIT,
      configHash: OTHER_HASH,
    });
    assert.equal(config.ok, false);
    assert.equal(config.ok ? "" : config.reason, "config-mismatch");
    assert.match(config.ok ? "" : config.message, /config hash/i);
  });

  it("stores findings with the declared severity and category types", () => {
    const finding: ReviewFinding = BLOCKING_VERDICT.findings[0] as ReviewFinding;
    assert.equal(finding.severity, "blocking");
  });
});
