import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateTaskProtectedDiff,
  isLoomCodeConfigPath,
  isProtectedTaskPath,
  normalizeRepoPath,
} from "../../src/core/protected-paths.ts";

const EMPTY_CHECKS_CONFIG = `${JSON.stringify(
  {
    checks: [],
    coverageTarget: 90,
    secretScan: true,
    versionFiles: [],
    initialVersion: "v0.1.0",
  },
  null,
  2,
)}\n`;

const GREENFIELD_CONFIG = `${JSON.stringify(
  {
    checks: [
      { name: "test", kind: "test", command: "npm test" },
      { name: "lint", kind: "lint", command: "npm run lint" },
    ],
    coverageTarget: 90,
    secretScan: true,
    versionFiles: [],
    initialVersion: "v0.1.0",
  },
  null,
  2,
)}\n`;

function config(overrides: Record<string, unknown> = {}): string {
  return `${JSON.stringify(
    {
      checks: [
        { name: "test", kind: "test", command: "npm test" },
        { name: "lint", kind: "lint", command: "npm run lint" },
      ],
      coverageTarget: 90,
      secretScan: true,
      versionFiles: [],
      initialVersion: "v0.1.0",
      ...overrides,
    },
    null,
    2,
  )}\n`;
}

const PROTECTED_PATHS = [
  "docs/backlog.md",
  "docs/requirements.md",
  "docs/architecture.md",
  "loomcode.approvals.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".loomcode/state.json",
  ".loomcode/evidence/12/review/round-1/packet.md",
] as const;

