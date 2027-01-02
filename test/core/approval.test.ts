import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  APPROVAL_BUNDLE_PATHS,
  APPROVAL_FILE,
  APPROVAL_TARGETS,
  createApprovalRecord,
  deriveApprovalState,
  hashApprovalTarget,
  isApprovalBundlePath,
  parseApprovalRecord,
  serializeApprovalRecord,
  validatePendingApprovalPaths,
  type ApprovalContents,
  type ApprovalRecord,
  type ApprovalTarget,
} from "../../src/core/approval.ts";
import { hashConfig } from "../../src/core/config.ts";
import { sha256Hex, sha256NormalizedHex } from "../../src/core/hash.ts";

const CONTENTS: Record<ApprovalTarget, string> = {
  "docs/requirements.md": "# Requirements\n",
  "docs/architecture.md": "# Architecture\n",
  "loomcode.config.json": '{"checks":[]}\n',
};

const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function recordFor(contents: Record<ApprovalTarget, string> = CONTENTS): ApprovalRecord {
  return createApprovalRecord(contents);
}

function contentsOf(overrides: Partial<ApprovalContents> = {}): ApprovalContents {
  return { ...CONTENTS, ...overrides };
}

function expectInvalid(text: string, pattern: RegExp): void {
  const parsed = parseApprovalRecord(text);
  assert.equal(parsed.ok, false);
  if (parsed.ok) return;
  assert.match(parsed.error, pattern);
}

