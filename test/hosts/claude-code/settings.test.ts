import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CLAUDE_SETTINGS_PATH,
  DEFAULT_CLAUDE_ASK_RULES,
  ensureClaudeSettings,
  mergeClaudeSettings,
  shouldSkipClaudeSettings,
} from "../../../src/hosts/claude-code/settings.ts";
import { InMemoryFs } from "../../helpers/memory-deps.ts";

const ROOT = "/repo";
const CLAUDE_DIR_PATH = `${ROOT}/.claude`;
const SETTINGS_PATH = `${ROOT}/.claude/settings.json`;

const EXPECTED_RULES = [
  "Bash(node *src/cli.ts*approve*)",
  "Bash(node *src/cli.ts*release*)",
  "Bash(git push*)",
  "Bash(gh pr merge*)",
];

function parseSettings(fs: InMemoryFs): unknown {
  const content = fs.file(SETTINGS_PATH);
  assert.notEqual(content, undefined, "expected settings file to exist");
  return JSON.parse(content as string);
}

describe("Claude settings host helper", () => {
  it("exposes the four default ask rules in order", () => {
    assert.deepEqual([...DEFAULT_CLAUDE_ASK_RULES], EXPECTED_RULES);
    assert.equal(CLAUDE_SETTINGS_PATH, ".claude/settings.json");
  });

  it("creates .claude/settings.json with the four default rules", async () => {
    const fs = new InMemoryFs();
    const result = await ensureClaudeSettings(fs, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.status, "created");
    assert.equal(result.path, ".claude/settings.json");
    assert.deepEqual(result.addedRules, EXPECTED_RULES);
    assert.equal(fs.dirs.has(CLAUDE_DIR_PATH), true);
    assert.deepEqual(parseSettings(fs), { permissions: { ask: EXPECTED_RULES } });
    assert.deepEqual(fs.writeLog, [SETTINGS_PATH]);
  });

  it("preserves existing fields and rules and appends only missing defaults", async () => {
    const fs = new InMemoryFs();
    const existing = {
      model: "opus",
      permissions: {
        allow: ["Bash(ls)"],
        deny: ["Bash(rm)"],
        ask: ["Bash(git push*)", "Bash(custom*)"],
      },
    };
    fs.seedFile(SETTINGS_PATH, `${JSON.stringify(existing, null, 2)}\n`);
    const result = await ensureClaudeSettings(fs, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.status, "updated");
    assert.deepEqual(result.addedRules, [
      "Bash(node *src/cli.ts*approve*)",
      "Bash(node *src/cli.ts*release*)",
      "Bash(gh pr merge*)",
    ]);
    assert.deepEqual(parseSettings(fs), {
      model: "opus",
      permissions: {
        allow: ["Bash(ls)"],
        deny: ["Bash(rm)"],
        ask: [
          "Bash(git push*)",
          "Bash(custom*)",
          "Bash(node *src/cli.ts*approve*)",
          "Bash(node *src/cli.ts*release*)",
          "Bash(gh pr merge*)",
        ],
      },
    });
  });

  it("does not duplicate defaults already present and keeps existing duplicates", async () => {
    const merged = mergeClaudeSettings(
      JSON.stringify({
        permissions: { ask: ["Bash(git push*)", "Bash(git push*)", "Bash(mine*)"] },
      }),
    );
    assert.equal(merged.ok, true);
    if (!merged.ok) return;
    assert.equal(merged.changed, true);
    assert.deepEqual(merged.addedRules, [
      "Bash(node *src/cli.ts*approve*)",
      "Bash(node *src/cli.ts*release*)",
      "Bash(gh pr merge*)",
    ]);
    assert.deepEqual(JSON.parse(merged.content), {
      permissions: {
        ask: [
          "Bash(git push*)",
          "Bash(git push*)",
          "Bash(mine*)",
          "Bash(node *src/cli.ts*approve*)",
          "Bash(node *src/cli.ts*release*)",
          "Bash(gh pr merge*)",
        ],
      },
    });
  });

  it("preserves bytes and writes nothing when all defaults already exist", async () => {
    const fs = new InMemoryFs();
    const original = `{
    "permissions": {
        "ask": [
            "Bash(node *src/cli.ts*approve*)",
            "Bash(node *src/cli.ts*release*)",
            "Bash(git push*)",
            "Bash(gh pr merge*)",
            "Bash(custom*)"
        ]
    },
    "extra": true
}
`;
    fs.seedFile(SETTINGS_PATH, original);
    const result = await ensureClaudeSettings(fs, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.status, "preserved");
    assert.deepEqual(result.addedRules, []);
    assert.equal(fs.file(SETTINGS_PATH), original);
    assert.deepEqual(fs.writeLog, []);
  });

  it("adds a missing permissions object or ask array while preserving other keys", async () => {
    const noPermissions = mergeClaudeSettings('{ "theme": "dark" }\n');
    assert.equal(noPermissions.ok, true);
    if (!noPermissions.ok) return;
    assert.equal(noPermissions.changed, true);
    assert.deepEqual(JSON.parse(noPermissions.content), {
      theme: "dark",
      permissions: { ask: EXPECTED_RULES },
    });

    const noAsk = mergeClaudeSettings('{ "permissions": { "allow": ["Read"] } }\n');
    assert.equal(noAsk.ok, true);
    if (!noAsk.ok) return;
    assert.equal(noAsk.changed, true);
    assert.deepEqual(JSON.parse(noAsk.content), {
      permissions: { allow: ["Read"], ask: EXPECTED_RULES },
    });
  });

  it("reports an existing file without permissions as updated", async () => {
    const fs = new InMemoryFs();
    fs.seedFile(SETTINGS_PATH, "{}\n");
    const result = await ensureClaudeSettings(fs, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.status, "updated");
    assert.deepEqual(parseSettings(fs), { permissions: { ask: EXPECTED_RULES } });
  });

  it("fails closed on invalid JSON and invalid schema shapes without writing", async () => {
    const invalidInputs: Array<[string, RegExp]> = [
      ["{not json", /invalid JSON/i],
      ["[]\n", /root must be a JSON object/i],
      ["null\n", /root must be a JSON object/i],
      ['"text"\n', /root must be a JSON object/i],
      ["42\n", /root must be a JSON object/i],
      ['{ "permissions": [] }\n', /permissions must be a JSON object/i],
      ['{ "permissions": null }\n', /permissions must be a JSON object/i],
      ['{ "permissions": "x" }\n', /permissions must be a JSON object/i],
      ['{ "permissions": { "ask": "Bash(x)" } }\n', /permissions\.ask must be an array/i],
      ['{ "permissions": { "ask": {} } }\n', /permissions\.ask must be an array/i],
      ['{ "permissions": { "ask": [1] } }\n', /permissions\.ask entries must be strings/i],
      [
        '{ "permissions": { "ask": ["Bash(git push*)", null] } }\n',
        /permissions\.ask entries must be strings/i,
      ],
    ];
    for (const [content, pattern] of invalidInputs) {
      const fs = new InMemoryFs();
      fs.seedFile(SETTINGS_PATH, content);
      const result = await ensureClaudeSettings(fs, ROOT);
      assert.equal(result.ok, false, content);
      if (result.ok) continue;
      assert.match(result.message, pattern, content);
      assert.equal(fs.file(SETTINGS_PATH), content, content);
      assert.deepEqual(fs.writeLog, [], content);
    }
  });

  it("fails closed on symlinked or non-regular settings entries without overwriting", async () => {
    const symlinkedFile = new InMemoryFs();
    symlinkedFile.seedSymlink(SETTINGS_PATH, "/elsewhere/settings.json");
    const fileResult = await ensureClaudeSettings(symlinkedFile, ROOT);
    assert.equal(fileResult.ok, false);
    if (!fileResult.ok) {
      assert.match(fileResult.message, /expected a regular file/i);
    }
    assert.deepEqual(symlinkedFile.writeLog, []);
    assert.equal(symlinkedFile.symlinks.get(SETTINGS_PATH), "/elsewhere/settings.json");

    const symlinkedDir = new InMemoryFs();
    symlinkedDir.seedSymlink(CLAUDE_DIR_PATH, "/elsewhere/claude");
    const dirResult = await ensureClaudeSettings(symlinkedDir, ROOT);
    assert.equal(dirResult.ok, false);
    if (!dirResult.ok) {
      assert.match(dirResult.message, /expected a directory/i);
    }
    assert.deepEqual(symlinkedDir.writeLog, []);

    const fileAsDir = new InMemoryFs();
    fileAsDir.seedFile(CLAUDE_DIR_PATH, "not a directory");
    const fileAsDirResult = await ensureClaudeSettings(fileAsDir, ROOT);
    assert.equal(fileAsDirResult.ok, false);
    if (!fileAsDirResult.ok) {
      assert.match(fileAsDirResult.message, /expected a directory/i);
    }
    assert.deepEqual(fileAsDir.writeLog, []);

    const directoryAsFile = new InMemoryFs();
    directoryAsFile.seedDir(SETTINGS_PATH);
    const directoryAsFileResult = await ensureClaudeSettings(directoryAsFile, ROOT);
    assert.equal(directoryAsFileResult.ok, false);
    if (!directoryAsFileResult.ok) {
      assert.match(directoryAsFileResult.message, /expected a regular file/i);
    }
    assert.deepEqual(directoryAsFile.writeLog, []);
  });

  it("returns filesystem failures as messages instead of throwing", async () => {
    const entryError = new InMemoryFs();
    entryError.entryKindError = "lstat failed";
    const entryResult = await ensureClaudeSettings(entryError, ROOT);
    assert.equal(entryResult.ok, false);
    if (!entryResult.ok) assert.match(entryResult.message, /Cannot inspect \.claude/);

    const readError = new InMemoryFs();
    readError.seedFile(SETTINGS_PATH, "{}\n");
    readError.readError = "read failed";
    const readResult = await ensureClaudeSettings(readError, ROOT);
    assert.equal(readResult.ok, false);
    if (!readResult.ok) assert.match(readResult.message, /Cannot inspect \.claude\/settings\.json/);

    const mkdirError = new InMemoryFs();
    mkdirError.mkdirError = "mkdir failed";
    const mkdirResult = await ensureClaudeSettings(mkdirError, ROOT);
    assert.equal(mkdirResult.ok, false);
    if (!mkdirResult.ok) assert.match(mkdirResult.message, /Failed to write/);

    const writeError = new InMemoryFs();
    writeError.seedFile(SETTINGS_PATH, "{}\n");
    writeError.writeError = "disk full";
    const writeResult = await ensureClaudeSettings(writeError, ROOT);
    assert.equal(writeResult.ok, false);
    if (!writeResult.ok) assert.match(writeResult.message, /Failed to write/);
  });
});

describe("active story task-branch skip predicate", () => {
  it("skips only for --check on a task/* branch with an active story", () => {
    assert.equal(
      shouldSkipClaudeSettings({
        checksProvided: true,
        currentBranch: "task/6-plugin-verification",
        hasActiveStory: true,
      }),
      true,
    );
    const notSkipped = [
      { checksProvided: false, currentBranch: "task/6-plugin-verification", hasActiveStory: true },
      { checksProvided: true, currentBranch: "main", hasActiveStory: true },
      { checksProvided: true, currentBranch: "release/v0.1.0", hasActiveStory: true },
      { checksProvided: true, currentBranch: "task/6-plugin-verification", hasActiveStory: false },
      { checksProvided: true, currentBranch: null, hasActiveStory: true },
      { checksProvided: true, currentBranch: "tasks/6-plugin-verification", hasActiveStory: true },
    ];
    for (const input of notSkipped) {
      assert.equal(shouldSkipClaudeSettings(input), false, JSON.stringify(input));
    }
  });
});
