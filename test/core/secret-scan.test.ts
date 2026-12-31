import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SECRET_RULES } from "../../src/core/secret-rules.ts";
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

const TOKEN_CHARS = "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7cF0iL3oR6X9u";

function token(prefix: string, length: number): string {
  const chars = TOKEN_CHARS.repeat(Math.ceil(length / TOKEN_CHARS.length)).slice(0, length);
  return `${prefix}${chars}`;
}

function hex(length: number): string {
  const chars = "0123456789abcdef";
  return chars.repeat(Math.ceil(length / chars.length)).slice(0, length);
}

function letters(length: number): string {
  const chars = "aBcDeFgHiJkLmNoPqRsTuVwXyZ";
  return chars.repeat(Math.ceil(length / chars.length)).slice(0, length);
}

function nugetLine(): string {
  return ['<add key="', "ClearText", 'Password" ', 'value="', token("", 12), '" />'].join("");
}

describe("core/secret-scan basic rules", () => {
  const samples: Array<{ ruleId: string; secret: () => string; path?: string }> = [
    { ruleId: "private-key", secret: () => "-----BEGIN " + "RSA PRIVATE KEY-----" },
    { ruleId: "aws-access-token", secret: () => "AKIA" + "Q2W3E4R5T6Y7U2I3" },
    { ruleId: "gcp-api-key", secret: () => token("AIza", 35) },
    { ruleId: "azure-ad-client-secret", secret: () => "abc1Q" + ("~" + token("", 32)) },
    { ruleId: "github-pat", secret: () => token("ghp_", 36) },
    { ruleId: "github-fine-grained-pat", secret: () => token("github_pat_", 82) },
    { ruleId: "github-oauth", secret: () => token("gho_", 36) },
    { ruleId: "github-app-token", secret: () => token("ghs_", 36) },
    { ruleId: "github-refresh-token", secret: () => token("ghr_", 36) },
    { ruleId: "gitlab-pat", secret: () => token("glpat-", 20) },
    {
      ruleId: "gitlab-pat-routable",
      secret: () => ["glpat-", token("", 27), ".", token("", 9).toLowerCase()].join(""),
    },
    { ruleId: "gitlab-deploy-token", secret: () => token("gldt-", 20) },
    { ruleId: "gitlab-runner-authentication-token", secret: () => token("glrt-", 20) },
    { ruleId: "gitlab-rrt", secret: () => token("GR1348941", 20) },
    { ruleId: "gitlab-ptt", secret: () => "glptt-" + hex(40) },
    { ruleId: "slack-bot-token", secret: () => ["xoxb", "1234567890", "1234567890"].join("-") },
    {
      ruleId: "slack-app-token",
      secret: () => ["xapp-1", "ABCD1234", "123456", "abcdef"].join("-"),
    },
    {
      ruleId: "slack-user-token",
      secret: () => ["xoxp", "1234567890", "2345678901", "3456789012", token("", 30)].join("-"),
    },
    {
      ruleId: "slack-webhook-url",
      secret: () => ["hooks.slack.com", "services", token("", 45)].join("/"),
    },
    {
      ruleId: "slack-legacy-bot-token",
      secret: () => ["xoxb", "12345678", token("", 20)].join("-"),
    },
    {
      ruleId: "slack-legacy-token",
      secret: () => ["xoxo", "123", "456", "789", "deadbeef"].join("-"),
    },
    {
      ruleId: "slack-legacy-workspace-token",
      secret: () => ["xoxa", token("", 12)].join("-"),
    },
    { ruleId: "stripe-access-token", secret: () => token("sk_live_", 24) },
    { ruleId: "npm-access-token", secret: () => token("npm_", 36) },
    { ruleId: "pypi-upload-token", secret: () => token("pypi-AgEIcHlwaS5vcmc", 55) },
    { ruleId: "rubygems-api-token", secret: () => "rubygems_" + hex(48) },
    { ruleId: "anthropic-api-key", secret: () => `${token("sk-ant-api03-", 93)}AA` },
    { ruleId: "anthropic-admin-api-key", secret: () => `${token("sk-ant-admin01-", 93)}AA` },
    {
      ruleId: "openai-api-key",
      secret: () => `${token("sk-proj-", 58)}T3BlbkFJ${token("", 58)}`,
    },
    { ruleId: "huggingface-access-token", secret: () => "hf_" + letters(34) },
    { ruleId: "huggingface-organization-api-token", secret: () => "api_org_" + letters(34) },
    { ruleId: "sendgrid-api-token", secret: () => token("SG.", 66) },
    { ruleId: "twilio-api-key", secret: () => "SK" + hex(32) },
    { ruleId: "square-access-token", secret: () => token("sq0atp-", 30) },
    { ruleId: "shopify-access-token", secret: () => "shpat_" + hex(32) },
    { ruleId: "shopify-shared-secret", secret: () => "shpss_" + hex(32) },
    { ruleId: "vault-batch-token", secret: () => token("hvb.", 150) },
    { ruleId: "vault-service-token", secret: () => token("hvs.", 100) },
    {
      ruleId: "hashicorp-tf-api-token",
      secret: () => [token("", 14).toLowerCase(), "atlasv1", token("", 62).toLowerCase()].join("."),
    },
    { ruleId: "digitalocean-access-token", secret: () => "doo_v1_" + hex(64) },
    { ruleId: "digitalocean-pat", secret: () => "dop_v1_" + hex(64) },
    { ruleId: "digitalocean-refresh-token", secret: () => "dor_v1_" + hex(64) },
    { ruleId: "linear-api-key", secret: () => token("lin_api_", 40) },
    { ruleId: "notion-api-token", secret: () => token("ntn_12345678901", 35) },
    { ruleId: "perplexity-api-key", secret: () => token("pplx-", 48) },
    { ruleId: "postman-api-token", secret: () => ["PMAK", hex(24), hex(34)].join("-") },
    { ruleId: "databricks-api-token", secret: () => "dapi" + hex(32) },
    {
      ruleId: "dynatrace-api-token",
      secret: () => ["dt0c01", token("", 24).toLowerCase(), token("", 64).toLowerCase()].join("."),
    },
    { ruleId: "doppler-api-token", secret: () => ["dp", "pt", token("", 43)].join(".") },
    { ruleId: "pulumi-api-token", secret: () => "pul-" + hex(40) },
    {
      ruleId: "jwt",
      secret: () => ["ey" + token("", 20), "ey" + token("", 20), token("", 12)].join("."),
    },
    { ruleId: "nuget-config-password", secret: () => nugetLine(), path: "src/nuget.config" },
    { ruleId: "grafana-api-key", secret: () => token("eyJrIjoi", 72) },
    { ruleId: "grafana-cloud-api-token", secret: () => token("glc_", 40) },
    {
      ruleId: "grafana-service-account-token",
      secret: () => token("glsa_", 32) + "_" + hex(8),
    },
    { ruleId: "sentry-user-token", secret: () => "sntryu_" + hex(64) },
  ];

  it("has unique rule IDs and compilable rule and allowlist patterns", () => {
    const ids = SECRET_RULES.map((rule) => rule.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const rule of SECRET_RULES) {
      assert.doesNotThrow(() => new RegExp(rule.source, rule.flags), rule.id);
      if (rule.path !== undefined) {
        assert.doesNotThrow(() => new RegExp(rule.path?.source ?? "", rule.path?.flags), rule.id);
      }
      for (const pattern of [...(rule.allowRegexes ?? []), ...(rule.allowPaths ?? [])]) {
        assert.doesNotThrow(() => new RegExp(pattern.source, pattern.flags), rule.id);
      }
    }
  });

  it("detects each rule with a representative sample without echoing the secret", () => {
    const sampleIds = samples.map((sample) => sample.ruleId);
    assert.deepEqual([...sampleIds].sort(), SECRET_RULES.map((rule) => rule.id).sort());
    for (const sample of samples) {
      const secret = sample.secret();
      const path = sample.path ?? `src/${sample.ruleId}.txt`;
      const line = sample.ruleId === "nuget-config-password" ? secret : `value = ${secret}`;
      const findings = scanDiff(addedDiff(path, [line]));
      assert.ok(
        findings.some((finding) => finding.ruleId === sample.ruleId),
        `${sample.ruleId} should be detected, got ${JSON.stringify(findings)}`,
      );
      assert.equal(JSON.stringify(findings).includes(secret), false);
    }
  });

  it("detects each basic representative pattern in added lines without echoing the secret", () => {
    const basic = samples.filter((sample) => sample.ruleId !== "gitlab-pat-routable").slice(0, 11);
    for (const sample of basic) {
      const secret = sample.secret();
      const path = `src/${sample.ruleId}.txt`;
      const findings = scanDiff(addedDiff(path, [`value = ${secret}`]));
      assert.deepEqual(findings, [{ ruleId: sample.ruleId, path, line: 1 }]);
      assert.equal(JSON.stringify(findings).includes(secret), false);
    }
  });

  it("does not let placeholder allowlists hide tokens that contain placeholder words", () => {
    const falseToken = "ghp_" + "false" + TOKEN_CHARS.slice(0, 31);
    const nullToken = "ghp_" + TOKEN_CHARS.slice(0, 32) + "null";
    assert.deepEqual(scanDiff(addedDiff("src/a.txt", [`token = ${falseToken}`])), [
      { ruleId: "github-pat", path: "src/a.txt", line: 1 },
    ]);
    assert.deepEqual(scanDiff(addedDiff("src/a.txt", [`token = ${nullToken}`])), [
      { ruleId: "github-pat", path: "src/a.txt", line: 1 },
    ]);
  });

  it("allowlists exact data extensions without granting suffix or prefix bypasses", () => {
    const secret = token("ghp_", 36);
    assert.deepEqual(scanDiff(addedDiff("bin/app.dll", [`${secret}`])), []);
    assert.deepEqual(scanDiff(addedDiff("src/foo.xdll", [`${secret}`])), [
      { ruleId: "github-pat", path: "src/foo.xdll", line: 1 },
    ]);
    assert.deepEqual(scanDiff(addedDiff("src/verification-metadata.xml.ts", [`${secret}`])), [
      { ruleId: "github-pat", path: "src/verification-metadata.xml.ts", line: 1 },
    ]);
    assert.deepEqual(scanDiff(addedDiff("src/gitleaks.toml.ts", [`${secret}`])), [
      { ruleId: "github-pat", path: "src/gitleaks.toml.ts", line: 1 },
    ]);
    assert.deepEqual(scanDiff(addedDiff("src/DatabaseXrefactorlog", [`${secret}`])), [
      { ruleId: "github-pat", path: "src/DatabaseXrefactorlog", line: 1 },
    ]);
    assert.deepEqual(scanDiff(addedDiff("config/verification-metadata.xml", [`${secret}`])), []);
    assert.deepEqual(scanDiff(addedDiff("config/Database.refactorlog", [`${secret}`])), []);
  });

  it("suppresses a valid secret on a removed-only line", () => {
    const secret = "AKIA" + "Q2W3E4R5T6Y7U2I3";
    const diff = [
      "diff --git a/src/a.txt b/src/a.txt",
      "index 1111111..2222222 100644",
      "--- a/src/a.txt",
      "+++ b/src/a.txt",
      "@@ -10,2 +12,0 @@",
      `-token = ${secret}`,
      "-another line",
      "",
    ].join("\n");
    assert.deepEqual(scanDiff(diff), []);
  });

  it("reports one finding per rule and line when a line repeats a secret", () => {
    const secret = token("ghp_", 36);
    assert.deepEqual(scanDiff(addedDiff("src/a.txt", [`first = ${secret} second = ${secret}`])), [
      { ruleId: "github-pat", path: "src/a.txt", line: 1 },
    ]);
  });

  it("reports the added-line number in a hunk and ignores removed lines", () => {
    const secret = token("ghp_", 36);
    const diff = [
      "diff --git a/src/a.txt b/src/a.txt",
      "index 1111111..2222222 100644",
      "--- a/src/a.txt",
      "+++ b/src/a.txt",
      "@@ -10,2 +12,3 @@",
      "-removed " + token("AKIA", 16),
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
    const secret = token("ghp_", 36);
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
      { path: "src/a.txt", line: 14, text: "added two" },
    ]);
  });

  it("handles quoted paths, spaces, binary notices and missing-newline markers", () => {
    const secret = token("ghp_", 36);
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

  it("decodes Git C-style escapes and non-BMP characters in quoted paths", () => {
    const secret = token("ghp_", 36);
    const emoji = String.fromCodePoint(0x1f600);
    const diff = [
      '+++ "b/escapes\\a\\b\\f\\v.txt"',
      "@@ -0,0 +1 @@",
      `+${secret}`,
      `diff --git "a/emoji-${emoji}.txt" "b/emoji-${emoji}.txt"`,
      `+++ "b/emoji-${emoji}.txt"`,
      "@@ -0,0 +1 @@",
      `+${secret}`,
      "",
    ].join("\n");
    assert.deepEqual(parseAddedLines(diff), [
      { path: "escapes\u0007\u0008\u000c\u000b.txt", line: 1, text: secret },
      { path: `emoji-${emoji}.txt`, line: 1, text: secret },
    ]);
  });
});
