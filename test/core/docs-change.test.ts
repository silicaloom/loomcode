import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  approvalLockedDocsTouched,
  docsPullRequestTitle,
  isDocsBranchName,
  isDocsOnlyPath,
  renderDocsPullRequestBody,
  validateDocsOnlyChange,
} from "../../src/core/docs-change.ts";

describe("core/docs-change", () => {
  it("accepts Markdown under docs/ at any depth plus root README.md and .claude/CLAUDE.md", () => {
    for (const path of [
      "docs/a.md",
      "docs/design/docs-change.md",
      "docs/a/b/c.md",
      "README.md",
      ".claude/CLAUDE.md",
    ]) {
      assert.equal(isDocsOnlyPath(path), true, `${path} should be allowed`);
    }
  });

  it("rejects non-doc paths, executable Markdown, and malformed paths", () => {
    for (const path of [
      "",
      "/docs/a.md",
      "docs\\a.md",
      "docs//a.md",
      "docs/./a.md",
      "docs/../README.md",
      "docs/a/../b.md",
      "docs/",
      "docs/a/",
      "docs/.md",
      "docs/a.MD",
      "docs/a.md.bak",
      "docs/a.txt",
      "docs/a.md\n",
      "docs/a\u0000b.md",
      "sub/README.md",
      "README.md.bak",
      "readme.md",
      ".claude/other.md",
      "CLAUDE.md",
      "commands/review.md",
      "skills/story/SKILL.md",
      "agents/reviewer.md",
      "src/app.ts",
    ]) {
      assert.equal(isDocsOnlyPath(path), false, `${JSON.stringify(path)} should be rejected`);
    }
  });

  it("validates, deduplicates, and sorts docs-only path lists", () => {
    const valid = validateDocsOnlyChange([
      "docs/z.md",
      "README.md",
      ".claude/CLAUDE.md",
      "docs/a.md",
      "README.md",
    ]);
    assert.deepEqual(valid, {
      ok: true,
      paths: [".claude/CLAUDE.md", "README.md", "docs/a.md", "docs/z.md"],
    });

    const empty = validateDocsOnlyChange([]);
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.match(empty.error, /no changed files/i);
  });

  it("explains executable Markdown, other rejected paths, and escapes control characters", () => {
    const executable = validateDocsOnlyChange([
      "docs/a.md",
      "commands/review.md",
      "skills/story/SKILL.md",
      "agents/reviewer.md",
    ]);
    assert.equal(executable.ok, false);
    if (!executable.ok) {
      assert.match(executable.error, /executable or prompt Markdown/i);
      assert.ok(executable.error.includes("commands/review.md"));
      assert.ok(executable.error.includes("skills/story/SKILL.md"));
      assert.ok(executable.error.includes("agents/reviewer.md"));
    }

    const mixed = validateDocsOnlyChange(["docs/a.md", "src/app.ts", "agents/x.md"]);
    assert.equal(mixed.ok, false);
    if (!mixed.ok) {
      assert.match(mixed.error, /executable or prompt Markdown/i);
      assert.match(mixed.error, /src\/app\.ts/);
      assert.match(mixed.error, /agents\/x\.md/);
      assert.match(mixed.error, /docs\/.*README\.md|\.claude\/CLAUDE\.md/);
    }

    const controls = validateDocsOnlyChange(["docs/evil\nwith newline.md"]);
    assert.equal(controls.ok, false);
    if (!controls.ok) {
      assert.equal(controls.error.includes("\n"), false);
      assert.ok(controls.error.includes("docs/evil\\nwith newline.md"));
    }
  });

  it("detects touched approval-locked planning documents", () => {
    assert.deepEqual(
      approvalLockedDocsTouched([
        "docs/backlog.md",
        "docs/design/pr.md",
        "docs/requirements.md",
        "docs/backlog.md",
      ]),
      ["docs/backlog.md", "docs/requirements.md"],
    );
    assert.deepEqual(approvalLockedDocsTouched(["README.md", "docs/design/push.md"]), []);
  });

  it("recognizes only docs/* branch names", () => {
    for (const branch of ["docs/update-docs", "docs/fix", "docs/v1.2", "docs/a_b", "docs/A1"]) {
      assert.equal(isDocsBranchName(branch), true, `${branch} should be a docs branch`);
    }
    for (const branch of [
      "",
      "docs",
      "docs/",
      "docs//x",
      "docs/../x",
      "docs/.",
      "docs/..",
      "docs/.hidden",
      "docs/a/b",
      "docs/a b",
      "docs/a\n",
      "task/10-docs-only-pr-flow",
    ]) {
      assert.equal(isDocsBranchName(branch), false, `${JSON.stringify(branch)} should be rejected`);
    }
  });

  it("renders a deterministic title from the docs branch name", () => {
    assert.equal(docsPullRequestTitle("docs/update-docs"), "Docs: update docs");
    assert.equal(docsPullRequestTitle("docs/fix_readme--typo"), "Docs: fix readme typo");
    assert.equal(docsPullRequestTitle("docs/pr-2-notes"), "Docs: pr 2 notes");
    assert.throws(() => docsPullRequestTitle("task/10-docs-only-pr-flow"), /Invalid docs branch/);
  });

  it("renders a deterministic body without approval impact for ordinary docs", () => {
    const body = renderDocsPullRequestBody(["README.md", "docs/design/guide.md"]);
    assert.equal(body, renderDocsPullRequestBody(["README.md", "docs/design/guide.md"]));
    assert.ok(body.endsWith("\n"));
    assert.ok(body.includes("## Summary"));
    assert.match(body, /developer merges this pull request/i);
    assert.ok(body.includes("## Changed files"));
    assert.ok(body.includes("- `README.md`"));
    assert.ok(body.includes("- `docs/design/guide.md`"));
    assert.ok(body.indexOf("README.md") < body.indexOf("docs/design/guide.md"));
    assert.equal(body.includes("## Approval impact"), false);
    assert.equal(body.includes("/loomcode:approve"), false);
  });

  it("includes approval impact only when planning docs are touched", () => {
    const body = renderDocsPullRequestBody([
      "docs/design/guide.md",
      "docs/requirements.md",
      "docs/backlog.md",
    ]);
    assert.ok(body.includes("## Approval impact"));
    assert.ok(body.includes("- `docs/backlog.md`"));
    assert.ok(body.includes("- `docs/requirements.md`"));
    assert.match(body, /stale/i);
    assert.ok(body.includes("/loomcode:approve"));
    assert.equal(
      body,
      renderDocsPullRequestBody([
        "docs/backlog.md",
        "docs/requirements.md",
        "docs/design/guide.md",
      ]),
    );
  });

  it("renders paths with backticks safely and rejects invalid paths", () => {
    const body = renderDocsPullRequestBody(["docs/code`span.md"]);
    assert.ok(body.includes("- ``docs/code`span.md``"));
    assert.throws(() => renderDocsPullRequestBody(["src/app.ts"]), /docs-only|Rejected/i);
    assert.throws(() => renderDocsPullRequestBody([]), /no changed files/i);
  });
});
