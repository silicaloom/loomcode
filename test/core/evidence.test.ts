import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Check } from "../../src/core/config.ts";
import {
  isVerificationPassed,
  parseRedTestEvidence,
  parseVerificationEvidence,
  serializeRedTestEvidence,
  serializeVerificationEvidence,
  validateRedTestEvidence,
  validateVerificationEvidence,
  type RedTestEvidence,
  type VerificationEvidence,
} from "../../src/core/evidence.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const CONFIG_HASH = "0123456789abcdef".repeat(4);
const OTHER_HASH = "fedcba9876543210".repeat(4);
const STDOUT_DIGEST = "abc123".repeat(10) + "abcd";
const STDERR_DIGEST = "def456".repeat(10) + "def4";
const RECORDED_AT = "2026-12-29T08:00:00.000Z";

const CHECKS: Check[] = [
  { name: "test", kind: "test", command: "npm test" },
  { name: "lint", kind: "lint", command: "npm run lint" },
];

function evidence(overrides: Partial<VerificationEvidence> = {}): VerificationEvidence {
  return {
    schemaVersion: 1,
    storyId: 6,
    commit: COMMIT,
    configHash: CONFIG_HASH,
    recordedAt: RECORDED_AT,
    checks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 0,
        stdoutDigest: STDOUT_DIGEST,
        stderrDigest: STDERR_DIGEST,
      },
      {
        name: "lint",
        kind: "lint",
        command: "npm run lint",
        exitCode: 0,
        stdoutDigest: STDOUT_DIGEST,
        stderrDigest: STDERR_DIGEST,
      },
    ],
    ...overrides,
  };
}

function rawEvidence(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(evidence())) as Record<string, unknown>;
}

function parseMutation(
  mutate: (raw: Record<string, unknown>) => void,
): ReturnType<typeof parseVerificationEvidence> {
  const raw = rawEvidence();
  mutate(raw);
  return parseVerificationEvidence(JSON.stringify(raw));
}

function checkMutation(
  mutate: (check: Record<string, unknown>) => void,
): ReturnType<typeof parseVerificationEvidence> {
  return parseMutation((raw) => {
    mutate(rawCheckEntry(raw, 0));
  });
}

function rawCheckEntry(raw: Record<string, unknown>, index: number): Record<string, unknown> {
  return (raw.checks as Record<string, unknown>[])[index] as Record<string, unknown>;
}

function expected(
  overrides: Partial<{ storyId: number; commit: string; configHash: string; checks: Check[] }> = {},
) {
  return {
    storyId: overrides.storyId ?? 6,
    commit: overrides.commit ?? COMMIT,
    configHash: overrides.configHash ?? CONFIG_HASH,
    checks: overrides.checks ?? CHECKS,
  };
}

