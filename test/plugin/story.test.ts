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

function flatten(markdown: string): string {
  return markdown.replace(/\s+/g, " ");
}

describe("story command and skill", () => {
  it("exposes /loomcode:story as a command wired to the story skill", async () => {
    const command = await read("commands/story.md");
    assert.match(command, /^---\ndescription: .+\n---\n/);
    assert.match(command, /loomcode:story/);
    assert.match(command, /\$ARGUMENTS/);
    assert.match(command, /--version/);
    assert.doesNotMatch(command, /disable-model-invocation:\s*true/);

    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /^---\nname: story\ndescription: .+\n---\n/);
  });

  it("invokes the deterministic story CLI and reports the result", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /src\/cli\.ts"\s+story/);
    assert.match(skill, /--version/);
    assert.match(skill, /--version v0\.2\.0/);
    assert.match(skill, /node "\$\{CLAUDE_PLUGIN_ROOT\}\/src\/cli\.ts" story/);
    assert.match(skill, /ask the developer for it|wait for their answer/i);
    assert.match(skill, /never invent or reuse a version/i);
    assert.match(skill, /first release cycle.*omit `--version`|omit `--version`.*initialVersion/is);
    assert.match(skill, /only one story runs at a time/i);
    assert.match(skill, /continue to the autonomous planning pass and story TDD loop below/i);
    assert.match(skill, /task branch/);
    assert.match(skill, /release\/vX\.Y\.Z/);
    assert.match(skill, /all backlog stories are complete/i);
  });

  it("keeps the skill deterministic about gates, state, and approvals", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /approval must be approved/i);
    assert.match(skill, /working tree must be clean/i);
    assert.match(skill, /detached HEAD/i);
    assert.match(skill, /story may already be in progress/i);
    assert.match(skill, /incomplete release run/i);
    assert.match(skill, /docs\/backlog\.md/);
    assert.match(skill, /exactly one GitHub remote/i);
    assert.match(skill, /at most one `release\/vX\.Y\.Z` branch/i);
    assert.match(skill, /merged GitHub story pull requests/i);
    assert.match(skill, /task\/<id>-\*/);
    assert.doesNotMatch(skill, /LoomCode-Story:/);
    assert.match(skill, /never from local|never reuse local/i);
    assert.match(skill, /never call or invoke the developer-only approve or release/i);
    assert.doesNotMatch(skill, /src\/cli\.ts"?\s+(?:approve|release)\b/);
    assert.match(skill, /do not edit `docs\/backlog\.md`/i);
    assert.match(skill, /\.loomcode\/state\.json/);
    assert.match(skill, /show the exact error and stop/i);
  });

  it("keeps command wrapper and story design notes consistent with the TDD loop", async () => {
    const command = await read("commands/story.md");
    assert.doesNotMatch(command, /stop after reporting the started story/i);
    assert.match(command, /continue with the story TDD loop after starting a story/i);
    assert.match(command, /just-in-time design, red-test evidence, green, and mandatory refactor/i);
    assert.match(command, /autonomous read-only planning pass/i);

    const design = await read("docs/design/story.md");
    const flatDesign = flatten(design);
    assert.match(flatDesign, /continues with the autonomous planning pass and story TDD loop/i);
    assert.match(
      flatDesign,
      /just-in-time design, red-test evidence, green, and mandatory refactor/i,
    );
  });

  it("documents /loomcode:story as available in README", async () => {
    const readme = await read("README.md");
    assert.match(readme, /\|\s*`\/loomcode:story`\s*\|\s*Available\s*\|/);
    assert.match(readme, /autonomous read-only planning pass/i);
  });

  it("records the non-obvious story decisions in docs/design/story.md", async () => {
    const design = await read("docs/design/story.md");
    assert.match(design, /core\/version/);
    assert.match(design, /core\/state/);
    assert.match(design, /app\/story/);
    assert.match(design, /app\/github-remote/);
    assert.match(design, /GitHubPort/);
    assert.match(design, /required columns `#`, `Story`, and `Type`/);
    assert.match(design, /extra columns/i);
    assert.match(design, /escaped pipes/i);
    assert.match(design, /fail(s)? closed/i);
    assert.match(design, /highest-semver `vX\.Y\.Z` tag on that remote reachable/i);
    assert.match(design, /none is reachable/i);
    assert.match(design, /listMergedPullRequests/);
    assert.match(design, /task\/<id>-\*/);
    assert.match(design, /cross-repository/i);
    assert.match(design, /merge commit/i);
    assert.match(design, /truncat|incomplete/i);
    assert.match(design, /trailer parser/i);
    assert.match(design, /Story 18/);
    assert.match(design, /initialVersion/);
    assert.match(design, /strictly greater/i);
    assert.match(design, /fast-forward only/i);
    assert.match(design, /ahead of or diverged/i);
    assert.match(design, /task\/<id>-<slug>/);
    assert.match(design, /schemaVersion: 1/);
    assert.match(design, /rollback/i);
    assert.match(design, /all-complete/i);
    assert.match(design, /--version <value>/);
    assert.match(design, /docs\/backlog\.md` is not approval-locked/i);
    assert.match(design, /does not fail as stale approval/i);
  });
});

describe("story skill autonomous planning pass", () => {
  it("runs an autonomous read-only Plan subagent pass before design and coding", async () => {
    const skill = await read("skills/story/SKILL.md");
    const planningIndex = skill.indexOf("### 5.1 Autonomous read-only planning pass");
    const designIndex = skill.indexOf("### 5.2 Just-in-time design");
    assert.notEqual(planningIndex, -1);
    assert.notEqual(designIndex, -1);
    assert.ok(planningIndex < designIndex);

    const planning = flatten(section(skill, /^### 5\.1 Autonomous read-only planning pass/));
    assert.match(planning, /before recording design decisions or writing any code/i);
    assert.match(planning, /run an autonomous read-only planning pass/i);
    assert.match(planning, /writes nothing/i);
    assert.match(planning, /built-in read-only `Plan` subagent/i);
    assert.match(planning, /Agent tool/);
    assert.match(planning, /subagent_type: "Plan"/);
    assert.match(planning, /unavailable or fails to run/i);
    assert.match(planning, /same read-only planning pass in the current context/i);
    assert.match(planning, /never let the planning pass edit files, commit, push/i);
  });

  it("evaluates the four escalation triggers and proceeds without pausing when none fires", async () => {
    const skill = await read("skills/story/SKILL.md");
    const planning = flatten(section(skill, /^### 5\.1 Autonomous read-only planning pass/));
    assert.match(planning, /oversized or spans multiple independent scenarios or subsystems/i);
    assert.match(planning, /ambiguous or conflict with the locked/i);
    assert.match(planning, /docs\/requirements\.md` \/ `docs\/architecture\.md` boundaries/i);
    assert.match(planning, /hard-to-reverse trade-off/i);
    assert.match(
      planning,
      /public contract, persisted schema, security boundary, or external dependency/i,
    );
    assert.match(planning, /greenfield with `checks: \[\]`/i);
    assert.match(planning, /when none of the four triggers fires, do not pause for plan approval/i);
    assert.match(planning, /continue autonomously straight into just-in-time design/i);
    assert.match(planning, /Red\/Green\/Refactor loop/i);
  });

  it("pauses on escalation with concise options or a self-contained Plan Mode checklist", async () => {
    const skill = await read("skills/story/SKILL.md");
    const planning = flatten(section(skill, /^### 5\.1 Autonomous read-only planning pass/));
    assert.match(planning, /pause and resolve it with the developer/i);
    assert.match(planning, /concise options with a recommendation/i);
    assert.match(planning, /enter Claude Code Plan Mode/i);
    assert.match(planning, /self-contained LoomCode execution checklist/i);
    assert.match(planning, /acceptance criteria mapping/i);
    assert.match(planning, /red test plan/i);
    assert.match(planning, /green implementation steps/i);
    assert.match(planning, /mandatory refactor pass/i);
    assert.match(planning, /`verify`, `push`, `pr`, and `review` commands/i);
    assert.match(planning, /where to stop for later-story steps/i);
    assert.match(planning, /greenfield scaffolding procedure in section 5\.3/i);
  });

  it("guides vertical story splitting through a docs/* PR for oversized stories", async () => {
    const skill = await read("skills/story/SKILL.md");
    const planning = flatten(section(skill, /^### 5\.1 Autonomous read-only planning pass/));
    assert.match(planning, /`loomcode story --abort`/);
    assert.match(planning, /clean working tree/i);
    assert.match(planning, /never switch branches, delete branches, or edit/i);
    assert.match(planning, /\.loomcode\/state\.json/);
    assert.match(planning, /vertical split/i);
    assert.match(planning, /independently deliverable/i);
    assert.match(planning, /docs\/<name>/);
    assert.match(planning, /edit only `docs\/backlog\.md`/i);
    assert.match(planning, /loomcode push/);
    assert.match(planning, /loomcode pr --docs/);
    assert.match(planning, /stop for the developer to merge/i);
    assert.match(planning, /does not invalidate approval/i);
    assert.match(planning, /Never edit `docs\/backlog\.md` on the `task\/\*` branch/i);
    assert.match(planning, /resume `\/loomcode:story`/i);
  });

  it("records the planning-pass decisions and structural verification limits in docs/design/story.md", async () => {
    const design = await read("docs/design/story.md");
    const note = flatten(section(design, /^## Autonomous planning pass \(Story 14\)/));
    const flatDesign = flatten(design);
    assert.match(note, /prompt-only/i);
    assert.match(note, /no new `src\/` module/i);
    assert.match(note, /`Plan` subagent/i);
    assert.match(note, /subagent_type: "Plan"/);
    assert.match(note, /falls back/i);
    assert.match(note, /four escalation triggers/i);
    assert.match(note, /no plan-approval pause/i);
    assert.match(note, /Plan Mode/i);
    assert.match(note, /self-contained LoomCode execution checklist/i);
    assert.match(note, /vertical split/i);
    assert.match(note, /`loomcode story --abort`/);
    assert.doesNotMatch(note, /manual abort/i);
    assert.match(note, /never switches branches, deletes branches, or edits/i);
    assert.match(flatDesign, /structural/i);
    assert.match(flatDesign, /manual walkthrough should cover/i);
  });

  it("records the story abort and recovery decisions in docs/design/story.md", async () => {
    const design = await read("docs/design/story.md");
    const abortNote = flatten(section(design, /^## Story abort and recovery \(Story 17\)/));
    assert.match(abortNote, /app\/story\.abortStory/);
    assert.match(abortNote, /loomcode story --abort/);
    assert.match(abortNote, /idempotent/i);
    assert.match(abortNote, /preserved/i);
    assert.match(abortNote, /activeStory: null/);
    assert.match(abortNote, /reviewRound: null/);
    assert.match(abortNote, /mutually exclusive/i);
  });

  it("documents the merge command, exact-SHA merge, cleanup, and stop after each merged story", async () => {
    const skill = await read("skills/story/SKILL.md");
    assert.match(skill, /cli\.ts"\s+merge/);
    assert.match(skill, /--merge --match-head-commit <sha>/);
    assert.match(skill, /never squashes/i);
    assert.match(skill, /repository settings must allow merge commits/i);
    assert.match(skill, /merged pull request/i);
    assert.match(skill, /merge commit/i);
    assert.match(skill, /after each merged story/i);
    assert.match(skill, /review comment/i);
    assert.match(skill, /evidence/i);

    const mergeDesign = await read("docs/design/merge.md");
    assert.match(mergeDesign, /app\/merge/);
    assert.match(mergeDesign, /app\/story-completion/);
    assert.match(mergeDesign, /--match-head-commit/);
    assert.match(mergeDesign, /--merge/);
    assert.match(mergeDesign, /never squashes/);
    assert.match(mergeDesign, /cross-repository/i);
    assert.match(mergeDesign, /not transactional/i);
    assert.match(mergeDesign, /never starts the next story automatically/i);
    assert.match(mergeDesign, /loadRecordedReviews/);
    assert.match(mergeDesign, /non-blocking/i);
  });
});

describe("story skill TDD loop", () => {
  it("requires just-in-time design before writing code for the story", async () => {
    const skill = await read("skills/story/SKILL.md");
    const design = section(skill, /^### 5\.2 Just-in-time design/);
    assert.match(design, /before writing code/i);
    assert.match(design, /docs\/design\/<module>\.md/);
    assert.match(design, /non-obvious module-level decisions/i);
    assert.match(design, /only decisions needed by the current story|do not pre-write designs/i);
  });

  it("enforces red before implementation, green, and mandatory refactor before a PR", async () => {
    const skill = await read("skills/story/SKILL.md");
    const loop = section(skill, /^### 5\.4 Red → green → mandatory refactor/);

    const red = section(loop, /^1\. \*\*Red:\*\*/);
    assert.match(red, /write a failing test for the story acceptance criteria/i);
    assert.match(red, /commit it on\s+the task branch/i);
    assert.match(red, /src\/cli\.ts" verify --red/);
    assert.match(red, /do not implement production code before red-test evidence is recorded/i);

    const green = section(loop, /^2\. \*\*Green:\*\*/);
    assert.match(green, /simplest production code that passes the tests/i);
    assert.match(green, /no speculative code for future stories/i);
    assert.match(green, /src\/cli\.ts" verify\b/);

    const refactor = section(loop, /^3\. \*\*Mandatory refactor:\*\*/);
    assert.match(refactor, /before opening a PR/i);
    assert.match(refactor, /while\s+tests are green/i);
    assert.match(refactor, /re-run `verify`/);
    assert.match(refactor, /mandatory even when no code\s+changes result/i);

    assert.match(
      loop,
      /`refactor` and planned `docs` backlog stories are exempt from red-test evidence/i,
    );
    assert.match(skill, /Never write evidence files under `\.loomcode\/` yourself/i);
    assert.doesNotMatch(skill, /src\/cli\.ts"?\s+tdd\b/);
  });

  it("handles greenfield projects by scaffolding and recording tests before red", async () => {
    const skill = await read("skills/story/SKILL.md");
    const greenfield = section(skill, /^### 5\.3 Greenfield scaffolding/);
    assert.match(greenfield, /greenfield repository with no configured checks/i);
    assert.match(greenfield, /scaffold the minimal toolchain with developer confirmation/i);
    assert.match(greenfield, /confirm the scaffold and the exact check commands/i);
    assert.match(greenfield, /src\/cli\.ts" init/);
    assert.match(greenfield, /--check "test:test=<command>"/);
    assert.match(greenfield, /do not create red-test evidence until at least one `test` check/i);
  });
});
