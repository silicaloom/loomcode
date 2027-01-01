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

  it("requires returning only the strict JSON verdict object", async () => {
    const agent = await read("agents/reviewer.md");
    assert.match(agent, /JSON/);
    for (const field of [
      "storyId",
      "round",
      "commit",
      "verdict",
      "findings",
      "severity",
      "category",
      "summary",
      "citation",
    ]) {
      assert.match(agent, new RegExp(`"${field}"`));
    }
    assert.match(agent, /PASS/);
    assert.match(agent, /BLOCKING/);
    assert.match(agent, /blocking/);
    assert.match(agent, /non-blocking/);
    assert.match(agent, /only (?:the )?(?:single )?(?:JSON )?object|no prose/i);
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

describe("story skill review round", () => {
  it("opens a review round, invokes the neutral read-only reviewer, and reports the verdict", async () => {
    const skill = await read("skills/story/SKILL.md");
    const review = section(skill, /^## 6\. Review round/);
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
    assert.match(review, /separate step|separate developer|later story/i);
    assert.match(review, /PR comment/i);
    assert.match(review, /later-story|separate developer steps/i);
    assert.match(skill, /separate step/i);
  });

  it("keeps the story command and design note pointing at the review round", async () => {
    const command = await read("commands/story.md");
    assert.match(command, /continue with the story TDD loop after starting a story/i);
    const design = await read("docs/design/story.md");
    assert.match(design, /review round/i);
  });
});

describe("review documentation", () => {
  it("records the Story 17/18 deferrals and design decisions in docs/design/review.md", async () => {
    const design = await read("docs/design/review.md");
    assert.match(design, /PR comment posting is deferred to Story 17/i);
    assert.match(design, /Story 18/);
    assert.match(design, /GitHubPort/);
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

  it("documents the review CLI, packet, hook, and deferral in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /loomcode review/);
    assert.match(readme, /src\/cli\.ts" review/);
    assert.match(readme, /review --status/);
    assert.match(readme, /loomcode:reviewer/);
    assert.match(readme, /SubagentStop/);
    assert.match(readme, /review packet/i);
    assert.match(readme, /\.loomcode\/evidence\/<story-id>\/review-<round>\.json/);
    assert.match(readme, /PR comment/i);
    assert.match(readme, /Story 17/);
    assert.match(readme, /Story 18/);
    assert.match(readme, /Stories 19-20/);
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
