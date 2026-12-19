import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";

import { loadCoreModule, repoRoot } from "../helpers/fixtures.ts";

interface ChangelogModule {
  collectReleaseNotes(repoRoot: string): Array<{ version: string; notes: string }>;
  renderChangelog(entries: ReadonlyArray<{ version: string; notes: string }>): string;
}

const rootFiles = [
  "package.json",
  "tsconfig.json",
  "eslint.config.js",
  ".prettierrc.json",
  ".gitignore",
  ".prettierignore",
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "AGENTS.md",
  "docs/idea.md",
  "docs/development.md",
  "docs/setup.md",
  "docs/workflow.md",
  "docs/troubleshooting.md",
  ".loom/config.json",
  "scripts/changelog.mjs",
  "test/smoke/baseline.test.ts",
];

const requiredAgentLinks = [
  "docs/idea.md",
  ".loom/config.json",
  ".loom/requirements/requirements.md",
  ".loom/architecture/architecture.md",
  ".loom/design/design.md",
  ".loom/releases/v0.1.0/plan.md",
  ".loom/releases/v0.1.0/backlog.md",
  "docs/development.md",
  "docs/setup.md",
  "docs/workflow.md",
  "docs/troubleshooting.md",
];

function read(relativePath: string): string {
  return readFileSync(resolve(repoRoot, relativePath), "utf8");
}

function extractLocalLinks(markdown: string): string[] {
  const links: string[] = [];
  const pattern = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const match of markdown.matchAll(pattern)) {
    const target = match[1].trim().split(/\s+/)[0];
    if (target.startsWith("http://") || target.startsWith("https://") || target.startsWith("#")) {
      continue;
    }
    links.push(target.split("#")[0]);
  }
  return links;
}

test("required root, docs, and workflow files exist", () => {
  for (const relativePath of rootFiles) {
    assert.ok(existsSync(resolve(repoRoot, relativePath)), `missing ${relativePath}`);
  }
});

