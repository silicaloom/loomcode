import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createDefaultConfig,
  parseConfig,
  serializeConfig,
  type ParseConfigResult,
} from "../../src/core/config.ts";

function expectInvalid(result: ParseConfigResult, pattern: RegExp): void {
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.match(result.error, pattern);
}

const validConfig = {
  checks: [],
  coverageTarget: 90,
  secretScan: true,
  versionFiles: [],
  initialVersion: "v0.1.0",
};

describe("core/config", () => {
  it("creates fresh default config values", () => {
    const first = createDefaultConfig();
    const second = createDefaultConfig();
    first.checks.push("changed");
    first.versionFiles.push("package.json");
    assert.deepEqual(first, {
      ...validConfig,
      checks: ["changed"],
      versionFiles: ["package.json"],
    });
    assert.deepEqual(second, validConfig);
  });

  it("serializes with canonical key order and trailing newline", () => {
    assert.equal(
      serializeConfig(validConfig),
      [
        "{",
        '  "checks": [],',
        '  "coverageTarget": 90,',
        '  "secretScan": true,',
        '  "versionFiles": [],',
        '  "initialVersion": "v0.1.0"',
        "}",
        "",
      ].join("\n"),
    );
  });

  it("round-trips a parsed config through canonical serialization", () => {
    const text = JSON.stringify({
      initialVersion: "v1.2.3",
      versionFiles: ["package.json", "Cargo.toml"],
      secretScan: false,
      coverageTarget: 85,
      checks: [{ name: "test", kind: "test", command: "cargo test" }],
    });
    const parsed = parseConfig(text);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.config, {
      checks: [{ name: "test", kind: "test", command: "cargo test" }],
      coverageTarget: 85,
      secretScan: false,
      versionFiles: ["package.json", "Cargo.toml"],
      initialVersion: "v1.2.3",
    });
    const roundTrip = parseConfig(serializeConfig(parsed.config));
    assert.equal(roundTrip.ok, true);
    if (!roundTrip.ok) return;
    assert.deepEqual(roundTrip.config, parsed.config);
  });

  it("rejects malformed JSON on parse", () => {
    expectInvalid(parseConfig("{ not json"), /JSON/i);
  });

  it("rejects non-object roots", () => {
    for (const text of ["null", "[]", '"text"', "42"]) {
      expectInvalid(parseConfig(text), /object/i);
    }
  });

  it("rejects missing fields", () => {
    for (const field of Object.keys(validConfig)) {
      const copy: Record<string, unknown> = { ...validConfig };
      delete copy[field];
      expectInvalid(parseConfig(JSON.stringify(copy)), new RegExp(field));
    }
  });

  it("rejects unknown fields", () => {
    expectInvalid(parseConfig(JSON.stringify({ ...validConfig, typpo: true })), /unknown.*typpo/i);
  });

  it("rejects invalid field values", () => {
    const invalidCases: Array<[Record<string, unknown>, RegExp]> = [
      [{ ...validConfig, checks: {} }, /checks/],
      [{ ...validConfig, coverageTarget: "90" }, /coverageTarget/],
      [{ ...validConfig, coverageTarget: -1 }, /coverageTarget/],
      [{ ...validConfig, coverageTarget: 101 }, /coverageTarget/],
      [{ ...validConfig, secretScan: "true" }, /secretScan/],
      [{ ...validConfig, versionFiles: "package.json" }, /versionFiles/],
      [{ ...validConfig, versionFiles: [1] }, /versionFiles/],
      [{ ...validConfig, initialVersion: "1.0.0" }, /initialVersion/],
      [{ ...validConfig, initialVersion: "v1.0" }, /initialVersion/],
      [{ ...validConfig, initialVersion: "v1.0.0-beta.1" }, /initialVersion/],
    ];
    for (const [value, pattern] of invalidCases) {
      expectInvalid(parseConfig(JSON.stringify(value)), pattern);
    }
  });

  it("accepts boundary coverage targets and numeric semver parts", () => {
    for (const config of [
      { ...validConfig, coverageTarget: 0 },
      { ...validConfig, coverageTarget: 100 },
      { ...validConfig, initialVersion: "v10.20.30" },
    ]) {
      assert.equal(parseConfig(JSON.stringify(config)).ok, true);
    }
  });
});
