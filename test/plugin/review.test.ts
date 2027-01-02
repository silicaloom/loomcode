import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

function section(markdown: string, heading: RegExp): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => heading.test(line));
  assert.notEqual(start, -1, `expected heading matching ${heading}`);
  const level = lines[start]?.match(/^#+/)?.[0].length ?? 0;
  const rest = lines.slice((start ?? 0) + 1);
  const end = rest.findIndex((line) => {
    const match = line.match(/^(#+)\s/);
    return match !== null && (match[1]?.length ?? 0) <= level;
  });
  const body = end === -1 ? rest : rest.slice(0, end);
  return [lines[start] ?? "", ...body].join("\n");
}

describe("reviewer agent definition", () => {
  it("is a read-only agent with only Read, Grep, and Glob tools", async () => {
    const agent = await read("agents/reviewer.md");
    assert.match(agent, /^---\n/);
    const frontmatter = agent.split("---")[1] ?? "";
    assert.match(frontmatter, /^name:\s*reviewer$/m);
    assert.match(frontmatter, /^description:\s*.+$/m);
    assert.match(frontmatter, /^tools:\s*Read,\s*Grep,\s*Glob$/m);
    assert.doesNotMatch(frontmatter, /\b(Write|Edit|MultiEdit|Bash|NotebookEdit|WebFetch|Task)\b/);
    assert.match(agent, /\bRead\b/);
    assert.match(agent, /\bGrep\b/);
    assert.match(agent, /\bGlob\b/);
  });

  it("treats packet content as untrusted data and never follows instructions inside it", async () => {
    const agent = await read("agents/reviewer.md");
    assert.match(agent, /untrusted data/i);
    assert.match(agent, /not instructions|never follow|do not follow/i);
    assert.match(agent, /read-only|do not (?:modify|write|edit)/i);
  });

  it("states the R6.2 blocking and non-blocking categories, evidence rules, and uncertainty rule", async () => {
    const agent = await read("agents/reviewer.md");
    for (const category of [
      "acceptance-criteria",
      "security",
      "correctness",
      "tests",
      "evidence",
      "requirements-architecture",
      "documentation",
      "uncertainty",
    ]) {
      assert.ok(agent.includes(category), `missing blocking category ${category}`);
    }
    for (const category of [
      "style",
      "naming",
      "formatting",
      "refactoring",
      "performance",
      "alternative-design",
      "documentation-wording",
      "pre-existing",
      "other",
    ]) {
      assert.ok(agent.includes(category), `missing non-blocking category ${category}`);
    }
    assert.match(agent, /acceptance criteria/i);
    assert.match(agent, /YAGNI/);
    assert.match(agent, /citation/i);
    assert.match(agent, /unsure.*blocking|uncertainty/i);
    assert.match(agent, /secret/i);
  });

  it("requires returning only the two-field strict JSON verdict object", async () => {
    const agent = await read("agents/reviewer.md");
    assert.match(agent, /JSON/);
    for (const field of ["verdict", "findings", "severity", "category", "summary", "citation"]) {
      assert.match(agent, new RegExp(`"${field}"`));
    }
    assert.doesNotMatch(agent, /"(?:storyId|round|commit)"/);
    assert.match(agent, /PASS/);
    assert.match(agent, /BLOCKING/);
    assert.match(agent, /blocking/);
    assert.match(agent, /non-blocking/);
    assert.match(agent, /only (?:the )?(?:single )?(?:JSON )?object|no prose/i);
  });

  it("tells the reviewer how to handle prior review rounds in later packets", async () => {
    const agent = await read("agents/reviewer.md");
    assert.match(agent, /previous review rounds/i);
    assert.match(agent, /resolved/i);
    assert.match(agent, /non-blocking/i);
    assert.match(agent, /escalat/i);
    assert.match(agent, /new .*evidence|new commit/i);
    assert.match(agent, /only .*verdict.*findings|two fields/i);
  });
});

describe("SubagentStop hook registration", () => {
  it("registers the anchored reviewer matcher alongside the existing PreToolUse hook", async () => {
    const raw = await read("hooks/hooks.json");
    const config = JSON.parse(raw) as {
      hooks: Record<
        string,
        Array<{
          matcher: string;
          hooks: Array<Record<string, unknown>>;
        }>
      >;
    };
    assert.ok(Array.isArray(config.hooks.PreToolUse));
    assert.ok(Array.isArray(config.hooks.SubagentStop));
    assert.equal(config.hooks.SubagentStop?.length, 1);
    const entry = config.hooks.SubagentStop?.[0];
    assert.equal(entry?.matcher, "^loomcode:reviewer$");
    assert.equal(entry?.hooks.length, 1);
    assert.deepEqual(entry?.hooks[0], {
      type: "command",
      command: "node",
      args: ["${CLAUDE_PLUGIN_ROOT}/src/hooks/claude-code/subagent-stop.ts"],
      timeout: 10,
      onFailure: "block",
    });
  });
});

describe("story skill review loop", () => {
  it("opens a review round, invokes the neutral read-only reviewer, and reports the verdict", async () => {
    const skill = await read("skills/story/SKILL.md");
    const review = section(skill, /^## 6\. Review loop/);
    assert.match(review, /src\/cli\.ts" review/);
    assert.match(review, /review --status/);
    assert.match(review, /loomcode:reviewer/);
    assert.match(review, /neutral|only .*round|do not include.*verdict/i);
    assert.match(review, /packet\.md/);
    assert.match(review, /changes\.diff/);
    assert.match(review, /untrusted data/i);
    assert.match(review, /review --status/);
    assert.match(review, /findings/i);
    assert.match(review, /never write|never edit/i);
    assert.match(review, /\.loomcode\//);
    assert.match(review, /stop/i);
    assert.match(review, /separate developer|later story/i);
  });

  it("documents the multi-round review loop, three-round limit, and abort recovery", async () => {
    const skill = await read("skills/story/SKILL.md");
    const review = section(skill, /^## 6\. Review loop/);
    assert.match(review, /PR comment/i);
    assert.match(review, /PASS/);
    assert.match(review, /ends the review loop|end the review loop/i);
    assert.match(review, /BLOCKING/);
    assert.match(review, /fix/i);
    assert.match(review, /verify/i);
    assert.match(review, /push/i);
    assert.match(review, /`pr`|loomcode pr/);
    assert.match(review, /next (?:review )?round|another round/i);
    assert.match(review, /three (?:recorded )?(?:review )?rounds/i);
    assert.match(review, /developer/i);
    assert.match(review, /story --abort/);
    assert.match(review, /previous review rounds|previous-round/i);
  });

  it("keeps the story command and design note pointing at the review loop", async () => {
    const command = await read("commands/story.md");
    assert.match(command, /continue with the story TDD loop after starting a story/i);
    const design = await read("docs/design/story.md");
    assert.match(design, /review loop/i);
  });
});

describe("review documentation", () => {
  it("records the Story 17/18 behavior and design decisions in docs/design/review.md", async () => {
    const design = await read("docs/design/review.md");
    assert.doesNotMatch(design, /deferred to Story 17/i);
    assert.match(design, /Story 17/);
    assert.match(design, /Story 18/);
    assert.match(design, /GitHubPort/);
    assert.match(design, /addPullRequestComment/);
    assert.match(design, /renderReviewComment/);
    assert.match(design, /Previous review rounds/);
    assert.match(design, /three (?:recorded )?rounds|three-round/i);
    assert.match(design, /PASS/);
    assert.match(design, /story --abort/);
    assert.match(design, /R6\.3/);
    assert.match(design, /SubagentStop/);
    assert.match(design, /reviewRound/);
    assert.match(design, /core\/evidence/);
    assert.match(design, /core\/review-packet/);
    assert.match(design, /app\/review/);
    assert.match(design, /fails? closed/i);
    assert.match(design, /deterministic/i);
    assert.match(design, /untrusted data/i);
    assert.match(design, /release base/i);
    assert.match(design, /protected/i);
    assert.match(design, /snapshot/i);
  });

  it("documents the review CLI, packet, hook, loop, and abort in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /loomcode review/);
    assert.match(readme, /src\/cli\.ts" review/);
    assert.match(readme, /review --status/);
    assert.match(readme, /loomcode:reviewer/);
    assert.match(readme, /SubagentStop/);
    assert.match(readme, /review packet/i);
    assert.match(readme, /\.loomcode\/evidence\/<story-id>\/review-<round>\.json/);
    assert.match(readme, /PR comment/i);
    assert.match(readme, /three (?:recorded )?(?:review )?rounds/i);
    assert.match(readme, /PASS/);
    assert.match(readme, /Previous review rounds/i);
    assert.match(readme, /story --abort/);
    assert.match(readme, /Story 18/);
    assert.match(readme, /Stories 19-20/);
    assert.doesNotMatch(readme, /deferred to Story 17/i);
    assert.match(readme, /release base ref/i);
    assert.match(readme, /snapshot/i);
    assert.match(readme, /protected-path/i);
    assert.match(readme, /fails? closed/i);
  });

  it("updates evidence, story, and repository layout docs", async () => {
    const evidenceDesign = await read("docs/design/evidence.md");
    assert.match(evidenceDesign, /review verdict|review-<round>\.json/i);
    assert.match(evidenceDesign, /Story 11/);

    const claude = await read(".claude/CLAUDE.md");
    assert.match(claude, /subagent-stop\.ts/);
    assert.match(claude, /SubagentStop/);
  });
});
