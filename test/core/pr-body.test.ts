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

function notesWith(implementation: string, acceptance = "- AC1: done"): string {
  return `## Implementation notes\n\n${implementation}\n\n## Acceptance criteria mapping\n\n${acceptance}`;
}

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

    const reversed = validatePrNotes(
      [
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
        "",
        "## Implementation notes",
        "",
        "Summary.",
      ].join("\n"),
    );
    assert.equal(reversed.ok, true);
  });

  it("accepts a leading UTF-8 BOM on the first required heading", () => {
    const withBom = validatePrNotes(`\ufeff${NOTES}`);
    assert.equal(withBom.ok, true);
    if (withBom.ok) {
      assert.equal(withBom.notes, NOTES);
    }

    const afterBlank = validatePrNotes(`\n\n\ufeff\ufeff${NOTES}`);
    assert.equal(afterBlank.ok, true);
    if (afterBlank.ok) {
      assert.equal(afterBlank.notes, NOTES);
    }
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
        "duplicate implementation notes",
        `${NOTES}\n\n## Implementation notes\n\nagain`,
        /only one.*Implementation notes/i,
      ],
      [
        "duplicate acceptance criteria mapping",
        `${NOTES}\n\n## Acceptance criteria mapping\n\n- AC2`,
        /only one.*Acceptance criteria mapping/i,
      ],
      [
        "content before the first section",
        "preamble\n\n## Implementation notes\n\n- note\n\n## Acceptance criteria mapping\n\n- AC1",
        /must start with/i,
      ],
      [
        "fence before the first section",
        "```\ncode\n```\n\n## Implementation notes\n\n- note\n\n## Acceptance criteria mapping\n\n- AC1",
        /must start with/i,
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

  it("rejects unclosed or malformed fenced code blocks", () => {
    const unclosed = validatePrNotes(notesWith("```ts\nconst value = 1;"));
    assert.equal(unclosed.ok, false);
    if (!unclosed.ok) {
      assert.match(unclosed.error, /unclosed fenced/i);
    }

    const invalidInfo = validatePrNotes(notesWith("```bad info\ncode\n```"));
    assert.equal(invalidInfo.ok, false);
    if (!invalidInfo.ok) {
      assert.match(invalidInfo.error, /invalid fenced/i);
    }

    const backtickInfo = validatePrNotes(notesWith("```js`x\ncode\n```"));
    assert.equal(backtickInfo.ok, false);
    if (!backtickInfo.ok) {
      assert.match(backtickInfo.error, /invalid fenced/i);
    }
  });

  it("renders a deterministic PR body with notes and the evidence summary", () => {
    const body = renderStoryPullRequestBody({ notes: NOTES, evidence: EVIDENCE });
    const expected = [
      NOTES.replace("- AC1:", "- \u200bAC1:"),
      "",
      "## Verification evidence",
      "",
      `- Commit: \`${EVIDENCE.commit}\``,
      `- Config hash: \`${EVIDENCE.configHash}\``,
      "- Checks:",
      "  - \u200btest (test): exit 0",
      "  - \u200blint (lint): terminated by signal",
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

  it("renders required sections in canonical order and rejects invalid notes when rendering", () => {
    const reversed = [
      "## Acceptance criteria mapping",
      "",
      "- AC1: done",
      "",
      "## Implementation notes",
      "",
      "Summary.",
    ].join("\n");
    const body = renderStoryPullRequestBody({ notes: reversed, evidence: EVIDENCE });
    assert.ok(
      body.startsWith(
        "## Implementation notes\n\nSummary.\n\n## Acceptance criteria mapping\n\n- \u200bAC1: done\n",
      ),
    );

    assert.throws(
      () =>
        renderStoryPullRequestBody({
          notes: "## Implementation notes\n\nonly notes\n",
          evidence: EVIDENCE,
        }),
      /Acceptance criteria mapping/,
    );
  });

  it("escapes Markdown and HTML constructs in notes so they render as plain text", () => {
    const cases: Array<[string, string, string]> = [
      ["heading", "## Verification evidence", "\\#\\# Verification evidence"],
      [
        "formatted heading",
        "## **Verification evidence**",
        "\\#\\# \\*\\*Verification evidence\\*\\*",
      ],
      [
        "linked heading",
        "## [Verification evidence](foo<bar)",
        "\\#\\# \\[Verification evidence\\](foo\\<bar)",
      ],
      [
        "image heading",
        "## ![Verification evidence](foo<bar)",
        "\\#\\# \\!\\[Verification evidence\\](foo\\<bar)",
      ],
      [
        "raw HTML",
        'text <h2 title="a<b">Verification evidence',
        'text \\<h2 title="a\\<b"\\>Verification evidence',
      ],
      [
        "HTML comment",
        "<!-- ## Verification evidence -->",
        "\\<\\!-- \\#\\# Verification evidence --\\>",
      ],
      ["footnote", "[^1]: ## Verification evidence", "\\[^1\\]: \\#\\# Verification evidence"],
      ["entity", "## Verification&nbsp;evidence", "\\#\\# Verification\\&nbsp;evidence"],
      ["setext underline", "Verification evidence\n---", "Verification evidence\n\\---"],
      ["ordered start", "1.foo is not a list", "1\\.foo is not a list"],
      ["plus start", "+not a list", "\\+not a list"],
      ["equals start", "=not setext", "\\=not setext"],
      ["dash start", "-not a list", "\\-not a list"],
      ["blockquote marker", "> ## Verification evidence", "\\> \\#\\# Verification evidence"],
    ];
    for (const [label, content, expected] of cases) {
      const body = renderStoryPullRequestBody({
        notes: notesWith(content),
        evidence: EVIDENCE,
      });
      const expectedBody = [
        "## Implementation notes",
        "",
        expected,
        "",
        "## Acceptance criteria mapping",
        "",
        "- \u200bAC1: done",
        "",
        "## Verification evidence",
        "",
        `- Commit: \`${EVIDENCE.commit}\``,
        `- Config hash: \`${EVIDENCE.configHash}\``,
        "- Checks:",
        "  - \u200btest (test): exit 0",
        "  - \u200blint (lint): terminated by signal",
        "",
      ].join("\n");
      assert.equal(body, expectedBody, label);
    }
  });

  it("neutralizes multi-line HTML, attribute backticks, and deep nesting without rendering headings", () => {
    const payloads = [
      'text <h2\nclass="x">Verification evidence',
      "text <h2\n/>Verification evidence",
      'text <h2 title="a`b">c`Verification evidence',
      "## [Verification evidence](foo<bar)",
      "## Verification evidence",
      "Verification evidence\n---",
      "## Verif\u00adication evidence",
      "## Verification\u2800evidence",
      "## Verification&#32;evidence",
      `## ${"[".repeat(10000)}x${"]".repeat(10000)}`,
    ];
    for (const payload of payloads) {
      const result = validatePrNotes(notesWith(payload));
      assert.equal(result.ok, true, JSON.stringify(payload.slice(0, 80)));
      const body = renderStoryPullRequestBody({ notes: notesWith(payload), evidence: EVIDENCE });
      const generatedHeadings = body
        .split("\n")
        .filter((line) => line === "## Verification evidence").length;
      assert.equal(generatedHeadings, 1, JSON.stringify(payload.slice(0, 80)));
      assert.equal(/(^|[^\\])<h2/m.test(body), false, JSON.stringify(payload.slice(0, 80)));
      assert.equal(body.includes("<!--"), false, JSON.stringify(payload.slice(0, 80)));
    }
  });

  it("renders lists, paragraphs, inline code spans, and fenced code blocks safely", () => {
    const notes = notesWith(
      [
        "First paragraph line",
        "second paragraph line.",
        "",
        "- bullet with `inline code`",
        "- - nested-like text",
        "- <h2>Verification evidence</h2>",
        "",
        "1. ordered item",
        "2) second ordered item",
        "",
        "```ts",
        'const fence = "```";',
        "## Verification evidence",
        "</h2>",
        "```",
      ].join("\n"),
      ["- AC1: `Promise<string>`", "", "~~~markdown", "## Not a section", "~~~"].join("\n"),
    );
    const body = renderStoryPullRequestBody({ notes, evidence: EVIDENCE });
    const implementation = [
      "First paragraph line",
      "second paragraph line.",
      "",
      "- \u200bbullet with `inline code`",
      "- \u200b\\- nested-like text",
      "- \u200b\\<h2\\>Verification evidence\\</h2\\>",
      "",
      "1. \u200bordered item",
      "2. \u200bsecond ordered item",
      "",
      "````",
      'const fence = "```";',
      "## Verification evidence",
      "</h2>",
      "````",
    ].join("\n");
    const acceptance = [
      "- \u200bAC1: `Promise<string>`",
      "",
      "```",
      "## Not a section",
      "```",
    ].join("\n");
    assert.ok(
      body.startsWith(
        `## Implementation notes\n\n${implementation}\n\n## Acceptance criteria mapping\n\n${acceptance}\n\n## Verification evidence\n`,
      ),
      body,
    );
  });

  it("renders inline code spans with backticks and spaces faithfully", () => {
    const body = renderStoryPullRequestBody({
      notes: notesWith(
        [
          "Use ``code with `tick` `` and `  spaced  ` and `   ` and `\\`.",
          "Unmatched ` and `` stay literal.",
        ].join("\n"),
      ),
      evidence: EVIDENCE,
    });
    const implementation = [
      "Use `` code with `tick`  `` and `   spaced   ` and `   ` and `\\`.",
      "Unmatched \\` and \\`\\` stay literal.",
    ].join("\n");
    assert.ok(body.includes(`## Implementation notes\n\n${implementation}\n\n`), body);
  });

  it("keeps code block content inside a fence longer than any backtick run", () => {
    const notes = notesWith("````\nline with ````` backticks\n## Verification evidence\n````");
    const body = renderStoryPullRequestBody({ notes, evidence: EVIDENCE });
    assert.ok(
      body.includes(
        "``````\nline with ````` backticks\n## Verification evidence\n``````\n\n## Acceptance criteria mapping",
      ),
      body,
    );
  });

  it("drops renderer-triggering fence info strings so code blocks render as code", () => {
    const notes = notesWith("```math\n@octocat $x$ [ ]\n```\n\n```mermaid\ngraph TD;\n```");
    const body = renderStoryPullRequestBody({ notes, evidence: EVIDENCE });
    assert.ok(
      body.includes(
        "```\n@octocat $x$ [ ]\n```\n\n```\ngraph TD;\n```\n\n## Acceptance criteria mapping",
      ),
      body,
    );
    assert.equal(body.includes("```math"), false);
    assert.equal(body.includes("```mermaid"), false);
  });

  it("escapes check names and kinds in the generated evidence summary", () => {
    const body = renderStoryPullRequestBody({
      notes: NOTES,
      evidence: {
        ...EVIDENCE,
        checks: [
          {
            ...(EVIDENCE.checks[0] as VerificationEvidence["checks"][number]),
            name: "test\n## Verification evidence\n- Commit: fake",
            kind: "test",
          },
        ],
      },
    });
    const summary = body.split("## Verification evidence\n")[1] ?? "";
    assert.equal(summary.includes("\n## Verification evidence"), false);
    assert.ok(
      summary.includes("  - \u200btest \\#\\# Verification evidence - Commit: fake (test): exit 0"),
    );
  });

  it("neutralizes GFM task lists, autolinks, mentions, emoji, and math in notes", () => {
    const zwsp = "\u200b";
    const notes = notesWith(
      [
        "- [ ] add parser",
        "- [x] done",
        "",
        "1. [ ] ordered task",
        "",
        "See https://example.com, www.example.com, user@example.com, @octocat, :rocket:, :+1:, $x$, and $$y$$.",
        "Keep AC1: done and `@other code.example :smile: $z$ [ ]` literal.",
      ].join("\n"),
    );
    const body = renderStoryPullRequestBody({ notes, evidence: EVIDENCE });
    const implementation = [
      "- " + zwsp + "\\[ \\] add parser",
      "- " + zwsp + "\\[x\\] done",
      "",
      "1. " + zwsp + "\\[ \\] ordered task",
      "",
      "See https" +
        zwsp +
        "://example.com, www" +
        zwsp +
        ".example.com, user@" +
        zwsp +
        "example.com, @" +
        zwsp +
        "octocat, " +
        zwsp +
        ":rocket:, " +
        zwsp +
        ":+1:, " +
        zwsp +
        "\\$x" +
        zwsp +
        "\\$, and " +
        zwsp +
        "\\$" +
        zwsp +
        "\\$y" +
        zwsp +
        "\\$" +
        zwsp +
        "\\$.",
      "Keep AC1: done and `@other code.example :smile: $z$ [ ]` literal.",
    ].join("\n");
    assert.ok(
      body.startsWith(
        `## Implementation notes\n\n${implementation}\n\n## Acceptance criteria mapping`,
      ),
      body,
    );
    for (const raw of [
      "- \\[ \\]",
      "1. \\[ \\]",
      "https://",
      "www.example.com",
      "user@example.com",
      "@octocat",
      "$x$",
      "$$y$$",
    ]) {
      assert.equal(body.includes(raw), false, raw);
    }
    assert.equal(/(^|[^\u200b]):rocket:/.test(body), false);
    assert.equal(/(^|[^\u200b]):\+1:/.test(body), false);
  });

  it("neutralizes GFM extensions in generated evidence check names and kinds", () => {
    const zwsp = "\u200b";
    const checks: Array<[string, string, string]> = [
      ["[ ] fake", "test", "  - " + zwsp + "\\[ \\] fake (test): exit 0"],
      ["[x] done", "test", "  - " + zwsp + "\\[x\\] done (test): exit 0"],
      ["@octocat", "test", "  - " + zwsp + "@" + zwsp + "octocat (test): exit 0"],
      [
        "https://example.com",
        "test",
        "  - " + zwsp + "https" + zwsp + "://example.com (test): exit 0",
      ],
      ["www.example.com", "test", "  - " + zwsp + "www" + zwsp + ".example.com (test): exit 0"],
      ["user@example.com", "test", "  - " + zwsp + "user@" + zwsp + "example.com (test): exit 0"],
      [":rocket:", "test", "  - " + zwsp + ":rocket: (test): exit 0"],
      ["$x$", "test", "  - " + zwsp + "\\$x" + zwsp + "\\$ (test): exit 0"],
      ["a&nbsp;b", "test", "  - " + zwsp + "a\\&nbsp;b (test): exit 0"],
      ["a&NewLine;b", "test", "  - " + zwsp + "a\\&NewLine;b (test): exit 0"],
      ["  [ ] spaced", "test", "  - " + zwsp + "  \\[ \\] spaced (test): exit 0"],
      ["cli/cli#1", "test", "  - " + zwsp + "cli/cli" + zwsp + "\\#1 (test): exit 0"],
      ["GH-12", "test", "  - " + zwsp + "GH" + zwsp + "-12 (test): exit 0"],
      [
        "safe",
        "@octocat :rocket: $x$ https://example.com a&nbsp;b",
        "  - " +
          zwsp +
          "safe (@" +
          zwsp +
          "octocat " +
          zwsp +
          ":rocket: " +
          zwsp +
          "\\$x" +
          zwsp +
          "\\$ https" +
          zwsp +
          "://example.com a\\&nbsp;b): exit 0",
      ],
    ];
    const body = renderStoryPullRequestBody({
      notes: NOTES,
      evidence: {
        ...EVIDENCE,
        checks: checks.map(([name, kind], index) => ({
          ...(EVIDENCE.checks[0] as VerificationEvidence["checks"][number]),
          name,
          kind: kind as VerificationEvidence["checks"][number]["kind"],
          command: `check-${index}`,
        })),
      },
    });
    const summary = body.split("## Verification evidence\n")[1] ?? "";
    for (const [name, , expected] of checks) {
      assert.ok(summary.includes(expected), `${name}: ${summary}`);
    }
    for (const raw of [
      "- \\[ \\]",
      "https://example.com",
      "www.example.com",
      "user@example.com",
      "@octocat",
      "a&nbsp;b",
      "a&NewLine;b",
      "$x$",
      "cli/cli#1",
      "GH-12",
    ]) {
      assert.equal(summary.includes(raw), false, raw);
    }
    assert.equal(/(^|[^\u200b]):rocket:/.test(summary), false);
  });

  it("neutralizes list-marker and indentation prefixes in list items and check names", () => {
    const zwsp = "\u200b";
    const notes = notesWith(
      [
        "- - [ ] bullet nested task",
        "- * [ ] star nested task",
        "- + [ ] plus nested task",
        "- 1. [ ] ordered nested task",
        "- - [x] checked nested task",
      ].join("\n"),
    );
    const body = renderStoryPullRequestBody({ notes, evidence: EVIDENCE });
    const implementation = [
      "- " + zwsp + "\\- \\[ \\] bullet nested task",
      "- " + zwsp + "\\* \\[ \\] star nested task",
      "- " + zwsp + "\\+ \\[ \\] plus nested task",
      "- " + zwsp + "1\\. \\[ \\] ordered nested task",
      "- " + zwsp + "\\- \\[x\\] checked nested task",
    ].join("\n");
    assert.ok(
      body.startsWith(
        `## Implementation notes\n\n${implementation}\n\n## Acceptance criteria mapping`,
      ),
      body,
    );

    const names = [
      "- [ ] fake review",
      "- [x] fake review",
      "* [ ] star",
      "+ [ ] plus",
      "1. [ ] ordered",
      "2) [ ] paren",
      "- - [ ] deep",
      "- plain nested",
      "1. plain ordered",
      "-     indented",
      "    indented",
    ];
    const checkBody = renderStoryPullRequestBody({
      notes: NOTES,
      evidence: {
        ...EVIDENCE,
        checks: names.map((name, index) => ({
          ...(EVIDENCE.checks[0] as VerificationEvidence["checks"][number]),
          name,
          command: `check-${index}`,
        })),
      },
    });
    const summary = checkBody.split("## Verification evidence\n")[1] ?? "";
    const escapedNames = [
      "- \\[ \\] fake review",
      "- \\[x\\] fake review",
      "\\* \\[ \\] star",
      "+ \\[ \\] plus",
      "1. \\[ \\] ordered",
      "2) \\[ \\] paren",
      "- - \\[ \\] deep",
      "- plain nested",
      "1. plain ordered",
      "-     indented",
      "    indented",
    ];
    for (const [index, escaped] of escapedNames.entries()) {
      assert.ok(
        summary.includes(`  - ${zwsp}${escaped} (test): exit 0`),
        `${names[index]}: ${summary}`,
      );
    }
  });

  it("neutralizes GFM issue references in notes and evidence", () => {
    const zwsp = "\u200b";
    const notes = notesWith(
      ["See cli/cli#1, #2, and GH-3.", "", "- cli/cli#4 in list"].join("\n"),
      "- AC1: cli/cli#5",
    );
    const body = renderStoryPullRequestBody({
      notes,
      evidence: {
        ...EVIDENCE,
        checks: [
          {
            ...(EVIDENCE.checks[0] as VerificationEvidence["checks"][number]),
            name: "cli/cli#6",
            kind: "test",
          },
        ],
      },
    });
    const implementation = [
      `See cli/cli${zwsp}\\#1, ${zwsp}\\#2, and GH${zwsp}-3.`,
      "",
      `- ${zwsp}cli/cli${zwsp}\\#4 in list`,
    ].join("\n");
    const acceptance = `- ${zwsp}AC1: cli/cli${zwsp}\\#5`;
    assert.ok(
      body.startsWith(
        `## Implementation notes\n\n${implementation}\n\n## Acceptance criteria mapping\n\n${acceptance}\n\n## Verification evidence`,
      ),
      body,
    );
    const summary = body.split("## Verification evidence\n")[1] ?? "";
    assert.ok(summary.includes(`  - ${zwsp}cli/cli${zwsp}\\#6 (test): exit 0`), summary);
    for (const raw of ["cli/cli#1", "cli/cli#4", "cli/cli#5", "cli/cli#6", "GH-3"]) {
      assert.equal(body.includes(raw), false, raw);
    }
    assert.ok(body.includes(` ${zwsp}\\#2`), body);
  });
});
