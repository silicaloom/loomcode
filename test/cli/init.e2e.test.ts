import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { cp, lstat, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { initGitRepo, makeTempDir, removeTempDir, runGit, runProcess } from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const cliPath = join(repoRoot, "src/cli.ts");
const fixturesDir = join(repoRoot, "test", "fixtures");
const GITHUB_URL = "https://github.com/acme/demo.git";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

async function makeRepo(remotes: Record<string, string> = { origin: GITHUB_URL }): Promise<string> {
  const dir = await makeTempDir();
  dirs.push(dir);
  await initGitRepo(dir, remotes);
  return dir;
}

async function makeFixtureRepo(fixture: string): Promise<string> {
  const parent = await makeTempDir();
  dirs.push(parent);
  const dir = join(parent, "project");
  await cp(join(fixturesDir, fixture), dir, { recursive: true });
  await initGitRepo(dir, { origin: GITHUB_URL });
  return dir;
}

function runInit(cwd: string, ...args: string[]): Promise<Awaited<ReturnType<typeof runProcess>>> {
  return runProcess(process.execPath, [cliPath, "init", ...args], cwd);
}

async function readConfig(dir: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(dir, "loomcode.config.json"), "utf8"));
}

async function assertLayoutAbsent(dir: string): Promise<void> {
  await assert.rejects(stat(join(dir, "loomcode.config.json")));
  await assert.rejects(stat(join(dir, ".loomcode")));
  await assert.rejects(stat(join(dir, ".gitignore")));
}

const DEFAULT_ASK_RULES = [
  "Bash(node *src/cli.ts*approve*)",
  "Bash(node *src/cli.ts*release*)",
  "Bash(git push*)",
  "Bash(gh pr merge*)",
];
const TASK_BRANCH = "task/6-plugin-verification";

async function readSettings(dir: string): Promise<unknown> {
  return JSON.parse(await readFile(join(dir, ".claude", "settings.json"), "utf8"));
}

async function seedState(dir: string, hasActiveStory: boolean): Promise<void> {
  await mkdir(join(dir, ".loomcode"), { recursive: true });
  const state = {
    schemaVersion: 1,
    releaseBranch: "release/v0.1.0",
    activeStory: hasActiveStory
      ? {
          id: 6,
          title: "Plugin verification",
          type: "behavior",
          branch: TASK_BRANCH,
        }
      : null,
    releaseRun: null,
    reviewRound: null,
  };
  await writeFile(join(dir, ".loomcode", "state.json"), `${JSON.stringify(state, null, 2)}\n`);
}

async function seedPartialSettings(dir: string): Promise<string> {
  const text = '{ "permissions": { "ask": ["Bash(git push*)"] }, "keep": true }\n';
  await mkdir(join(dir, ".claude"), { recursive: true });
  await writeFile(join(dir, ".claude", "settings.json"), text);
  return text;
}