describe("core/protected-paths", () => {
  it("normalizes separators, redundant slashes, leading ./ or /, and case", () => {
    assert.equal(normalizeRepoPath("src/app/review.ts"), "src/app/review.ts");
    assert.equal(normalizeRepoPath("./docs//backlog.md"), "docs/backlog.md");
    assert.equal(normalizeRepoPath("docs\\backlog.md"), "docs/backlog.md");
    assert.equal(normalizeRepoPath("/Docs/Backlog.md"), "docs/backlog.md");
    assert.equal(normalizeRepoPath("docs/../loomcode.config.json"), null);
    assert.equal(normalizeRepoPath(".."), null);
    assert.equal(normalizeRepoPath(""), null);
    assert.equal(normalizeRepoPath("./"), null);
  });

  it("treats ordinary project paths as unprotected", () => {
    for (const path of [
      "src/app/review.ts",
      "test/app/pr.test.ts",
      "README.md",
      "docs/design/review.md",
      ".claude/other.json",
      ".loomcode-notes.md",
    ]) {
      assert.equal(isProtectedTaskPath(path), false, path);
      assert.equal(isLoomCodeConfigPath(path), false, path);
    }
  });

  it("matches every protected path case-insensitively with normalized separators", () => {
    for (const path of [...PROTECTED_PATHS, ".loomcode", "loomcode.config.json"]) {
      assert.equal(isProtectedTaskPath(path), true, path);
    }
    for (const path of [...PROTECTED_PATHS, ".loomcode"]) {
      const variant = `./${path.toUpperCase().replaceAll("/", "\\")}`;
      assert.equal(isProtectedTaskPath(variant), true, variant);
      const result = evaluateTaskProtectedDiff({
        changedPaths: [variant],
        baseConfigText: EMPTY_CHECKS_CONFIG,
        headConfigText: GREENFIELD_CONFIG,
      });
      assert.equal(result.ok, false, variant);
      if (!result.ok) {
        assert.match(result.error, /protected path/i, variant);
      }
    }
    const configVariant = evaluateTaskProtectedDiff({
      changedPaths: [".\\LOOMCODE.CONFIG.JSON"],
      baseConfigText: EMPTY_CHECKS_CONFIG,
      headConfigText: GREENFIELD_CONFIG,
    });
    assert.equal(configVariant.ok, false);
    if (!configVariant.ok) {
      assert.match(configVariant.error, /LOOMCODE\.CONFIG\.JSON/i);
    }
    assert.equal(isLoomCodeConfigPath("Loomcode.Config.json"), true);
    assert.equal(isLoomCodeConfigPath("loomcode.config.json"), true);
    assert.equal(isLoomCodeConfigPath("config/loomcode.config.json"), false);
  });

  it("allows diffs that touch no protected path", () => {
    const result = evaluateTaskProtectedDiff({
      changedPaths: ["src/core/protected-paths.ts", "test/core/protected-paths.test.ts"],
      baseConfigText: null,
      headConfigText: null,
    });
    assert.deepEqual(result, { ok: true });
  });

  it("rejects every protected file and the .loomcode directory", () => {
    const cases: Array<[string, RegExp]> = [
      ["docs/backlog.md", /docs\/backlog\.md/],
      ["docs/requirements.md", /docs\/requirements\.md/],
      ["docs/architecture.md", /docs\/architecture\.md/],
      ["loomcode.approvals.json", /loomcode\.approvals\.json/],
      [".claude/settings.json", /\.claude\/settings\.json/],
      [".claude/settings.local.json", /\.claude\/settings\.local\.json/],
      [".loomcode", /\.loomcode/],
      [".loomcode/state.json", /\.loomcode\/state\.json/],
      [".loomcode/evidence/12/review/round-1/packet.md", /\.loomcode\/evidence/],
      ["Docs\\Backlog.MD", /Docs\\Backlog\.MD/],
      [".CLAUDE\\Settings.LOCAL.json", /\.CLAUDE\\Settings\.LOCAL\.json/],
    ];
    for (const [path, pattern] of cases) {
      const result = evaluateTaskProtectedDiff({
        changedPaths: ["src/app/pr.ts", path],
        baseConfigText: EMPTY_CHECKS_CONFIG,
        headConfigText: GREENFIELD_CONFIG,
      });
      assert.equal(result.ok, false, path);
      if (!result.ok) {
        assert.match(result.error, /protected path/i, path);
        assert.match(result.error, pattern, path);
      }
    }
  });

  it("fails closed on invalid changed paths", () => {
    for (const path of ["docs/../loomcode.config.json", "../outside.txt", "a//../b"]) {
      const result = evaluateTaskProtectedDiff({
        changedPaths: [path],
        baseConfigText: null,
        headConfigText: null,
      });
      assert.equal(result.ok, false, path);
      if (!result.ok) {
        assert.match(result.error, /invalid changed path/i, path);
      }
    }
  });

  it("permits only the greenfield checks transition from [] to a valid non-empty list", () => {
    const prettyDifferentBase = `${JSON.stringify(
      {
        checks: [],
        coverageTarget: 90,
        secretScan: true,
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      4,
    )}`;
    const result = evaluateTaskProtectedDiff({
      changedPaths: ["loomcode.config.json", "src/scripts.ts"],
      baseConfigText: prettyDifferentBase,
      headConfigText: GREENFIELD_CONFIG,
    });
    assert.deepEqual(result, { ok: true });
  });

  it("rejects loomcode.config.json changes outside the greenfield exception", () => {
    const cases: Array<[string, string | null, string | null, RegExp]> = [
      ["base already has checks", GREENFIELD_CONFIG, config(), /checks/i],
      ["base config missing", null, GREENFIELD_CONFIG, /missing at the release base/i],
      ["head config missing", EMPTY_CHECKS_CONFIG, null, /missing at the story branch head/i],
      ["base config invalid", "{not json", GREENFIELD_CONFIG, /invalid at the release base/i],
      [
        "head config invalid",
        EMPTY_CHECKS_CONFIG,
        "{not json",
        /invalid at the story branch head/i,
      ],
      ["checks stay empty", EMPTY_CHECKS_CONFIG, EMPTY_CHECKS_CONFIG, /non-empty|checks/i],
      [
        "coverageTarget changed",
        EMPTY_CHECKS_CONFIG,
        config({ coverageTarget: 80 }),
        /coverageTarget/,
      ],
      ["secretScan changed", EMPTY_CHECKS_CONFIG, config({ secretScan: false }), /secretScan/],
      [
        "versionFiles changed",
        EMPTY_CHECKS_CONFIG,
        config({ versionFiles: ["a.txt"] }),
        /versionFiles/,
      ],
      [
        "initialVersion changed",
        EMPTY_CHECKS_CONFIG,
        config({ initialVersion: "v0.2.0" }),
        /initialVersion/,
      ],
      [
        "invalid check list",
        EMPTY_CHECKS_CONFIG,
        config({
          checks: [{ name: "lint", kind: "lint", command: "npm run lint" }],
        }),
        /test check/i,
      ],
      [
        "duplicate check name",
        EMPTY_CHECKS_CONFIG,
        config({
          checks: [
            { name: "test", kind: "test", command: "npm test" },
            { name: "test", kind: "lint", command: "npm run lint" },
          ],
        }),
        /duplicate check name/i,
      ],
    ];
    for (const [label, baseConfigText, headConfigText, pattern] of cases) {
      const result = evaluateTaskProtectedDiff({
        changedPaths: ["loomcode.config.json"],
        baseConfigText,
        headConfigText,
      });
      assert.equal(result.ok, false, label);
      if (!result.ok) {
        assert.match(result.error, pattern, `${label}: ${result.error}`);
      }
    }
  });

  it("rejects a config path variant because the exact config content cannot be proven", () => {
    const result = evaluateTaskProtectedDiff({
      changedPaths: ["Loomcode.Config.json"],
      baseConfigText: EMPTY_CHECKS_CONFIG,
      headConfigText: GREENFIELD_CONFIG,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /Loomcode\.Config\.json/);
    }
  });
});
