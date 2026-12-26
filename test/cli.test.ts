import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const cliScript = path.join(repoRoot, "src/cli.ts");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initRepo(options?: { githubRemote?: boolean }): string {
  const dir = makeTempDir("loomcode-init-cli-");
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
  });
  if (options?.githubRemote !== false) {
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://github.com/example/repo.git"],
      { cwd: dir },
    );
  }
  return dir;
}

function runCli(
  args: readonly string[],
  cwd: string,
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [cliScript, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: repoRoot },
    timeout: 8000,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("cli init entrypoint", () => {
  it("initializes a Git repository with a GitHub remote and reports the layout", () => {
    const dir = initRepo();

    const res = runCli(["init"], dir);

    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Initialized LoomCode/);
    assert.match(res.stdout, /loomcode\.config\.json/);
    assert.match(res.stdout, /\.loomcode\//);
    assert.match(res.stdout, /\.gitignore/);

    const configPath = path.join(dir, "loomcode.config.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<
      string,
      unknown
    >;
    assert.equal(config.coverageTarget, 90);
    assert.equal(config.secretScan, true);
    assert.deepEqual(config.checks, []);
    assert.deepEqual(config.versionFiles, []);
    assert.equal(config.initialVersion, "v0.1.0");

    assert.ok(
      fs.statSync(path.join(dir, ".loomcode", "evidence")).isDirectory(),
    );
    assert.ok(fs.statSync(path.join(dir, ".loomcode", "tokens")).isDirectory());
    assert.equal(
      fs.readFileSync(path.join(dir, ".gitignore"), "utf8"),
      ".loomcode/\n",
    );
    assert.ok(
      !fs.existsSync(path.join(dir, ".git", "info", "exclude")) ||
        !fs
          .readFileSync(path.join(dir, ".git", "info", "exclude"), "utf8")
          .includes(".loomcode/"),
    );
  });

  it("resolves the repository root from a nested working directory", () => {
    const dir = initRepo();
    const nested = path.join(dir, "src", "nested");
    fs.mkdirSync(nested, { recursive: true });

    const res = runCli(["init"], nested);

    assert.equal(res.status, 0, res.stderr);
    assert.ok(fs.existsSync(path.join(dir, "loomcode.config.json")));
    assert.ok(fs.existsSync(path.join(dir, ".loomcode")));
    assert.ok(!fs.existsSync(path.join(nested, "loomcode.config.json")));
  });

  it("is safe to re-run without overwriting configuration or evidence", () => {
    const dir = initRepo();
    const first = runCli(["init"], dir);
    assert.equal(first.status, 0, first.stderr);

    const customConfig = `${JSON.stringify({
      schemaVersion: 1,
      coverageTarget: 80,
      secretScan: false,
      checks: [],
      versionFiles: [],
      initialVersion: "v0.1.0",
    })}\n`;
    const configPath = path.join(dir, "loomcode.config.json");
    fs.writeFileSync(configPath, customConfig);
    const evidencePath = path.join(dir, ".loomcode", "evidence", "keep.json");
    fs.writeFileSync(evidencePath, '{"keep":true}\n');
    fs.writeFileSync(
      path.join(dir, ".gitignore"),
      "node_modules/\n.loomcode/\n",
    );

    const second = runCli(["init"], dir);

    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Initialized LoomCode/);
    assert.match(second.stdout, /kept existing loomcode\.config\.json/);
    assert.match(second.stdout, /kept existing \.loomcode\//);
    assert.match(second.stdout, /kept existing \.gitignore/);
    assert.equal(fs.readFileSync(configPath, "utf8"), customConfig);
    assert.equal(fs.readFileSync(evidencePath, "utf8"), '{"keep":true}\n');
    assert.equal(
      fs.readFileSync(path.join(dir, ".gitignore"), "utf8"),
      "node_modules/\n.loomcode/\n",
    );
  });

  it("fails clearly outside a Git repository and writes nothing", () => {
    const dir = makeTempDir("loomcode-init-not-git-");

    const res = runCli(["init"], dir);

    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Git repository/);
    assert.ok(!fs.existsSync(path.join(dir, "loomcode.config.json")));
    assert.ok(!fs.existsSync(path.join(dir, ".loomcode")));
    assert.ok(!fs.existsSync(path.join(dir, ".gitignore")));
  });

  it("fails clearly when the repository has no GitHub remote", () => {
    const dir = initRepo({ githubRemote: false });
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://gitlab.com/a/b.git"],
      {
        cwd: dir,
      },
    );

    const res = runCli(["init"], dir);

    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /GitHub remote/);
    assert.ok(!fs.existsSync(path.join(dir, "loomcode.config.json")));
    assert.ok(!fs.existsSync(path.join(dir, ".loomcode")));
    assert.ok(!fs.existsSync(path.join(dir, ".gitignore")));
  });

  it("does not modify .git/info/exclude when .gitignore is updated", () => {
    const dir = initRepo();
    const excludePath = path.join(dir, ".git", "info", "exclude");
    const excludeBefore = fs.existsSync(excludePath)
      ? fs.readFileSync(excludePath, "utf8")
      : undefined;

    const res = runCli(["init"], dir);

    assert.equal(res.status, 0, res.stderr);
    const excludeAfter = fs.existsSync(excludePath)
      ? fs.readFileSync(excludePath, "utf8")
      : undefined;
    assert.equal(excludeAfter, excludeBefore);
  });

  it("rejects unknown and missing commands with usage guidance", () => {
    const dir = initRepo();

    const unknown = runCli(["unknown"], dir);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /Unknown command/);

    const missing = runCli([], dir);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /Usage:/);
  });

  it("rejects unexpected arguments for init and writes nothing", () => {
    const dir = initRepo();

    for (const args of [
      ["init", "--help"],
      ["init", "/other/path"],
    ]) {
      const res = runCli(args, dir);
      assert.equal(res.status, 2, args.join(" "));
      assert.match(res.stderr, /Unexpected arguments/, args.join(" "));
      assert.ok(!fs.existsSync(path.join(dir, "loomcode.config.json")));
      assert.ok(!fs.existsSync(path.join(dir, ".loomcode")));
      assert.ok(!fs.existsSync(path.join(dir, ".gitignore")));
    }
  });

  it("fails clearly before writing when a regular file collides with .loomcode or its subdirectories", () => {
    for (const kind of ["root", "subdir"] as const) {
      const dir = initRepo();
      if (kind === "root") {
        fs.writeFileSync(path.join(dir, ".loomcode"), "not a directory\n");
      } else {
        fs.mkdirSync(path.join(dir, ".loomcode"));
        fs.writeFileSync(
          path.join(dir, ".loomcode", "evidence"),
          "not a directory\n",
        );
      }

      const res = runCli(["init"], dir);

      assert.notEqual(res.status, 0, kind);
      assert.match(res.stderr, /\.loomcode\//, kind);
      assert.ok(!fs.existsSync(path.join(dir, "loomcode.config.json")), kind);
      assert.ok(!fs.existsSync(path.join(dir, ".gitignore")), kind);
    }
  });

  it("fails closed before writing on dangling symlinks for managed paths", () => {
    for (const targetName of [
      ".loomcode",
      "loomcode.config.json",
      ".gitignore",
    ] as const) {
      const dir = initRepo();
      const outsideDir = makeTempDir("loomcode-outside-");
      const outsideTarget = path.join(outsideDir, "escaped");
      fs.symlinkSync(outsideTarget, path.join(dir, targetName));

      const res = runCli(["init"], dir);

      assert.notEqual(res.status, 0, targetName);
      assert.ok(res.stderr.length > 0, targetName);
      assert.equal(fs.existsSync(outsideTarget), false, targetName);
      if (targetName !== "loomcode.config.json") {
        assert.ok(
          !fs.existsSync(path.join(dir, "loomcode.config.json")),
          targetName,
        );
      }
      if (targetName !== ".loomcode") {
        assert.equal(
          fs
            .lstatSync(path.join(dir, ".gitignore"), { throwIfNoEntry: false })
            ?.isSymbolicLink() ?? false,
          targetName === ".gitignore",
          targetName,
        );
        assert.ok(!fs.existsSync(path.join(dir, ".loomcode")), targetName);
      } else {
        assert.ok(!fs.existsSync(path.join(dir, ".gitignore")), targetName);
      }
    }
  });
});