describe("core/approval", () => {
  it("names the tracked approval file and the three approved targets", () => {
    assert.equal(APPROVAL_FILE, "loomcode.approvals.json");
    assert.deepEqual(
      [...APPROVAL_TARGETS],
      ["docs/requirements.md", "docs/architecture.md", "loomcode.config.json"],
    );
    assert.equal((APPROVAL_TARGETS as readonly string[]).includes("docs/backlog.md"), false);
  });

  it("defines the planning/init allowlist and validates pending approval branch paths", () => {
    assert.deepEqual(
      [...APPROVAL_BUNDLE_PATHS],
      [
        "docs/requirements.md",
        "docs/architecture.md",
        "docs/backlog.md",
        "loomcode.config.json",
        ".gitignore",
        ".claude/settings.json",
      ],
    );
    for (const path of APPROVAL_BUNDLE_PATHS) {
      assert.equal(isApprovalBundlePath(path), true, path);
    }
    for (const path of [
      APPROVAL_FILE,
      "notes.txt",
      "nested/docs/requirements.md",
      ".claude/settings.local.json",
      "docs/requirements.md ",
      "docs/REQUIREMENTS.md",
    ]) {
      assert.equal(isApprovalBundlePath(path), false, path);
    }

    assert.deepEqual(validatePendingApprovalPaths([]), { ok: false, reason: "empty" });
    assert.deepEqual(validatePendingApprovalPaths([APPROVAL_FILE]), { ok: true });
    assert.deepEqual(validatePendingApprovalPaths(["docs/backlog.md"]), { ok: true });
    assert.deepEqual(
      validatePendingApprovalPaths([
        APPROVAL_FILE,
        "docs/requirements.md",
        "loomcode.config.json",
        ".gitignore",
        ".claude/settings.json",
      ]),
      { ok: true },
    );
    assert.deepEqual(
      validatePendingApprovalPaths([
        "docs/backlog.md",
        "evil.txt",
        "nested/secret.txt",
        "evil.txt",
        `${APPROVAL_FILE} `,
      ]),
      {
        ok: false,
        reason: "outside",
        paths: ["evil.txt", `${APPROVAL_FILE} `, "nested/secret.txt"],
      },
    );
  });

  it("hashes content with lowercase SHA-256 hex", () => {
    assert.equal(sha256Hex(""), EMPTY_SHA256);
    assert.equal(
      sha256Hex("abc"),
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.equal(sha256NormalizedHex("a\r\nb\r\n"), sha256Hex("a\nb\n"));
    assert.equal(
      hashConfig(CONTENTS["loomcode.config.json"]),
      sha256Hex(CONTENTS["loomcode.config.json"]),
    );
    assert.equal(
      hashApprovalTarget("loomcode.config.json", CONTENTS["loomcode.config.json"]),
      hashConfig(CONTENTS["loomcode.config.json"]),
    );
    assert.equal(
      hashApprovalTarget("docs/requirements.md", CONTENTS["docs/requirements.md"]),
      sha256Hex(CONTENTS["docs/requirements.md"]),
    );
  });

  it("normalizes CRLF line endings across approval targets and config", () => {
    const record = recordFor();
    const crlfContents: Record<ApprovalTarget, string> = {
      "docs/requirements.md": "# Requirements\r\n",
      "docs/architecture.md": "# Architecture\r\n",
      "loomcode.config.json": '{"checks":[]}\r\n',
    };
    const crlfRecord = createApprovalRecord(crlfContents);
    for (const target of APPROVAL_TARGETS) {
      assert.equal(crlfRecord.files[target], record.files[target], target);
    }
    assert.equal(deriveApprovalState(record, crlfContents).status, "approved");
    assert.equal(
      hashConfig(crlfContents["loomcode.config.json"]),
      hashConfig(CONTENTS["loomcode.config.json"]),
    );
  });

  it("creates and canonical-serializes an approval record", () => {
    const record = recordFor();
    assert.equal(record.schemaVersion, 1);
    for (const target of APPROVAL_TARGETS) {
      assert.equal(record.files[target], hashApprovalTarget(target, CONTENTS[target]));
    }

    const text = serializeApprovalRecord(record);
    assert.equal(text.endsWith("\n"), true);
    assert.equal(
      text,
      [
        "{",
        '  "schemaVersion": 1,',
        '  "files": {',
        `    "docs/requirements.md": "${record.files["docs/requirements.md"]}",`,
        `    "docs/architecture.md": "${record.files["docs/architecture.md"]}",`,
        `    "loomcode.config.json": "${record.files["loomcode.config.json"]}"`,
        "  }",
        "}",
        "",
      ].join("\n"),
    );

    const parsed = parseApprovalRecord(text);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(parsed.record, record);
  });

  it("rejects malformed or schema-violating approval records", () => {
    const valid = recordFor();
    const withFiles = (files: unknown): string => JSON.stringify({ schemaVersion: 1, files });
    const files = { ...valid.files };

    expectInvalid("not json", /invalid json/i);
    expectInvalid("[]", /json object/i);
    expectInvalid(JSON.stringify({ schemaVersion: 1 }), /files/i);
    expectInvalid(JSON.stringify({ schemaVersion: 2, files }), /schemaVersion/i);
    expectInvalid(JSON.stringify({ schemaVersion: "1", files }), /schemaVersion/i);
    expectInvalid(JSON.stringify({ schemaVersion: 1, files, extra: true }), /unknown/i);
    expectInvalid(withFiles([]), /files/i);
    expectInvalid(withFiles(null), /files/i);
    expectInvalid(withFiles({}), /missing/i);

    const extraFile = { ...files, "docs/extra.md": EMPTY_SHA256 };
    expectInvalid(withFiles(extraFile), /unknown/i);

    const legacyFile = { ...files, "docs/backlog.md": EMPTY_SHA256 };
    expectInvalid(withFiles(legacyFile), /unknown path\(s\): docs\/backlog\.md/i);

    const missingFile = { ...files };
    delete (missingFile as Record<string, string>)["loomcode.config.json"];
    expectInvalid(withFiles(missingFile), /missing path\(s\): loomcode\.config\.json/i);

    expectInvalid(withFiles({ ...files, "docs/requirements.md": "abc" }), /sha-256/i);
    expectInvalid(withFiles({ ...files, "docs/requirements.md": "A".repeat(64) }), /sha-256/i);
    expectInvalid(withFiles({ ...files, "docs/requirements.md": 42 }), /sha-256/i);
  });

  it("derives draft, approved, and stale states from content hashes", () => {
    const draft = deriveApprovalState(null, contentsOf());
    assert.equal(draft.status, "draft");
    assert.deepEqual(draft.drifted, []);
    assert.equal(draft.files.length, APPROVAL_TARGETS.length);
    for (const file of draft.files) {
      assert.equal(file.recordedHash, null);
      assert.equal(file.matches, false);
      assert.equal(file.currentHash, hashApprovalTarget(file.path, CONTENTS[file.path]));
    }

    const record = recordFor();
    const approved = deriveApprovalState(record, contentsOf());
    assert.equal(approved.status, "approved");
    assert.deepEqual(approved.drifted, []);
    for (const file of approved.files) {
      assert.equal(file.recordedHash, record.files[file.path]);
      assert.equal(file.currentHash, record.files[file.path]);
      assert.equal(file.matches, true);
    }

    const changed = deriveApprovalState(
      record,
      contentsOf({ "docs/architecture.md": "# Architecture changed\n" }),
    );
    assert.equal(changed.status, "stale");
    assert.deepEqual(changed.drifted, ["docs/architecture.md"]);
    assert.equal(
      changed.files.find((file) => file.path === "docs/architecture.md")?.matches,
      false,
    );

    const multiple = deriveApprovalState(
      record,
      contentsOf({
        "loomcode.config.json": '{"checks": [], "coverageTarget": 80}\n',
        "docs/requirements.md": "# Changed\n",
      }),
    );
    assert.equal(multiple.status, "stale");
    assert.deepEqual(multiple.drifted, ["docs/requirements.md", "loomcode.config.json"]);

    const missing = deriveApprovalState(record, contentsOf({ "docs/architecture.md": null }));
    assert.equal(missing.status, "stale");
    assert.deepEqual(missing.drifted, ["docs/architecture.md"]);
    assert.equal(
      missing.files.find((file) => file.path === "docs/architecture.md")?.currentHash,
      null,
    );
  });

  it("replaces recorded hashes when a changed file is re-approved", () => {
    const changedContents: Record<ApprovalTarget, string> = {
      ...CONTENTS,
      "docs/requirements.md": "# Requirements v2\n",
    };
    const changed = contentsOf(changedContents);
    const original = recordFor();
    const updated = recordFor(changedContents);
    assert.notEqual(updated.files["docs/requirements.md"], original.files["docs/requirements.md"]);
    assert.equal(deriveApprovalState(updated, changed).status, "approved");
    assert.equal(deriveApprovalState(original, changed).status, "stale");
  });
});