describe("cli init e2e", () => {
  it("initializes a GitHub-backed repository and leaves config tracked", async () => {
    const dir = await makeRepo();
    const result = await runInit(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Initialized LoomCode/);
    assert.match(result.stdout, /loomcode\.config\.json/);

    const config = JSON.parse(await readFile(join(dir, "loomcode.config.json"), "utf8"));
    assert.deepEqual(config, {
      checks: [],
      coverageTarget: 90,
      secretScan: true,
      versionFiles: [],
      initialVersion: "v0.1.0",
    });

    const evidenceDir = await stat(join(dir, ".loomcode", "evidence"));
    assert.equal(evidenceDir.isDirectory(), true);
    assert.equal(await readFile(join(dir, ".gitignore"), "utf8"), ".loomcode/\n");

    assert.equal((await runGit(["check-ignore", "-q", ".loomcode/evidence/x"], dir)).code, 0);
    assert.equal((await runGit(["check-ignore", "-q", "loomcode.config.json"], dir)).code, 1);
  });

  it("resolves the layout root when invoked from a subdirectory", async () => {
    const dir = await makeRepo();
    const nested = join(dir, "packages", "app");
    await mkdir(nested, { recursive: true });
    const result = await runInit(nested);
    assert.equal(result.code, 0, result.stderr);
    assert.equal((await stat(join(dir, "loomcode.config.json"))).isFile(), true);
    assert.equal((await stat(join(dir, ".loomcode", "evidence"))).isDirectory(), true);
  });

  it("is idempotent across re-runs", async () => {
    const dir = await makeRepo();
    assert.equal((await runInit(dir)).code, 0);

    const custom = { ...JSON.parse(await readFile(join(dir, "loomcode.config.json"), "utf8")) };
    custom.coverageTarget = 80;
    const configText = JSON.stringify(custom, null, 2) + "\n";
    await writeFile(join(dir, "loomcode.config.json"), configText);
    const evidenceFile = join(dir, ".loomcode", "evidence", "story-1", "note.txt");
    await mkdir(join(dir, ".loomcode", "evidence", "story-1"), { recursive: true });
    await writeFile(evidenceFile, "kept\n");

    const result = await runInit(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(await readFile(join(dir, "loomcode.config.json"), "utf8"), configText);
    assert.equal(await readFile(evidenceFile, "utf8"), "kept\n");
    const gitignore = await readFile(join(dir, ".gitignore"), "utf8");
    assert.equal(gitignore.split("\n").filter((line) => line === ".loomcode/").length, 1);
  });

  it("creates tracked .claude/settings.json with the four default ask rules", async () => {
    const dir = await makeRepo();
    const result = await runInit(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /created \.claude\/settings\.json/);
    assert.deepEqual(await readSettings(dir), { permissions: { ask: DEFAULT_ASK_RULES } });
    assert.equal((await runGit(["check-ignore", "-q", ".claude/settings.json"], dir)).code, 1);

    const before = await readFile(join(dir, ".claude", "settings.json"), "utf8");
    const rerun = await runInit(dir);
    assert.equal(rerun.code, 0, rerun.stderr);
    assert.match(rerun.stdout, /preserved \.claude\/settings\.json/);
    assert.equal(await readFile(join(dir, ".claude", "settings.json"), "utf8"), before);
  });

  it("merges missing defaults into existing Claude settings preserving fields", async () => {
    const dir = await makeRepo();
    const existing = {
      model: "opus",
      permissions: {
        allow: ["Bash(ls)"],
        ask: ["Bash(git push*)", "Bash(custom*)"],
      },
    };
    await mkdir(join(dir, ".claude"), { recursive: true });
    await writeFile(
      join(dir, ".claude", "settings.json"),
      `${JSON.stringify(existing, null, 2)}\n`,
    );
    const result = await runInit(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /updated \.claude\/settings\.json/);
    assert.deepEqual(await readSettings(dir), {
      model: "opus",
      permissions: {
        allow: ["Bash(ls)"],
        ask: [
          "Bash(git push*)",
          "Bash(custom*)",
          "Bash(node *src/cli.ts*approve*)",
          "Bash(node *src/cli.ts*release*)",
          "Bash(gh pr merge*)",
        ],
      },
    });
    const merged = await readFile(join(dir, ".claude", "settings.json"), "utf8");
    const rerun = await runInit(dir);
    assert.equal(rerun.code, 0, rerun.stderr);
    assert.match(rerun.stdout, /preserved \.claude\/settings\.json/);
    assert.equal(await readFile(join(dir, ".claude", "settings.json"), "utf8"), merged);
  });

  it("fails closed on invalid or symlinked Claude settings without overwriting", async () => {
    const invalidJson = await makeRepo();
    await mkdir(join(invalidJson, ".claude"), { recursive: true });
    await writeFile(join(invalidJson, ".claude", "settings.json"), "{not json\n");
    const invalidJsonResult = await runInit(invalidJson);
    assert.equal(invalidJsonResult.code, 1);
    assert.match(invalidJsonResult.stderr, /invalid JSON/i);
    assert.equal(
      await readFile(join(invalidJson, ".claude", "settings.json"), "utf8"),
      "{not json\n",
    );

    const invalidSchema = await makeRepo();
    await mkdir(join(invalidSchema, ".claude"), { recursive: true });
    await writeFile(
      join(invalidSchema, ".claude", "settings.json"),
      '{"permissions":{"ask":"Bash(x)"}}\n',
    );
    const invalidSchemaResult = await runInit(invalidSchema);
    assert.equal(invalidSchemaResult.code, 1);
    assert.match(invalidSchemaResult.stderr, /permissions\.ask/);
    assert.equal(
      await readFile(join(invalidSchema, ".claude", "settings.json"), "utf8"),
      '{"permissions":{"ask":"Bash(x)"}}\n',
    );

    const symlinkedFile = await makeRepo();
    const outside = await makeTempDir();
    dirs.push(outside);
    const outsideSettings = join(outside, "settings.json");
    await writeFile(outsideSettings, '{"keep":true}\n');
    await mkdir(join(symlinkedFile, ".claude"), { recursive: true });
    await symlink(outsideSettings, join(symlinkedFile, ".claude", "settings.json"));
    const symlinkedFileResult = await runInit(symlinkedFile);
    assert.equal(symlinkedFileResult.code, 1);
    assert.match(symlinkedFileResult.stderr, /expected a regular file/i);
    assert.equal(await readFile(outsideSettings, "utf8"), '{"keep":true}\n');
    assert.equal(
      (await lstat(join(symlinkedFile, ".claude", "settings.json"))).isSymbolicLink(),
      true,
    );

    const symlinkedDir = await makeRepo();
    const outsideDir = join(outside, "claude-dir");
    await mkdir(outsideDir);
    await symlink(outsideDir, join(symlinkedDir, ".claude"));
    const symlinkedDirResult = await runInit(symlinkedDir);
    assert.equal(symlinkedDirResult.code, 1);
    assert.match(symlinkedDirResult.stderr, /expected a directory/i);
    await assert.rejects(stat(join(outsideDir, "settings.json")));
  });

  it("skips modifying Claude settings for --check during an active story on a task branch", async () => {
    const dir = await makeRepo();
    assert.equal((await runGit(["checkout", "-q", "-b", TASK_BRANCH], dir)).code, 0);
    await seedState(dir, true);
    const settingsText = await seedPartialSettings(dir);
    const result = await runInit(dir, "--check", "test:test=sh scripts/test.sh");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /preserved \.claude\/settings\.json/);
    assert.match(result.stdout, /skipped/);
    assert.equal(await readFile(join(dir, ".claude", "settings.json"), "utf8"), settingsText);
    assert.deepEqual((await readConfig(dir)).checks, [
      { name: "test", kind: "test", command: "sh scripts/test.sh" },
    ]);
  });

  it("updates Claude settings outside the active-story --check skip case", async () => {
    const cases: Array<[string, boolean, boolean, boolean]> = [
      ["task branch with active story and no --check", true, true, false],
      ["feature branch with active story and --check", false, true, true],
      ["task branch without active story and --check", true, false, true],
    ];
    for (const [label, onTaskBranch, withActiveStory, checksProvided] of cases) {
      const dir = await makeRepo();
      if (onTaskBranch) {
        assert.equal((await runGit(["checkout", "-q", "-b", TASK_BRANCH], dir)).code, 0);
      } else {
        assert.equal((await runGit(["checkout", "-q", "-b", "feature/work"], dir)).code, 0);
      }
      await seedState(dir, withActiveStory);
      await seedPartialSettings(dir);
      const result = checksProvided
        ? await runInit(dir, "--check", "test:test=sh scripts/test.sh")
        : await runInit(dir);
      assert.equal(result.code, 0, `${label}: ${result.stderr}`);
      assert.match(result.stdout, /updated \.claude\/settings\.json/, label);
      assert.deepEqual(
        await readSettings(dir),
        {
          keep: true,
          permissions: {
            ask: [
              "Bash(git push*)",
              "Bash(node *src/cli.ts*approve*)",
              "Bash(node *src/cli.ts*release*)",
              "Bash(gh pr merge*)",
            ],
          },
        },
        label,
      );
    }
  });

  it("fails closed on invalid state while deciding the task-branch skip", async () => {
    const dir = await makeRepo();
    assert.equal((await runGit(["checkout", "-q", "-b", TASK_BRANCH], dir)).code, 0);
    await mkdir(join(dir, ".loomcode"), { recursive: true });
    await writeFile(join(dir, ".loomcode", "state.json"), "{bad\n");
    const settingsText = await seedPartialSettings(dir);
    const result = await runInit(dir, "--check", "test:test=sh scripts/test.sh");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /Invalid \.loomcode\/state\.json/);
    assert.equal(await readFile(join(dir, ".claude", "settings.json"), "utf8"), settingsText);
  });

  it("fails clearly outside a Git repository without creating files", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const result = await runInit(dir);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /not a git repository/i);
    await assert.rejects(stat(join(dir, "loomcode.config.json")));
  });

  it("fails clearly without a GitHub remote", async () => {
    for (const remotes of [{}, { origin: "https://gitlab.com/acme/demo.git" }]) {
      const dir = await makeRepo(remotes);
      const result = await runInit(dir);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /github remote/i);
      await assert.rejects(stat(join(dir, "loomcode.config.json")));
      await assert.rejects(stat(join(dir, ".loomcode")));
    }
  });

  it("rejects unknown or missing commands with usage", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    for (const args of [[], ["bogus"]]) {
      const result = await runProcess(process.execPath, [cliPath, ...args], dir);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /usage/i);
    }
  });

  it("records confirmed checks passed via --check flags", async () => {
    const dir = await makeRepo();
    const result = await runInit(
      dir,
      "--check",
      "test:unit=cargo test",
      "--check",
      "lint:clippy=cargo clippy --all-targets -- -D warnings",
    );
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /recorded check unit \(test\): cargo test/);
    assert.match(result.stdout, /recorded check clippy \(lint\): cargo clippy/);
    const config = await readConfig(dir);
    assert.deepEqual(config.checks, [
      { name: "unit", kind: "test", command: "cargo test" },
      { name: "clippy", kind: "lint", command: "cargo clippy --all-targets -- -D warnings" },
    ]);
    assert.equal(config.secretScan, true);
    assert.equal(config.coverageTarget, 90);
  });

  it("keeps colons and equals signs inside the recorded shell command", async () => {
    const dir = await makeRepo();
    const command = "sh -c 'echo key:value=1; exit 0'";
    const result = await runInit(dir, "--check", `test:echo=${command}`);
    assert.equal(result.code, 0, result.stderr);
    const config = await readConfig(dir);
    assert.deepEqual(config.checks, [{ name: "echo", kind: "test", command }]);
  });

  it("populates empty checks on re-run while preserving other config values and evidence", async () => {
    const dir = await makeRepo();
    const existing = {
      checks: [],
      coverageTarget: 85,
      secretScan: false,
      versionFiles: ["Cargo.toml"],
      initialVersion: "v2.0.0",
    };
    await writeFile(join(dir, "loomcode.config.json"), JSON.stringify(existing, null, 4) + "\n");
    const evidenceDir = join(dir, ".loomcode", "evidence", "2");
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(join(evidenceDir, "note.json"), '{"kept":true}\n');

    const result = await runInit(dir, "--check", "test:test=cargo test");
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /updated loomcode\.config\.json/);
    assert.deepEqual(await readConfig(dir), {
      checks: [{ name: "test", kind: "test", command: "cargo test" }],
      coverageTarget: 85,
      secretScan: false,
      versionFiles: ["Cargo.toml"],
      initialVersion: "v2.0.0",
    });
    assert.equal(await readFile(join(evidenceDir, "note.json"), "utf8"), '{"kept":true}\n');
  });

  it("refuses to replace existing non-empty checks", async () => {
    const dir = await makeRepo();
    assert.equal((await runInit(dir, "--check", "test:test=cargo test")).code, 0);
    const before = await readFile(join(dir, "loomcode.config.json"), "utf8");
    const result = await runInit(dir, "--check", "test:other=swift test");
    assert.equal(result.code, 1);
    assert.match(result.stderr, /already has checks/i);
    assert.equal(await readFile(join(dir, "loomcode.config.json"), "utf8"), before);
  });

  it("fails closed on invalid or missing test checks without writing", async () => {
    const cases: Array<[string[], RegExp]> = [
      [["--check", "lint:lint=sh scripts/lint.sh"], /test check/i],
      [["--check", "bogus:test=cargo test"], /kind/i],
      [["--check", "test:dup=cargo test", "--check", "lint:dup=cargo clippy"], /duplicate/i],
      [["--check", "test:empty="], /command/i],
      [["--check", "test"], /--check/i],
      [["--check", "test:name"], /--check/i],
      [["--check", "unit:cargo test"], /--check/i],
      [["--check", "clippy=cargo clippy"], /--check/i],
      [["--check"], /--check/i],
      [["--unknown", "value"], /--unknown|usage/i],
    ];
    for (const [args, pattern] of cases) {
      const dir = await makeRepo();
      const result = await runInit(dir, ...args);
      assert.equal(result.code, 1, `expected failure for ${args.join(" ")}`);
      assert.match(result.stderr, pattern);
      await assertLayoutAbsent(dir);
    }
  });

  it("records checks for a Rust fixture without requiring cargo", async () => {
    const dir = await makeFixtureRepo("rust");
    const result = await runInit(
      dir,
      "--check",
      "test:test=cargo test",
      "--check",
      "lint:clippy=cargo clippy --all-targets -- -D warnings",
      "--check",
      "format:fmt=cargo fmt --check",
      "--check",
      "typecheck:check=cargo check",
    );
    assert.equal(result.code, 0, result.stderr);
    const config = await readConfig(dir);
    assert.deepEqual(config.checks, [
      { name: "test", kind: "test", command: "cargo test" },
      { name: "clippy", kind: "lint", command: "cargo clippy --all-targets -- -D warnings" },
      { name: "fmt", kind: "format", command: "cargo fmt --check" },
      { name: "check", kind: "typecheck", command: "cargo check" },
    ]);
  });

  it("records checks for a Swift fixture without requiring swift", async () => {
    const dir = await makeFixtureRepo("swift");
    const result = await runInit(
      dir,
      "--check",
      "test:test=swift test",
      "--check",
      "typecheck:build=swift build",
    );
    assert.equal(result.code, 0, result.stderr);
    const config = await readConfig(dir);
    assert.deepEqual(config.checks, [
      { name: "test", kind: "test", command: "swift test" },
      { name: "build", kind: "typecheck", command: "swift build" },
    ]);
  });

  it("records and runs a custom toolchain fixture through a greenfield repository", async () => {
    const dir = await makeRepo();
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs", "idea.md"), "# Idea\n");

    const first = await runInit(dir);
    assert.equal(first.code, 0, first.stderr);
    const greenfield = await readConfig(dir);
    assert.deepEqual(greenfield.checks, []);

    const fixture = join(fixturesDir, "custom-toolchain");
    await cp(fixture, dir, { recursive: true, force: true });
    const populated = await runInit(
      dir,
      "--check",
      "test:test=sh scripts/test.sh",
      "--check",
      "lint:lint=sh scripts/lint.sh",
    );
    assert.equal(populated.code, 0, populated.stderr);
    const config = await readConfig(dir);
    assert.deepEqual(config.checks, [
      { name: "test", kind: "test", command: "sh scripts/test.sh" },
      { name: "lint", kind: "lint", command: "sh scripts/lint.sh" },
    ]);

    const passing = await runProcess("sh", ["-c", "sh scripts/test.sh"], dir);
    assert.equal(passing.code, 0, passing.stderr);
    const lint = await runProcess("sh", ["-c", "sh scripts/lint.sh"], dir);
    assert.equal(lint.code, 0, lint.stderr);

    await writeFile(join(dir, "app", "main.txt"), "broken\n");
    const failing = await runProcess("sh", ["-c", "sh scripts/test.sh"], dir);
    assert.notEqual(failing.code, 0);
  });
});
