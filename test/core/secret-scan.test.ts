import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseAddedLines, scanDiff } from "../../src/core/secret-scan.ts";

function addedDiff(path: string, lines: string[], start = 1): string {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +${start},${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    "",
  ].join("\n");
}

describe("core/secret-scan basic rules", () => {
  const samples: Array<{ ruleId: string; secret: () => string }> = [
    { ruleId: "private-key", secret: () => "-----BEGIN " + "RSA PRIVATE KEY-----" },
    { ruleId: "aws-access-token", secret: () => "AKIA" + "Q".repeat(16) },
    { ruleId: "github-pat", secret: () => "ghp_" + "a".repeat(36) },
    { ruleId: "github-fine-grained-pat", secret: () => "github_pat_" + "a".repeat(82) },
    { ruleId: "gitlab-pat", secret: () => "glpat-" + "a".repeat(20) },
    { ruleId: "slack-bot-token", secret: () => "xoxb-" + "1234567890-1234567890" },
    { ruleId: "stripe-access-token", secret: () => "sk_live_" + "a".repeat(24) },
    { ruleId: "gcp-api-key", secret: () => "AIza" + "a".repeat(35) },
    { ruleId: "npm-access-token", secret: () => "npm_" + "a".repeat(36) },
    { ruleId: "anthropic-api-key", secret: () => "sk-ant-api03-" + "a".repeat(93) + "AA" },
    {
      ruleId: "openai-api-key",
      secret: () => "sk-proj-" + "a".repeat(60) + "T3BlbkFJ" + "b".repeat(60),
    },
  ];

  it("detects each basic pattern in added lines without echoing the secret", () => {
    for (const sample of samples) {
      const secret = sample.secret();
      const path = `src/${sample.ruleId}.txt`;
      const findings = scanDiff(addedDiff(path, [`value = ${secret}`]));
      assert.deepEqual(findings, [{ ruleId: sample.ruleId, path, line: 1 }]);
      assert.equal(JSON.stringify(findings).includes(secret), false);
    }
  });

  it("reports the added-line number in a hunk and ignores removed lines", () => {
    const secret = "ghp_" + "b".repeat(36);
    const diff = [
      "diff --git a/src/a.txt b/src/a.txt",
      "index 1111111..2222222 100644",
      "--- a/src/a.txt",
      "+++ b/src/a.txt",
      "@@ -10,2 +12,3 @@",
      "-removed " + "AKIA" + "R".repeat(16),
      "+clean line",
      `+token = ${secret}`,
      "+another clean line",
      "",
    ].join("\n");
    assert.deepEqual(scanDiff(diff), [{ ruleId: "github-pat", path: "src/a.txt", line: 13 }]);
  });

  it("returns no findings for a clean diff and empty diff", () => {
    assert.deepEqual(scanDiff(""), []);
    assert.deepEqual(scanDiff(addedDiff("src/clean.txt", ["const x = 1;", "hello world"])), []);
  });

  it("does not match low-information placeholders or example values", () => {
    const example = "AKIA" + "IOSFODNN7EXAMPLE";
    assert.deepEqual(scanDiff(addedDiff("src/example.txt", [`aws = ${example}`])), []);
    const repeated = "ghp_" + "a".repeat(36);
    assert.deepEqual(scanDiff(addedDiff("src/placeholder.txt", [`token = ${repeated}`])), []);
    const short = "ghp_" + "a".repeat(10);
    assert.deepEqual(scanDiff(addedDiff("src/short.txt", [`token = ${short}`])), []);
  });

  it("skips allowlisted paths such as lockfiles and images", () => {
    const secret = "ghp_" + "c".repeat(36);
    for (const path of [
      "package-lock.json",
      "node_modules/pkg/index.js",
      "pnpm-lock.yaml",
      "assets/logo.png",
      "docs/gitleaks.toml",
    ]) {
      assert.deepEqual(scanDiff(addedDiff(path, [`token = ${secret}`])), [], path);
    }
  });

  it("parses added lines with paths, numbers, and no context lines", () => {
    const diff = [
      "diff --git a/src/a.txt b/src/a.txt",
      "--- a/src/a.txt",
      "+++ b/src/a.txt",
      "@@ -10,2 +12,3 @@",
      "-removed",
      "+added one",
      "+++ not a header inside a hunk",
      "+added two",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    assert.deepEqual(parseAddedLines(diff), [
      { path: "src/a.txt", line: 12, text: "added one" },
      { path: "src/a.txt", line: 13, text: "++ not a header inside a hunk" },
    ]);
  });

  it("handles quoted paths, spaces, binary notices and missing-newline markers", () => {
    const secret = "ghp_" + "d".repeat(36);
    const diff = [
      'diff --git "a/tab\\tname.txt" "b/tab\\tname.txt"',
      '+++ "b/tab\\tname.txt"',
      "@@ -0,0 +1 @@",
      `+${secret}`,
      "diff --git a/with space.txt b/with space.txt",
      "--- /dev/null",
      "+++ b/with space.txt\t",
      "@@ -0,0 +1,2 @@",
      "+ok",
      "\\ No newline at end of file",
      `+${secret}`,
      "Binary files a/img.bin and b/img.bin differ",
      "",
    ].join("\n");
    assert.deepEqual(scanDiff(diff), [
      { ruleId: "github-pat", path: "tab\tname.txt", line: 1 },
      { ruleId: "github-pat", path: "with space.txt", line: 2 },
    ]);
  });
});
