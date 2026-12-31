import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { VerificationEvidence } from "../../src/core/evidence.ts";
import { renderStoryPullRequestBody, validatePrNotes } from "../../src/core/pr-body.ts";

const NOTES = [
  "## Implementation notes",
  "",
  "Adds idempotent story PR handling.",
  "",
  "## Acceptance criteria mapping",
  "",
  "- AC1: covered by test/core/pr-body.test.ts",
].join("\n");

const EVIDENCE: VerificationEvidence = {
  schemaVersion: 1,
  storyId: 9,
  commit: "1".repeat(40),
  configHash: "a".repeat(64),
  recordedAt: "2026-12-29T08:00:00.000Z",
  checks: [
    {
      name: "test",
      kind: "test",
      command: "npm test",
      exitCode: 0,
      stdoutDigest: "b".repeat(64),
      stderrDigest: "c".repeat(64),
    },
    {
      name: "lint",
      kind: "lint",
      command: "npm run lint",
      exitCode: null,
      stdoutDigest: "d".repeat(64),
      stderrDigest: "e".repeat(64),
    },
  ],
};

describe("core/pr-body", () => {
  it("accepts notes with both required sections and normalizes line endings", () => {
    const validated = validatePrNotes(NOTES);
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.notes, NOTES);
    }

    const crlf = validatePrNotes(`${NOTES.replaceAll("\n", "\r\n")}\r\n\r\n`);
    assert.equal(crlf.ok, true);
    if (crlf.ok) {
      assert.equal(crlf.notes, NOTES);
    }

    const withSubsection = validatePrNotes(
      [
        "## Implementation notes",
        "",
        "Summary.",
        "",
        "### Details",
        "",
        "More detail.",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
    );
    assert.equal(withSubsection.ok, true);

    const indentedFences = validatePrNotes(
      [
        "## Implementation notes",
        "",
        "Adds a PR body renderer.",
        "```markdown",
        "## Not a section",
        "```",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
    );
    assert.equal(indentedFences.ok, true);
  });

  it("rejects notes missing a required section or with empty sections", () => {
    const cases: Array<[string, string, RegExp]> = [
      [
        "missing implementation notes",
        NOTES.replace("## Implementation notes", "## Notes"),
        /Implementation notes/,
      ],
      [
        "missing acceptance criteria mapping",
        NOTES.replace("## Acceptance criteria mapping", "## Mapping"),
        /Acceptance criteria mapping/,
      ],
      [
        "only a level-3 implementation heading",
        NOTES.replace("## Implementation notes", "### Implementation notes"),
        /Implementation notes/,
      ],
      [
        "empty implementation notes",
        "## Implementation notes\n\n## Acceptance criteria mapping\n\n- AC1: done\n",
        /Implementation notes.*empty/i,
      ],
      [
        "empty acceptance criteria mapping",
        "## Implementation notes\n\n- note\n\n## Acceptance criteria mapping\n",
        /Acceptance criteria mapping.*empty/i,
      ],
      [
        "reserved verification evidence section",
        `${NOTES}\n\n## Verification evidence\n\n- Commit: fake\n`,
        /Verification evidence/,
      ],
    ];
    for (const [label, notes, pattern] of cases) {
      const result = validatePrNotes(notes);
      assert.equal(result.ok, false, `${label} should be rejected`);
      if (!result.ok) {
        assert.match(result.error, pattern, `${label}: ${result.error}`);
      }
    }
  });

  it("renders a deterministic PR body with notes and the evidence summary", () => {
    const body = renderStoryPullRequestBody({ notes: NOTES, evidence: EVIDENCE });
    const expected = [
      NOTES,
      "",
      "## Verification evidence",
      "",
      `- Commit: \`${EVIDENCE.commit}\``,
      `- Config hash: \`${EVIDENCE.configHash}\``,
      "- Checks:",
      "  - test (test): exit 0",
      "  - lint (lint): terminated by signal",
      "",
    ].join("\n");
    assert.equal(body, expected);
    assert.equal(renderStoryPullRequestBody({ notes: NOTES, evidence: EVIDENCE }), body);
    assert.equal(renderStoryPullRequestBody({ notes: `${NOTES}\r\n`, evidence: EVIDENCE }), body);
    assert.equal(body.includes(EVIDENCE.recordedAt), false);
    assert.equal(body.includes("b".repeat(64)), false);
    assert.equal(body.includes("npm test"), false);
    assert.equal(body.includes("npm run lint"), false);
  });

  it("rejects invalid notes when rendering a PR body", () => {
    assert.throws(
      () =>
        renderStoryPullRequestBody({
          notes: "## Implementation notes\n\nonly notes\n",
          evidence: EVIDENCE,
        }),
      /Acceptance criteria mapping/,
    );
  });
});
