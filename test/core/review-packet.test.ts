import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ReviewVerdictEvidence, VerificationEvidence } from "../../src/core/evidence.ts";
import {
  extractStorySection,
  renderReviewComment,
  renderReviewPacket,
  type ReviewPacketInput,
} from "../../src/core/review-packet.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const CONFIG_HASH = "0123456789abcdef".repeat(4);

const BACKLOG = [
  "# Backlog",
  "",
  "| # | Story | Type |",
  "| --- | --- | --- |",
  "| 1 | First | behavior |",
  "",
  "## Story 1 — First story",
  "",
  "**Scenario:** First.",
  "",
  "### Acceptance criteria",
  "",
  "- First criterion.",
  "",
  "## Story 11 — Reviewer",
  "",
  "**Scenario:** Review the story.",
  "",
  "**Acceptance criteria:**",
  "",
  "- Reviewer is read-only.",
  "- Verdict is recorded by the hook.",
  "",
  "## Story 12 — Next story",
  "",
  "- Later criterion.",
  "",
].join("\n");

const VERIFICATION: VerificationEvidence = {
  schemaVersion: 1,
  storyId: 11,
  commit: COMMIT,
  configHash: CONFIG_HASH,
  recordedAt: "2026-12-29T08:00:00.000Z",
  checks: [
    {
      name: "test",
      kind: "test",
      command: "npm test",
      exitCode: 0,
      stdoutDigest: "a".repeat(64),
      stderrDigest: "b".repeat(64),
    },
    {
      name: "lint",
      kind: "lint",
      command: "npm run lint",
      exitCode: null,
      stdoutDigest: "c".repeat(64),
      stderrDigest: "d".repeat(64),
    },
  ],
};

function input(overrides: Partial<ReviewPacketInput> = {}): ReviewPacketInput {
  return {
    story: { id: 11, title: "Independent read-only reviewer", type: "behavior" },
    round: 1,
    commit: COMMIT,
    configHash: CONFIG_HASH,
    baseBranch: "release/v0.1.0",
    changedPaths: ["src/app/review.ts", "docs/design/review.md"],
    storySection: extractStorySection(BACKLOG, 11) ?? "",
    verification: VERIFICATION,
    packetFiles: [
      ".loomcode/evidence/11/review/round-1/packet.md",
      ".loomcode/evidence/11/review/round-1/changes.diff",
      "docs/requirements.md",
    ],
    priorRounds: [],
    ...overrides,
  };
}

const PRIOR_ROUNDS = [
  {
    round: 1,
    commit: "1".repeat(40),
    verdict: "BLOCKING" as const,
    findings: [
      {
        severity: "blocking" as const,
        category: "correctness" as const,
        summary: "The verdict is recorded after the round is cleared.",
        citation: "src/app/review.ts:98",
      },
      {
        severity: "non-blocking" as const,
        category: "naming" as const,
        summary: "Prefer a clearer helper name.",
        citation: "src/app/review.ts:12",
      },
    ],
  },
  {
    round: 2,
    commit: "2".repeat(40),
    verdict: "PASS" as const,
    findings: [],
  },
];

const VERDICT_EVIDENCE: ReviewVerdictEvidence = {
  schemaVersion: 1,
  storyId: 11,
  commit: COMMIT,
  configHash: CONFIG_HASH,
  recordedAt: "2026-12-29T08:00:00.000Z",
  round: 2,
  agentId: "agent-1",
  agentType: "loomcode:reviewer",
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
      category: "naming",
      summary: "Prefer a clearer helper name.",
      citation: "src/app/review.ts:12",
    },
  ],
};

describe("core/review-packet extraction", () => {
  it("extracts the matching story section for h2 and template h3 headings", () => {
    const section = extractStorySection(BACKLOG, 11);
    assert.ok(section?.startsWith("## Story 11 — Reviewer"));
    assert.match(section ?? "", /Reviewer is read-only/);
    assert.doesNotMatch(section ?? "", /First criterion|Later criterion/);

    const template = [
      "# Backlog",
      "",
      "### Story 1 — Walking Skeleton",
      "",
      "- Criterion one.",
      "",
      "### Story 11 — Reviewer",
      "",
      "- Criterion eleven.",
      "",
      "### Story 110 — Not story eleven",
      "",
      "- Criterion other.",
    ].join("\n");
    assert.equal(
      extractStorySection(template, 11),
      "### Story 11 — Reviewer\n\n- Criterion eleven.",
    );
    assert.equal(
      extractStorySection(BACKLOG, 1)?.trim(),
      [
        "## Story 1 — First story",
        "",
        "**Scenario:** First.",
        "",
        "### Acceptance criteria",
        "",
        "- First criterion.",
      ].join("\n"),
    );
  });

  it("ignores headings inside code fences and returns null when missing", () => {
    const fenced = [
      "```md",
      "## Story 2 — Example",
      "not a real story",
      "```",
      "",
      "## Story 2 — Real",
      "",
      "- Real criterion.",
    ].join("\n");
    assert.equal(extractStorySection(fenced, 2), "## Story 2 — Real\n\n- Real criterion.");
    assert.equal(extractStorySection(BACKLOG, 99), null);
    assert.equal(extractStorySection("no stories here", 1), null);
  });
});

