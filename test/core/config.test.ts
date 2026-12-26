import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultConfig,
  parseConfig,
  serializeConfig,
} from "../../src/core/config/index.ts";

function validConfigObject(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    coverageTarget: 90,
    secretScan: true,
    checks: [],
    versionFiles: [],
    initialVersion: "v0.1.0",
  };
}

function configWithout(key: string): Record<string, unknown> {
  const config = validConfigObject();
  delete config[key];
  return config;
}

describe("core/config", () => {
  it("provides documented defaults", () => {
    assert.deepEqual(defaultConfig(), {
      schemaVersion: 1,
      coverageTarget: 90,
      secretScan: true,
      checks: [],
      versionFiles: [],
      initialVersion: "v0.1.0",
    });
  });

  it("round-trips defaults through serialization and parsing", () => {
    const raw = serializeConfig(defaultConfig());
    assert.ok(raw.endsWith("\n"));
    assert.deepEqual(JSON.parse(raw), defaultConfig());

    const parsed = parseConfig(raw);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.config, defaultConfig());
    }
  });

  it("defaults omitted optional versionFiles to an empty list", () => {
    const parsed = parseConfig(JSON.stringify(configWithout("versionFiles")));
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.config.versionFiles, []);
    }
  });

  it("accepts configured coverage target, secret scan switch and version files", () => {
    const parsed = parseConfig(
      JSON.stringify({
        schemaVersion: 1,
        coverageTarget: 85,
        secretScan: false,
        checks: [],
        versionFiles: ["package.json", "VERSION"],
        initialVersion: "v1.2.3",
      }),
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.config, {
        schemaVersion: 1,
        coverageTarget: 85,
        secretScan: false,
        checks: [],
        versionFiles: ["package.json", "VERSION"],
        initialVersion: "v1.2.3",
      });
    }
  });

  it("accepts configured coverage target boundaries 0 and 100", () => {
    for (const coverageTarget of [0, 100]) {
      const parsed = parseConfig(
        JSON.stringify({ ...validConfigObject(), coverageTarget }),
      );
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(parsed.config.coverageTarget, coverageTarget);
      }
    }
  });

  it("accepts configured checks with supported kinds", () => {
    const checks = [
      { name: "test", kind: "test", command: "npm test" },
      { name: "lint", kind: "lint", command: "eslint ." },
      { name: "format", kind: "format", command: "prettier --check ." },
      { name: "typecheck", kind: "typecheck", command: "tsc --noEmit" },
      { name: "coverage", kind: "coverage", command: "npm run coverage" },
    ];
    const parsed = parseConfig(
      JSON.stringify({ ...validConfigObject(), checks }),
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.config.checks, checks);
    }
  });

  const invalidCases: readonly { label: string; raw: string }[] = [
    { label: "empty input", raw: "" },
    { label: "invalid JSON", raw: "{not json" },
    { label: "array root", raw: "[]" },
    { label: "null root", raw: "null" },
    {
      label: "missing schemaVersion",
      raw: JSON.stringify(configWithout("schemaVersion")),
    },
    {
      label: "unsupported schemaVersion",
      raw: JSON.stringify({ ...validConfigObject(), schemaVersion: 2 }),
    },
    {
      label: "string schemaVersion",
      raw: JSON.stringify({ ...validConfigObject(), schemaVersion: "1" }),
    },
    {
      label: "missing coverageTarget",
      raw: JSON.stringify(configWithout("coverageTarget")),
    },
    {
      label: "string coverageTarget",
      raw: JSON.stringify({ ...validConfigObject(), coverageTarget: "90" }),
    },
    {
      label: "negative coverageTarget",
      raw: JSON.stringify({ ...validConfigObject(), coverageTarget: -1 }),
    },
    {
      label: "coverageTarget above 100",
      raw: JSON.stringify({ ...validConfigObject(), coverageTarget: 101 }),
    },
    {
      label: "missing secretScan",
      raw: JSON.stringify(configWithout("secretScan")),
    },
    {
      label: "string secretScan",
      raw: JSON.stringify({ ...validConfigObject(), secretScan: "true" }),
    },
    { label: "missing checks", raw: JSON.stringify(configWithout("checks")) },
    {
      label: "non-array checks",
      raw: JSON.stringify({ ...validConfigObject(), checks: {} }),
    },
    {
      label: "non-object check entry",
      raw: JSON.stringify({ ...validConfigObject(), checks: ["npm test"] }),
    },
    {
      label: "missing check name",
      raw: JSON.stringify({
        ...validConfigObject(),
        checks: [{ kind: "test", command: "npm test" }],
      }),
    },
    {
      label: "blank check name",
      raw: JSON.stringify({
        ...validConfigObject(),
        checks: [{ name: "   ", kind: "test", command: "npm test" }],
      }),
    },
    {
      label: "unsupported check kind",
      raw: JSON.stringify({
        ...validConfigObject(),
        checks: [{ name: "test", kind: "unit", command: "npm test" }],
      }),
    },
    {
      label: "blank check command",
      raw: JSON.stringify({
        ...validConfigObject(),
        checks: [{ name: "test", kind: "test", command: "  " }],
      }),
    },
    {
      label: "unknown field in check entry",
      raw: JSON.stringify({
        ...validConfigObject(),
        checks: [
          { name: "test", kind: "test", command: "npm test", extra: true },
        ],
      }),
    },
    {
      label: "non-array versionFiles",
      raw: JSON.stringify({
        ...validConfigObject(),
        versionFiles: "package.json",
      }),
    },
    {
      label: "null versionFiles",
      raw: JSON.stringify({
        ...validConfigObject(),
        versionFiles: null,
      }),
    },
    {
      label: "non-string versionFiles entry",
      raw: JSON.stringify({ ...validConfigObject(), versionFiles: [1] }),
    },
    {
      label: "empty string versionFiles entry",
      raw: JSON.stringify({ ...validConfigObject(), versionFiles: [""] }),
    },
    {
      label: "whitespace-only versionFiles entry",
      raw: JSON.stringify({ ...validConfigObject(), versionFiles: ["   "] }),
    },
    {
      label: "missing initialVersion",
      raw: JSON.stringify(configWithout("initialVersion")),
    },
    {
      label: "non-string initialVersion",
      raw: JSON.stringify({ ...validConfigObject(), initialVersion: 1 }),
    },
    {
      label: "invalid initialVersion format",
      raw: JSON.stringify({ ...validConfigObject(), initialVersion: "0.1.0" }),
    },
    {
      label: "unknown top-level field",
      raw: JSON.stringify({ ...validConfigObject(), extra: true }),
    },
  ];

  for (const { label, raw } of invalidCases) {
    it(`rejects ${label}`, () => {
      const parsed = parseConfig(raw);
      assert.equal(parsed.ok, false);
      if (!parsed.ok) {
        assert.ok(parsed.error.length > 0);
      }
    });
  }
});