describe("core/evidence verification records", () => {
  it("serializes canonically with a trailing newline and parses round-trips", () => {
    const text = serializeVerificationEvidence(evidence());
    assert.equal(
      text,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          storyId: 6,
          commit: COMMIT,
          configHash: CONFIG_HASH,
          recordedAt: RECORDED_AT,
          checks: [
            {
              name: "test",
              kind: "test",
              command: "npm test",
              exitCode: 0,
              stdoutDigest: STDOUT_DIGEST,
              stderrDigest: STDERR_DIGEST,
            },
            {
              name: "lint",
              kind: "lint",
              command: "npm run lint",
              exitCode: 0,
              stdoutDigest: STDOUT_DIGEST,
              stderrDigest: STDERR_DIGEST,
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    const parsed = parseVerificationEvidence(text);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.evidence, evidence());
    assert.equal(serializeVerificationEvidence(parsed.evidence), text);
  });

  it("accepts null exit codes for signal-terminated checks", () => {
    const raw = rawEvidence();
    rawCheckEntry(raw, 0).exitCode = null;
    const parsed = parseVerificationEvidence(JSON.stringify(raw));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.evidence.checks[0]?.exitCode, null);
  });

  it("rejects malformed envelopes and unsupported versions", () => {
    assert.equal(parseVerificationEvidence("{").ok, false);
    assert.equal(parseVerificationEvidence("[]").ok, false);
    assert.equal(parseVerificationEvidence("null").ok, false);

    const cases: Array<[string, (raw: Record<string, unknown>) => void, RegExp]> = [
      ["unknown top-level field", (raw) => (raw.extra = true), /unknown field.*extra/i],
      ["missing commit", (raw) => delete raw.commit, /missing field.*commit/i],
      ["schema version 2", (raw) => (raw.schemaVersion = 2), /schemaVersion/],
      ["zero story id", (raw) => (raw.storyId = 0), /storyId/],
      ["non-integer story id", (raw) => (raw.storyId = 1.5), /storyId/],
      ["string story id", (raw) => (raw.storyId = "6"), /storyId/],
      ["uppercase commit", (raw) => (raw.commit = COMMIT.toUpperCase()), /commit/],
      ["short commit", (raw) => (raw.commit = "1".repeat(39)), /commit/],
      ["non-hex commit", (raw) => (raw.commit = "g".repeat(40)), /commit/],
      [
        "uppercase config hash",
        (raw) => (raw.configHash = CONFIG_HASH.toUpperCase()),
        /configHash/,
      ],
      ["short config hash", (raw) => (raw.configHash = "2".repeat(63)), /configHash/],
      ["non-UTC timestamp", (raw) => (raw.recordedAt = "2026-12-29T08:00:00+00:00"), /recordedAt/],
      ["date-only timestamp", (raw) => (raw.recordedAt = "2026-12-29"), /recordedAt/],
      ["impossible timestamp", (raw) => (raw.recordedAt = "2026-13-45T99:00:00Z"), /recordedAt/],
      ["non-string timestamp", (raw) => (raw.recordedAt = 123), /recordedAt/],
      ["empty checks", (raw) => (raw.checks = []), /checks/i],
      ["non-array checks", (raw) => (raw.checks = {}), /checks/i],
      ["non-object check", (raw) => ((raw.checks as unknown[])[0] = "test"), /checks\[0\]/],
    ];
    for (const [label, mutate, pattern] of cases) {
      const parsed = parseMutation(mutate);
      assert.equal(parsed.ok, false, `${label} should be rejected`);
      if (parsed.ok) continue;
      assert.match(parsed.error, pattern, `${label}: ${parsed.error}`);
    }
  });

  it("rejects malformed check results", () => {
    const cases: Array<[string, (check: Record<string, unknown>) => void, RegExp]> = [
      ["unknown field", (check) => (check.extra = 1), /checks\[0\].*unknown field/i],
      ["missing command", (check) => delete check.command, /checks\[0\].*missing field.*command/i],
      ["empty name", (check) => (check.name = "  "), /checks\[0\].*name/],
      [
        "control characters in name",
        (check) => (check.name = "test\n## Verification evidence"),
        /checks\[0\].*control characters/,
      ],
      ["invalid kind", (check) => (check.kind = "deploy"), /checks\[0\].*kind/],
      ["non-test kind", (check) => (check.kind = "manual"), /checks\[0\].*kind/],
      ["empty command", (check) => (check.command = ""), /checks\[0\].*command/],
      ["string exit code", (check) => (check.exitCode = "0"), /checks\[0\].*exitCode/],
      ["fractional exit code", (check) => (check.exitCode = 1.5), /checks\[0\].*exitCode/],
      ["negative exit code", (check) => (check.exitCode = -1), /checks\[0\].*exitCode/],
      ["oversized exit code", (check) => (check.exitCode = 256), /checks\[0\].*exitCode/],
      [
        "uppercase stdout digest",
        (check) => (check.stdoutDigest = STDOUT_DIGEST.toUpperCase()),
        /checks\[0\].*stdoutDigest/,
      ],
      [
        "short stderr digest",
        (check) => (check.stderrDigest = STDERR_DIGEST.slice(0, 63)),
        /checks\[0\].*stderrDigest/,
      ],
    ];
    for (const [label, mutate, pattern] of cases) {
      const parsed = checkMutation(mutate);
      assert.equal(parsed.ok, false, `${label} should be rejected`);
      if (parsed.ok) continue;
      assert.match(parsed.error, pattern, `${label}: ${parsed.error}`);
    }

    const duplicate = parseMutation((raw) => {
      rawCheckEntry(raw, 1).name = "test";
    });
    assert.equal(duplicate.ok, false);
    if (!duplicate.ok) {
      assert.match(duplicate.error, /duplicate check name.*test/i);
    }
  });

  it("derives pass state only when every check exited with zero", () => {
    assert.equal(isVerificationPassed(evidence()), true);
    const failed = evidence();
    failed.checks[1] = {
      ...(failed.checks[1] as VerificationEvidence["checks"][number]),
      exitCode: 2,
    };
    assert.equal(isVerificationPassed(failed), false);
    const signalled = evidence();
    signalled.checks[0] = {
      ...(signalled.checks[0] as VerificationEvidence["checks"][number]),
      exitCode: null,
    };
    assert.equal(isVerificationPassed(signalled), false);
  });

  it("validates evidence against the expected commit, config hash, and checks", () => {
    assert.deepEqual(validateVerificationEvidence(evidence(), expected()), { ok: true });

    const cases: Array<[string, VerificationEvidence, Parameters<typeof expected>[0], string]> = [
      ["story mismatch", evidence(), { storyId: 7 }, "story-mismatch"],
      ["commit mismatch", evidence(), { commit: OTHER_COMMIT }, "commit-mismatch"],
      ["config mismatch", evidence(), { configHash: OTHER_HASH }, "config-mismatch"],
      [
        "check command mismatch",
        evidence(),
        { checks: [{ name: "test", kind: "test", command: "npm run test" }, CHECKS[1] as Check] },
        "checks-mismatch",
      ],
      [
        "check kind mismatch",
        evidence(),
        { checks: [{ name: "test", kind: "lint", command: "npm test" }, CHECKS[1] as Check] },
        "checks-mismatch",
      ],
      [
        "check name mismatch",
        evidence(),
        { checks: [{ name: "unit", kind: "test", command: "npm test" }, CHECKS[1] as Check] },
        "checks-mismatch",
      ],
      [
        "reordered checks",
        evidence(),
        { checks: [CHECKS[1] as Check, CHECKS[0] as Check] },
        "checks-mismatch",
      ],
      ["missing configured check", evidence(), { checks: [CHECKS[0] as Check] }, "checks-mismatch"],
      [
        "extra configured check",
        evidence(),
        {
          checks: [
            CHECKS[0] as Check,
            CHECKS[1] as Check,
            { name: "format", kind: "format", command: "npm run format" },
          ],
        },
        "checks-mismatch",
      ],
    ];

    for (const [label, value, expectedInput, reason] of cases) {
      const result = validateVerificationEvidence(value, expected(expectedInput));
      assert.equal(result.ok, false, `${label} should fail validation`);
      if (result.ok) continue;
      assert.equal(result.reason, reason, `${label}: ${result.message}`);
      assert.ok(result.message.length > 0);
    }

    const failed = evidence();
    failed.checks[0] = {
      ...(failed.checks[0] as VerificationEvidence["checks"][number]),
      exitCode: 1,
    };
    const failedResult = validateVerificationEvidence(failed, expected());
    assert.equal(failedResult.ok, false);
    if (!failedResult.ok) {
      assert.equal(failedResult.reason, "failed-checks");
      assert.match(failedResult.message, /test/);
    }

    const signalled = evidence();
    signalled.checks[1] = {
      ...(signalled.checks[1] as VerificationEvidence["checks"][number]),
      exitCode: null,
    };
    const signalledResult = validateVerificationEvidence(signalled, expected());
    assert.equal(signalledResult.ok, false);
    if (!signalledResult.ok) {
      assert.equal(signalledResult.reason, "failed-checks");
      assert.match(signalledResult.message, /lint \(terminated by signal\)/);
      assert.doesNotMatch(signalledResult.message, /exit null/);
    }
  });

  it("reports commit, config, and checks mismatches before failed checks", () => {
    const failed = evidence({ commit: OTHER_COMMIT });
    failed.checks[0] = {
      ...(failed.checks[0] as VerificationEvidence["checks"][number]),
      exitCode: 1,
    };
    const commitResult = validateVerificationEvidence(failed, expected());
    assert.equal(commitResult.ok, false);
    if (!commitResult.ok) {
      assert.equal(commitResult.reason, "commit-mismatch");
    }

    const configResult = validateVerificationEvidence(
      failed,
      expected({ commit: OTHER_COMMIT, configHash: OTHER_HASH }),
    );
    assert.equal(configResult.ok, false);
    if (!configResult.ok) {
      assert.equal(configResult.reason, "config-mismatch");
    }

    const checksResult = validateVerificationEvidence(
      evidence({ commit: OTHER_COMMIT, configHash: OTHER_HASH }),
      expected({ commit: OTHER_COMMIT, configHash: OTHER_HASH, checks: [CHECKS[0] as Check] }),
    );
    assert.equal(checksResult.ok, false);
    if (!checksResult.ok) {
      assert.equal(checksResult.reason, "checks-mismatch");
    }
  });
});

const RED_COMMIT = "89abcdef0123456789abcdef0123456789abcdef";

function redEvidence(overrides: Partial<RedTestEvidence> = {}): RedTestEvidence {
  return {
    schemaVersion: 1,
    storyId: 7,
    commit: RED_COMMIT,
    configHash: CONFIG_HASH,
    recordedAt: RECORDED_AT,
    failedChecks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 1,
        stdoutDigest: STDOUT_DIGEST,
        stderrDigest: STDERR_DIGEST,
      },
    ],
    ...overrides,
  };
}