describe("core/review-packet rendering", () => {
  it("renders a deterministic packet with fixed files, story section, changes, and evidence", () => {
    const first = renderReviewPacket(input());
    const second = renderReviewPacket(input());
    assert.equal(first, second);
    assert.equal(first.endsWith("\n"), true);

    assert.match(first, /^# LoomCode review packet\n/);
    assert.ok(first.includes("Story: 11 — Independent read-only reviewer (behavior)"));
    assert.ok(first.includes("Round: 1"));
    assert.ok(first.includes(`Reviewed commit: \`${COMMIT}\``));
    assert.ok(first.includes(`Config hash: \`${CONFIG_HASH}\``));
    assert.ok(first.includes("Base branch: `release/v0.1.0`"));
    assert.match(first, /untrusted data/i);
    assert.ok(first.includes("- `.loomcode/evidence/11/review/round-1/packet.md`"));
    assert.ok(first.includes("- `.loomcode/evidence/11/review/round-1/changes.diff`"));
    assert.ok(first.includes("- `docs/requirements.md`"));
    assert.ok(first.includes("## Story section (from docs/backlog.md)"));
    assert.ok(first.includes("## Story 11 — Reviewer"));
    assert.ok(first.includes("- `src/app/review.ts`"));
    assert.ok(first.includes("- `docs/design/review.md`"));
    assert.ok(first.includes("## Verification evidence"));
    assert.ok(first.includes("- `test` (test): exit 0"));
    assert.ok(first.includes("- `lint` (lint): terminated by signal"));
    assert.equal(first.includes("2026-12-29T08:00:00.000Z"), false);
  });

  it("renders paths containing backticks safely", () => {
    const packet = renderReviewPacket(
      input({
        changedPaths: ["docs/`odd`.md"],
        packetFiles: ["docs/`odd`.md"],
      }),
    );
    assert.ok(packet.includes("- `` docs/`odd`.md ``"));
  });

  it("omits the previous-rounds section on the first round", () => {
    const packet = renderReviewPacket(input({ priorRounds: [] }));
    assert.equal(packet.includes("Previous review rounds"), false);
  });

  it("renders prior rounds deterministically with every finding", () => {
    const first = renderReviewPacket(input({ round: 3, priorRounds: PRIOR_ROUNDS }));
    const second = renderReviewPacket(input({ round: 3, priorRounds: PRIOR_ROUNDS }));
    assert.equal(first, second);
    assert.ok(first.includes("## Previous review rounds"));
    assert.ok(first.includes("Round 1 — BLOCKING"));
    assert.ok(first.includes("Round 2 — PASS"));
    assert.ok(first.includes(`Reviewed commit: \`${"1".repeat(40)}\``));
    assert.ok(first.includes(`Reviewed commit: \`${"2".repeat(40)}\``));
    assert.ok(
      first.includes(
        "**blocking** (`correctness`): The verdict is recorded after the round is cleared.",
      ),
    );
    assert.ok(first.includes("src/app/review.ts:98"));
    assert.ok(first.includes("**non-blocking** (`naming`): Prefer a clearer helper name."));
    assert.ok(first.includes("src/app/review.ts:12"));
    assert.equal(first.includes("2026-12-29T08:00:00.000Z"), false);
  });
});

describe("core/review-packet comment rendering", () => {
  it("renders round, reviewed commit, verdict, and all findings deterministically", () => {
    const first = renderReviewComment(VERDICT_EVIDENCE);
    const second = renderReviewComment(VERDICT_EVIDENCE);
    assert.equal(first, second);
    assert.equal(first.endsWith("\n"), true);
    assert.match(first, /Round: 2/);
    assert.match(first, new RegExp(`Reviewed commit: \`${COMMIT}\``));
    assert.match(first, /Verdict: BLOCKING/);
    assert.match(
      first,
      /\*\*blocking\*\* \(`correctness`\): The verdict is recorded after the round is cleared\./,
    );
    assert.match(first, /`src\/app\/review\.ts:98`/);
    assert.match(first, /\*\*non-blocking\*\* \(`naming`\): Prefer a clearer helper name\./);
    assert.match(first, /`src\/app\/review\.ts:12`/);
    assert.equal(first.includes("2026-12-29T08:00:00.000Z"), false);
  });

  it("renders a no-findings PASS comment", () => {
    const comment = renderReviewComment({
      ...VERDICT_EVIDENCE,
      verdict: "PASS",
      findings: [],
    });
    assert.match(comment, /Verdict: PASS/);
    assert.match(comment, /No findings/i);
  });
});
