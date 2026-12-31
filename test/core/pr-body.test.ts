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

  it("rejects Markdown constructs that can spoof or hide the generated evidence section", () => {
    const spoof = `## Implementation notes\n\nbody\n\n## Acceptance criteria mapping\n\n- AC1`;
    const cases: Array<[string, string, RegExp]> = [
      [
        "setext heading",
        `${spoof}\n\nVerification evidence\n---\n\n- Commit: fake`,
        /setext|Verification evidence/i,
      ],
      [
        "indented ATX heading",
        `${spoof}\n\n  ## Verification evidence\n\n- Commit: fake`,
        /Verification evidence/,
      ],
      [
        "blockquote heading",
        `${spoof}\n\n> ## Verification evidence\n> - Commit: fake`,
        /Verification evidence/,
      ],
      [
        "formatted reserved heading",
        `${spoof}\n\n## **Verification evidence**\n\n- Commit: fake`,
        /Verification evidence/,
      ],
      [
        "linked reserved heading",
        `${spoof}\n\n## [Verification evidence][1]\n\n- Commit: fake\n\n[1]: https://example.com`,
        /Verification evidence/,
      ],
      [
        "entity-encoded reserved heading",
        `${spoof}\n\n## Verification&#32;evidence\n\n- Commit: fake`,
        /Verification evidence/,
      ],
      [
        "unclosed HTML comment",
        `## Implementation notes\n\nvisible\n\n<!--\n\n## Acceptance criteria mapping\n\n- AC1`,
        /HTML comment/i,
      ],
      [
        "required section hidden in HTML comment",
        `## Implementation notes\n\nvisible\n\n<!--\n\n## Acceptance criteria mapping\n\n- AC1\n\n-->`,
        /HTML comment/i,
      ],
      [
        "raw HTML block",
        `## Implementation notes\n\nnotes\n\n<div\n## Acceptance criteria mapping\n- AC1`,
        /raw HTML/i,
      ],
      [
        "unclosed fenced block",
        `## Implementation notes\n\nnotes\n\n## Acceptance criteria mapping\n\n- AC1\n\n\`\`\``,
        /unclosed fenced/i,
      ],
      [
        "malformed backtick info string",
        `${spoof}\n\n\`\`\` foo\`bar\n## Verification evidence\n\n- Commit: fake`,
        /invalid fenced/i,
      ],
      [
        "fenced block inside blockquote",
        `${spoof}\n\n> \`\`\`\n> ## Verification evidence\n> \`\`\``,
        /inside blockquotes|fenced code/i,
      ],
      [
        "fenced block inside list item",
        `${spoof}\n\n- \`\`\`\n  ## Verification evidence\n  \`\`\``,
        /inside blockquotes|fenced code/i,
      ],
      [
        "footnote definition with reserved heading",
        `${spoof}\n\n[^1]: ## Verification evidence\n\n[^1]`,
        /footnote definitions/i,
      ],
      [
        "footnote definition nested in blockquote",
        `${spoof}\n\n> [^1]: ## Verification evidence\n\n[^1]`,
        /footnote definitions/i,
      ],
      [
        "footnote definition nested in list item",
        `${spoof}\n\n- [^1]: ## Verification evidence\n\n[^1]`,
        /footnote definitions/i,
      ],
      [
        "indented footnote definition",
        `${spoof}\n\n    [^1]: ## Verification evidence\n\n[^1]`,
        /footnote definitions/i,
      ],
      [
        "nested list heading at four spaces",
        `${spoof}\n\n- item\n    - ## Verification evidence`,
        /Verification evidence/,
      ],
      [
        "nested blockquote heading at four spaces",
        `${spoof}\n\n- item\n    > ## Verification evidence`,
        /Verification evidence/,
      ],
      [
        "tab-indented nested list heading",
        `${spoof}\n\n- item\n\t- ## Verification evidence`,
        /Verification evidence/,
      ],
      [
        "deeply nested list heading",
        `${spoof}\n\n- a\n    - b\n        - ## Verification evidence`,
        /Verification evidence/,
      ],
      [
        "ordered nested list heading",
        `${spoof}\n\n1. item\n    1. ## Verification evidence`,
        /Verification evidence/,
      ],
      [
        "nested footnote definition at four spaces",
        `${spoof}\n\n- item\n    - [^1]: ## Verification evidence\n\n[^1]`,
        /footnote definitions/i,
      ],
      [
        "nested blockquote footnote definition at four spaces",
        `${spoof}\n\n- item\n    > [^1]: ## Verification evidence\n\n[^1]`,
        /footnote definitions/i,
      ],
      [
        "tab-indented nested footnote definition",
        `${spoof}\n\n- item\n\t- [^1]: ## Verification evidence\n\n[^1]`,
        /footnote definitions/i,
      ],
      [
        "nested blockquote fence at four spaces",
        `${spoof}\n\n- item\n    > \`\`\`\n    > ## Verification evidence\n    > \`\`\``,
        /inside blockquotes|fenced code/i,
      ],
      [
        "soft hyphen in reserved heading",
        `${spoof}\n\n## Verifi\u00adcation evidence`,
        /Verification evidence/,
      ],
      [
        "word joiner in reserved heading",
        `${spoof}\n\n## Verification\u2060 evidence`,
        /Verification evidence/,
      ],
      [
        "bidi control in reserved heading",
        `${spoof}\n\n## Verification\u202a evidence`,
        /Verification evidence/,
      ],
      [
        "variation selector in reserved heading",
        `${spoof}\n\n## Verification\ufe0f evidence`,
        /Verification evidence/,
      ],
      [
        "braille blank in reserved heading",
        `${spoof}\n\n## Verification\u2800evidence`,
        /Verification evidence/,
      ],
      [
        "numeric soft hyphen entity in reserved heading",
        `${spoof}\n\n## Verification&#173; evidence`,
        /Verification evidence/,
      ],
      [
        "numeric word joiner entity in reserved heading",
        `${spoof}\n\n## Verification&#8288; evidence`,
        /Verification evidence/,
      ],
      [
        "named soft hyphen entity in reserved heading",
        `${spoof}\n\n## Verification&shy; evidence`,
        /Verification evidence/,
      ],
      [
        "named word joiner entity in reserved heading",
        `${spoof}\n\n## Verification&NoBreak; evidence`,
        /Verification evidence/,
      ],
      [
        "named zero width space entity in reserved heading",
        `${spoof}\n\n## Verification&ZeroWidthSpace; evidence`,
        /Verification evidence/,
      ],
      [
        "named zwnj entity in reserved heading",
        `${spoof}\n\n## Verification&zwnj; evidence`,
        /Verification evidence/,
      ],
      [
        "named invisible times entity in reserved heading",
        `${spoof}\n\n## Verification&InvisibleTimes; evidence`,
        /Verification evidence/,
      ],
      [
        "named medium space entity in reserved heading",
        `${spoof}\n\n## Verification&MediumSpace; evidence`,
        /Verification evidence/,
      ],
      [
        "named lrm entity in reserved heading",
        `${spoof}\n\n## Verification&lrm; evidence`,
        /Verification evidence/,
      ],
      [
        "named rlm entity in reserved heading",
        `${spoof}\n\n## Verification&rlm; evidence`,
        /Verification evidence/,
      ],
      [
        "named af alias entity in reserved heading",
        `${spoof}\n\n## Verification&af; evidence`,
        /Verification evidence/,
      ],
      [
        "named ic alias entity in reserved heading",
        `${spoof}\n\n## Verification&ic; evidence`,
        /Verification evidence/,
      ],
      [
        "named it alias entity in reserved heading",
        `${spoof}\n\n## Verification&it; evidence`,
        /Verification evidence/,
      ],
      [
        "uppercase hex soft hyphen entity in reserved heading",
        `${spoof}\n\n## Verifi&#XAD;cation evidence`,
        /Verification evidence/,
      ],
      [
        "uppercase hex lrm entity in reserved heading",
        `${spoof}\n\n## Verification&#X200E; evidence`,
        /Verification evidence/,
      ],
      [
        "uppercase hex word joiner entity in reserved heading",
        `${spoof}\n\n## Verification&#X2060; evidence`,
        /Verification evidence/,
      ],
      [
        "uppercase hex space entity in reserved heading",
        `${spoof}\n\n## Verification&#X20;evidence`,
        /Verification evidence/,
      ],
      [
        "uppercase hex zero width space entity in reserved heading",
        `${spoof}\n\n## Verifi&#X200B;cation evidence`,
        /Verification evidence/,
      ],
      [
        "image with alt text before reserved heading",
        `${spoof}\n\n## ![x](https://example.invalid/p.png) Verification evidence`,
        /Verification evidence/,
      ],
      [
        "reference image before reserved heading",
        `${spoof}\n\n## ![x][1] Verification evidence\n\n[1]: https://example.invalid/p.png`,
        /Verification evidence/,
      ],
      [
        "shortcut image before reserved heading",
        `${spoof}\n\n## ![x] Verification evidence`,
        /Verification evidence/,
      ],
      [
        "link with balanced parentheses destination",
        `${spoof}\n\n## [Verification evidence](https://example.invalid/a(b))`,
        /Verification evidence/,
      ],
      [
        "link with angle-bracket destination containing parenthesis",
        `${spoof}\n\n## [Verification evidence](<https://example.invalid/a)b>)`,
        /Verification evidence/,
      ],
      [
        "link with escaped parenthesis destination",
        `${spoof}\n\n## [Verification evidence](https://example.invalid/a\\)b)`,
        /Verification evidence/,
      ],
      [
        "link with entity-encoded parenthesis destination",
        `${spoof}\n\n## [Verification evidence](https://example.invalid/a&#40;b)`,
        /Verification evidence/,
      ],
      [
        "image with balanced parentheses destination",
        `${spoof}\n\n## ![x](https://example.invalid/a(b)) Verification evidence`,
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

  it("accepts valid top-level fences and inline code examples", () => {
    for (const notes of [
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
      [
        "## Implementation notes",
        "",
        "Use `<div>` and `<!--` in inline code examples.",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
      [
        "## Implementation notes",
        "",
        "Use `[^1]: footnote` in inline code examples.",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
      [
        "## Implementation notes",
        "",
        "```markdown",
        "[^1]: ## Verification evidence",
        "```",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
      [
        "## Implementation notes",
        "",
        "- `[^1]: footnote` in inline code",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
      [
        "## Implementation notes",
        "",
        "`x` [^1]: not a definition",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
    ]) {
      assert.equal(validatePrNotes(notes).ok, true, notes);
    }
  });

  it("accepts non-reserved headings with links, images, code, and escapes", () => {
    for (const notes of [
      [
        "## Implementation notes",
        "",
        "Adds a PR body renderer.",
        "",
        "## Notes with [a link](https://example.invalid/a(b)) and ![diagram](https://example.invalid/p.png)",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
      [
        "## Implementation notes",
        "",
        "Adds a PR body renderer.",
        "",
        "## Notes with `code` and *emphasis*",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
      [
        "## Implementation notes",
        "",
        "Adds a PR body renderer.",
        "",
        "## Notes with `unclosed backtick and \\*escaped\\* asterisks",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
      [
        "## Implementation notes",
        "",
        "Adds a PR body renderer.",
        "",
        "## Notes with [link](<https://example.invalid/a b> 'title')",
        "",
        "## Acceptance criteria mapping",
        "",
        "- AC1: done",
      ].join("\n"),
    ]) {
      assert.equal(validatePrNotes(notes).ok, true, notes);
    }
  });

  it("normalizes a leading UTF-8 BOM so reserved headings cannot hide behind it", () => {
    const spoofTail =
      "\n\n- Commit: fake\n\n## Implementation notes\n\nnote\n\n## Acceptance criteria mapping\n\n- AC1";
    for (const prefix of ["\ufeff", "\n\ufeff", "\ufeff ", "\ufeff\ufeff"]) {
      const result = validatePrNotes(`${prefix}## Verification evidence${spoofTail}`);
      assert.equal(result.ok, false, `${JSON.stringify(prefix)} should be rejected`);
      if (!result.ok) {
        assert.match(result.error, /Verification evidence/);
      }
    }

    const withBom = validatePrNotes(`\ufeff${NOTES}`);
    assert.equal(withBom.ok, true);
    if (withBom.ok) {
      assert.equal(withBom.notes, NOTES);
    }

    const midDocument = validatePrNotes(
      `${NOTES}\n\n\ufeff## Verification evidence\n\n- Commit: fake`,
    );
    assert.equal(midDocument.ok, true);
  });

  it("normalizes deeply nested link brackets without overflowing the stack", () => {
    const depth = 10000;
    const notes = [
      "## Implementation notes",
      "",
      "Adds a PR body renderer.",
      "",
      `## ${"[".repeat(depth)}x${"]".repeat(depth)}`,
      "",
      "## Acceptance criteria mapping",
      "",
      "- AC1: done",
    ].join("\n");
    assert.equal(validatePrNotes(notes).ok, true);
  });

  it("preserves Markdown hard line breaks in notes", () => {
    const notes = [
      "## Implementation notes",
      "",
      "First line  ",
      "second line.",
      "",
      "## Acceptance criteria mapping",
      "",
      "- AC1: done",
    ].join("\n");
    const validated = validatePrNotes(notes);
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.notes, notes);
      const body = renderStoryPullRequestBody({ notes, evidence: EVIDENCE });
      assert.ok(body.startsWith(`${notes}\n\n## Verification evidence`));
    }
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
    assert.ok(summary.includes("test \\#\\# Verification evidence - Commit: fake (test): exit 0"));
  });
});