function rawRedEvidence(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(redEvidence())) as Record<string, unknown>;
}

function parseRedMutation(
  mutate: (raw: Record<string, unknown>) => void,
): ReturnType<typeof parseRedTestEvidence> {
  const raw = rawRedEvidence();
  mutate(raw);
  return parseRedTestEvidence(JSON.stringify(raw));
}

function redExpected(
  overrides: Partial<{
    storyId: number;
    configHash: string;
    checks: Check[];
    redCommitIsAncestor: boolean;
  }> = {},
) {
  return {
    storyId: overrides.storyId ?? 7,
    configHash: overrides.configHash ?? CONFIG_HASH,
    checks: overrides.checks ?? CHECKS,
    redCommitIsAncestor: overrides.redCommitIsAncestor ?? true,
  };
}

describe("core/evidence red-test records", () => {
  it("serializes canonically with a trailing newline and parses round-trips", () => {
    const text = serializeRedTestEvidence(redEvidence());
    assert.equal(
      text,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          storyId: 7,
          commit: RED_COMMIT,
          configHash: CONFIG_HASH,
          recordedAt: RECORDED_AT,
          failedChecks: [
            {
              name: "test",
              kind: "test",
              command: "npm test",
              exitCode: 1,
              stdoutDigest: STDOUT_DIGEST,
              stderrDigest: STDERR_DIGEST,
            },
          ],
        },
        null,
        2,
      )}\n`,
    );

    const parsed = parseRedTestEvidence(text);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.evidence, redEvidence());
    assert.equal(serializeRedTestEvidence(parsed.evidence), text);
  });

  it("accepts signal-terminated failed checks", () => {
    const raw = rawRedEvidence();
    (raw.failedChecks as Record<string, unknown>[])[0]!.exitCode = null;
    const parsed = parseRedTestEvidence(JSON.stringify(raw));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.evidence.failedChecks[0]?.exitCode, null);
  });

  it("rejects malformed red-test envelopes and check results", () => {
    assert.equal(parseRedTestEvidence("{").ok, false);
    assert.equal(parseRedTestEvidence("[]").ok, false);

    const cases: Array<[string, (raw: Record<string, unknown>) => void, RegExp]> = [
      ["unknown field", (raw) => (raw.extra = true), /unknown field.*extra/i],
      ["missing commit", (raw) => delete raw.commit, /missing field.*commit/i],
      ["schema version 2", (raw) => (raw.schemaVersion = 2), /schemaVersion/],
      ["zero story id", (raw) => (raw.storyId = 0), /storyId/],
      [
        "uppercase config hash",
        (raw) => (raw.configHash = CONFIG_HASH.toUpperCase()),
        /configHash/,
      ],
      ["non-UTC timestamp", (raw) => (raw.recordedAt = "2026-12-29T08:00:00+00:00"), /recordedAt/],
      ["empty failed checks", (raw) => (raw.failedChecks = []), /failedChecks/i],
      ["non-array failed checks", (raw) => (raw.failedChecks = {}), /failedChecks/i],
      [
        "non-object check",
        (raw) => ((raw.failedChecks as unknown[])[0] = "test"),
        /failedChecks\[0\]/,
      ],
      [
        "duplicate failed check name",
        (raw) => {
          const checks = raw.failedChecks as Record<string, unknown>[];
          checks.push({ ...checks[0] });
        },
        /duplicate check name/i,
      ],
      [
        "passing check recorded as failed",
        (raw) => ((raw.failedChecks as Record<string, unknown>[])[0]!.exitCode = 0),
        /failedChecks\[0\].*fail|exit/i,
      ],
    ];
    for (const [label, mutate, pattern] of cases) {
      const parsed = parseRedMutation(mutate);
      assert.equal(parsed.ok, false, `${label} should be rejected`);
      if (parsed.ok) continue;
      assert.match(parsed.error, pattern, `${label}: ${parsed.error}`);
    }
  });

  it("validates red-test evidence against story, config, ancestry, and configured checks", () => {
    assert.deepEqual(validateRedTestEvidence(redEvidence(), redExpected()), { ok: true });

    const cases: Array<
      [
        string,
        RedTestEvidence,
        Parameters<typeof redExpected>[0],
        "story-mismatch" | "config-mismatch" | "red-not-ancestor" | "checks-mismatch",
      ]
    > = [
      ["story mismatch", redEvidence(), { storyId: 8 }, "story-mismatch"],
      ["config mismatch", redEvidence(), { configHash: OTHER_HASH }, "config-mismatch"],
      [
        "red commit not ancestor",
        redEvidence(),
        { redCommitIsAncestor: false },
        "red-not-ancestor",
      ],
      [
        "failing check no longer configured",
        redEvidence(),
        {
          checks: [
            { name: "test", kind: "test", command: "npm run test:new" },
            { name: "lint", kind: "lint", command: "npm run lint" },
          ],
        },
        "checks-mismatch",
      ],
      [
        "failing check removed from config",
        redEvidence(),
        {
          checks: [{ name: "lint", kind: "lint", command: "npm run lint" }],
        },
        "checks-mismatch",
      ],
    ];
    for (const [label, value, expectedInput, reason] of cases) {
      const result = validateRedTestEvidence(value, redExpected(expectedInput));
      assert.equal(result.ok, false, `${label} should fail validation`);
      if (result.ok) continue;
      assert.equal(result.reason, reason, `${label}: ${result.message}`);
      assert.ok(result.message.length > 0);
    }
  });

  it("reports story, config, and ancestry mismatches before check mismatches", () => {
    const notAncestor = validateRedTestEvidence(
      redEvidence({ configHash: OTHER_HASH }),
      redExpected({ redCommitIsAncestor: false }),
    );
    assert.equal(notAncestor.ok, false);
    if (!notAncestor.ok) {
      assert.equal(notAncestor.reason, "config-mismatch");
    }
  });
});