test("LICENSE contains the MIT license text", () => {
  const license = read("LICENSE");
  assert.match(license, /MIT License/);
  assert.match(license, /Copyright \(c\) \d{4}/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
});

test("README provides overview, usage, and links to docs and .loom sources of truth", () => {
  const readme = read("README.md");
  assert.match(readme, /LoomCode/i);
  assert.match(readme, /npm install/);
  assert.match(readme, /npm run verify/);
  assert.match(readme, /docs\/idea\.md/);
  assert.match(readme, /docs\/development\.md/);
  assert.match(readme, /docs\/setup\.md/);
  assert.match(readme, /docs\/workflow\.md/);
  assert.match(readme, /docs\/troubleshooting\.md/);
  for (const link of extractLocalLinks(readme)) {
    assert.ok(existsSync(resolve(repoRoot, link)), `README link does not resolve: ${link}`);
  }
});

test("AGENTS.md links to required sources and documents verification and conventions", () => {
  const agents = read("AGENTS.md");
  for (const required of requiredAgentLinks) {
    assert.ok(agents.includes(`(${required})`), `AGENTS.md must link to ${required}`);
  }
  for (const link of extractLocalLinks(agents)) {
    assert.ok(existsSync(resolve(repoRoot, link)), `AGENTS.md link does not resolve: ${link}`);
  }
  assert.match(agents, /npm run verify/);
  assert.match(agents, /format/);
  assert.match(agents, /lint/);
  assert.match(agents, /typecheck/);
  assert.match(agents, /convention/i);
});

test("docs files link to .loom sources of truth and all local links resolve", () => {
  const docs = [
    "docs/development.md",
    "docs/setup.md",
    "docs/workflow.md",
    "docs/troubleshooting.md",
  ];
  for (const docPath of docs) {
    const content = read(docPath);
    const links = extractLocalLinks(content);
    assert.ok(
      links.some((link) => link.startsWith("../.loom/")),
      `${docPath} must link to .loom source-of-truth artifacts`,
    );
    for (const link of links) {
      const target = resolve(dirname(resolve(repoRoot, docPath)), link);
      assert.ok(existsSync(target), `${docPath} link does not resolve: ${link}`);
    }
  }
});

test("setup docs cover key lifecycle, auth precedence, and worktree root", () => {
  const setup = read("docs/setup.md");
  for (const topic of [/provision/i, /rotation/i, /backup/i, /keychain/i, /worktree/i]) {
    assert.match(setup, topic);
  }
  const tokenIndex = setup.indexOf("GITHUB_TOKEN");
  const integrationIndex = setup.indexOf("OpenCode GitHub integration");
  const ghIndex = setup.indexOf("gh` CLI");
  assert.ok(tokenIndex >= 0, "GITHUB_TOKEN precedence must be documented");
  assert.ok(
    integrationIndex > tokenIndex,
    "OpenCode integration fallback must follow GITHUB_TOKEN",
  );
  assert.ok(ghIndex > integrationIndex, "gh CLI fallback must follow integration credential");
  assert.match(setup, /~\/\.local\/share\/opencode\/loomcode\/worktrees/);
});

test("workflow docs map commands to artifacts and describe status and resume", () => {
  const workflow = read("docs/workflow.md");
  const commands = [
    "/loom-init",
    "/loom-requirements",
    "/loom-architecture",
    "/loom-plan",
    "/loom-task",
    "/loom-review",
    "/loom-release",
    "/loom-sync",
    "/loom-change",
    "/loom-bug",
    "/loom-status",
    "/loom-resume",
    "/loom-approve",
    "/loom-accept",
  ];
  for (const command of commands) {
    assert.ok(workflow.includes(command), `docs/workflow.md must document ${command}`);
  }
  assert.match(workflow, /\.loom\//);
  assert.match(workflow, /status/i);
  assert.match(workflow, /resume/i);
  assert.match(workflow, /\bcompleted\b/i);
  assert.match(workflow, /\bblocked\b/i);
  assert.match(workflow, /\bstale\b/i);
});

test("troubleshooting docs cover resume, stale locks, and failed verification, review, and merge recovery", () => {
  const troubleshooting = read("docs/troubleshooting.md");
  assert.match(troubleshooting, /resume/i);
  assert.match(troubleshooting, /stale lock/i);
  assert.match(troubleshooting, /verification/i);
  assert.match(troubleshooting, /review/i);
  assert.match(troubleshooting, /merge/i);
  assert.match(troubleshooting, /recover/i);
});

test("development docs cover local setup, verification commands, testing strategy, and contribution flow", () => {
  const development = read("docs/development.md");
  for (const command of [
    "npm run verify",
    "npm run format",
    "npm run lint",
    "npm run typecheck",
    "npm run unit",
    "npm run e2e",
    "npm run coverage",
    "npm run smoke",
    "npm run changelog",
  ]) {
    assert.ok(development.includes(command), `docs/development.md must document ${command}`);
  }
  assert.match(development, /\/loom-task/);
  assert.match(development, /\/loom-review/);
  assert.match(development, /test/);
  assert.match(development, /contribution/i);
});

test("human docs do not duplicate workflow source-of-truth content", () => {
  const humanDocs = [
    "README.md",
    "AGENTS.md",
    "docs/development.md",
    "docs/setup.md",
    "docs/workflow.md",
    "docs/troubleshooting.md",
  ];
  const sourceArtifacts = [
    ".loom/requirements/requirements.md",
    ".loom/architecture/architecture.md",
    ".loom/design/design.md",
    ".loom/releases/v0.1.0/plan.md",
    ".loom/releases/v0.1.0/backlog.md",
  ];
  const sourceLines = new Set<string>();
  for (const artifact of sourceArtifacts) {
    for (const line of read(artifact).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length >= 60) {
        sourceLines.add(trimmed);
      }
    }
  }
  for (const docPath of humanDocs) {
    const content = read(docPath);
    assert.doesNotMatch(content, /^### FR-\d+/m, `${docPath} duplicates requirement headings`);
    assert.doesNotMatch(content, /^## Functional Requirements$/m);
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length >= 60) {
        assert.ok(
          !sourceLines.has(trimmed),
          `${docPath} duplicates workflow content line: ${trimmed.slice(0, 70)}...`,
        );
      }
    }
  }
});

test("CHANGELOG.md matches deterministic aggregation of release notes", async () => {
  const mod = await loadCoreModule<ChangelogModule>("src/core/changelog.ts");
  const expected = mod.renderChangelog(mod.collectReleaseNotes(repoRoot));
  assert.equal(read("CHANGELOG.md"), expected);
});
