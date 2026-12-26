import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import {
  initializeProject,
  type InitOutcome,
} from "../../src/app/init/index.ts";
import type { FsPort } from "../../src/ports/fs.ts";
import {
  defaultConfig,
  parseConfig,
  serializeConfig,
} from "../../src/core/config/index.ts";
import type { GitPort } from "../../src/ports/git.ts";

const ROOT = "/repo";
const NESTED_CWD = "/repo/src/nested";
const GITHUB_REMOTE = "https://github.com/example/repo.git";

class MemoryFs implements FsPort {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  readonly writtenPaths: string[] = [];
  writeFailure: Error | undefined;
  existsFailure: ((target: string) => Error | undefined) | undefined;
  readFailure: ((target: string) => Error | undefined) | undefined;

  constructor(root: string) {
    this.dirs.add(root);
  }

  private hasFileAncestor(target: string): boolean {
    let current = path.dirname(target);
    while (current !== target) {
      if (this.files.has(current)) {
        return true;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
    return false;
  }

  async exists(target: string): Promise<boolean> {
    const failure = this.existsFailure?.(target);
    if (failure) {
      throw failure;
    }
    if (this.hasFileAncestor(target)) {
      throw new Error(`ENOTDIR: not a directory, stat '${target}'`);
    }
    return this.files.has(target) || this.dirs.has(target);
  }

  async readText(target: string): Promise<string> {
    const failure = this.readFailure?.(target);
    if (failure) {
      throw failure;
    }
    const content = this.files.get(target);
    if (content === undefined) {
      throw new Error(`ENOENT: ${target}`);
    }
    return content;
  }

  async writeText(target: string, content: string): Promise<void> {
    if (this.writeFailure) {
      throw this.writeFailure;
    }
    this.writtenPaths.push(target);
    this.files.set(target, content);
  }

  async ensureDir(target: string): Promise<void> {
    if (this.files.has(target) || this.hasFileAncestor(target)) {
      throw new Error(`EEXIST: file already exists, mkdir '${target}'`);
    }
    let current = target;
    while (!this.dirs.has(current)) {
      this.dirs.add(current);
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }
}

interface FakeGitOptions {
  readonly root?: string;
  readonly rootError?: Error;
  readonly remotes?: readonly string[] | undefined;
  readonly remotesError?: Error;
}

function createFakeGit(options: FakeGitOptions): {
  readonly port: GitPort;
  readonly rootQueries: string[];
  readonly remoteQueries: string[];
} {
  const rootQueries: string[] = [];
  const remoteQueries: string[] = [];
  const port: GitPort = {
    async findRepositoryRoot(cwd: string): Promise<string | undefined> {
      rootQueries.push(cwd);
      if (options.rootError) {
        throw options.rootError;
      }
      return options.root;
    },
    async getCurrentBranch(): Promise<string | undefined> {
      return "main";
    },
    async getRemoteUrls(cwd: string): Promise<string[] | undefined> {
      remoteQueries.push(cwd);
      if (options.remotesError) {
        throw options.remotesError;
      }
      return options.remotes === undefined ? undefined : [...options.remotes];
    },
  };
  return { port, rootQueries, remoteQueries };
}

const EXPECTED_CONFIG_JSON = serializeConfig(defaultConfig());
const EXPECTED_CONFIG = JSON.parse(EXPECTED_CONFIG_JSON) as Record<
  string,
  unknown
>;

function assertLayoutCreated(
  fs: MemoryFs,
  outcome: Extract<InitOutcome, { ok: true }>,
  configJson: string = EXPECTED_CONFIG_JSON,
): void {
  assert.equal(outcome.configCreated, true);
  assert.equal(outcome.stateCreated, true);
  assert.equal(outcome.gitignoreUpdated, true);
  assert.equal(outcome.configPath, "loomcode.config.json");
  assert.equal(outcome.stateDir, ".loomcode/");
  assert.equal(
    fs.files.get(path.join(ROOT, "loomcode.config.json")),
    configJson,
  );
  assert.ok(fs.dirs.has(path.join(ROOT, ".loomcode")));
  assert.ok(fs.dirs.has(path.join(ROOT, ".loomcode", "evidence")));
  assert.ok(fs.dirs.has(path.join(ROOT, ".loomcode", "tokens")));
  assert.equal(fs.files.get(path.join(ROOT, ".gitignore")), ".loomcode/\n");
}

async function freshRepo(options?: FakeGitOptions): Promise<{
  fs: MemoryFs;
  git: GitPort;
  rootQueries: string[];
  remoteQueries: string[];
}> {
  const fs = new MemoryFs(ROOT);
  const fake = createFakeGit(
    options ?? { root: ROOT, remotes: [GITHUB_REMOTE] },
  );
  return {
    fs,
    git: fake.port,
    rootQueries: fake.rootQueries,
    remoteQueries: fake.remoteQueries,
  };
}

describe("initializeProject", () => {
  it("creates config, state layout and gitignore from cwd", async () => {
    const { fs, git } = await freshRepo();

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assertLayoutCreated(fs, outcome);
    }
    const parsed = parseConfig(
      fs.files.get(path.join(ROOT, "loomcode.config.json")) ?? "",
    );
    assert.equal(parsed.ok, true);
  });

  it("resolves the repository root from a nested cwd", async () => {
    const { fs, git, rootQueries, remoteQueries } = await freshRepo({
      root: ROOT,
      remotes: [GITHUB_REMOTE],
    });

    const outcome = await initializeProject({ cwd: NESTED_CWD }, { git, fs });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assertLayoutCreated(fs, outcome);
    }
    assert.deepEqual(rootQueries, [NESTED_CWD]);
    assert.deepEqual(remoteQueries, [ROOT]);
  });

  it("accepts any configured remote that points at GitHub", async () => {
    const { fs, git } = await freshRepo({
      root: ROOT,
      remotes: [
        "https://gitlab.com/example/other.git",
        "git@github.com:example/repo.git",
      ],
    });

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assertLayoutCreated(fs, outcome);
    }
  });

  it("is idempotent and never overwrites existing config, evidence or state", async () => {
    const { fs, git } = await freshRepo();
    const customConfig = `${JSON.stringify({
      schemaVersion: 1,
      coverageTarget: 85,
      secretScan: false,
      checks: [],
      versionFiles: ["package.json"],
      initialVersion: "v0.2.0",
    })}\n`;
    fs.files.set(path.join(ROOT, "loomcode.config.json"), customConfig);
    fs.dirs.add(path.join(ROOT, ".loomcode"));
    fs.dirs.add(path.join(ROOT, ".loomcode", "evidence"));
    fs.dirs.add(path.join(ROOT, ".loomcode", "evidence", "1"));
    fs.dirs.add(path.join(ROOT, ".loomcode", "tokens"));
    fs.files.set(
      path.join(ROOT, ".loomcode", "evidence", "1", "tdd.json"),
      '{"recorded":true}\n',
    );
    fs.files.set(
      path.join(ROOT, ".loomcode", "state.json"),
      '{"activeStory":null}\n',
    );
    fs.files.set(path.join(ROOT, ".gitignore"), "node_modules/\n.loomcode/\n");

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.configCreated, false);
      assert.equal(outcome.stateCreated, false);
      assert.equal(outcome.gitignoreUpdated, false);
    }
    assert.equal(
      fs.files.get(path.join(ROOT, "loomcode.config.json")),
      customConfig,
    );
    assert.equal(
      fs.files.get(path.join(ROOT, ".loomcode", "evidence", "1", "tdd.json")),
      '{"recorded":true}\n',
    );
    assert.equal(
      fs.files.get(path.join(ROOT, ".loomcode", "state.json")),
      '{"activeStory":null}\n',
    );
    assert.equal(
      fs.files.get(path.join(ROOT, ".gitignore")),
      "node_modules/\n.loomcode/\n",
    );
  });

  it("keeps an existing valid config without rewriting it", async () => {
    const { fs, git } = await freshRepo();
    const existingConfig = `${JSON.stringify(
      {
        schemaVersion: 1,
        coverageTarget: 90,
        secretScan: true,
        checks: [],
        versionFiles: [],
        initialVersion: "v0.1.0",
      },
      null,
      2,
    )}\n`;
    fs.files.set(path.join(ROOT, "loomcode.config.json"), existingConfig);

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.configCreated, false);
      assert.equal(outcome.stateCreated, true);
      assert.equal(outcome.gitignoreUpdated, true);
    }
    assert.equal(
      fs.files.get(path.join(ROOT, "loomcode.config.json")),
      existingConfig,
    );
    assert.ok(
      !fs.writtenPaths.includes(path.join(ROOT, "loomcode.config.json")),
    );
  });

  it("updates gitignore idempotently and preserves existing entries", async () => {
    const cases: readonly {
      label: string;
      initial: string;
      expected: string;
      updated: boolean;
    }[] = [
      {
        label: "missing trailing newline",
        initial: "node_modules/",
        expected: "node_modules/\n.loomcode/\n",
        updated: true,
      },
      {
        label: "no trailing newline with existing .loomcode/",
        initial: "node_modules/\n.loomcode/",
        expected: "node_modules/\n.loomcode/",
        updated: false,
      },
      {
        label: "blank lines before new entry",
        initial: "node_modules/\n\n",
        expected: "node_modules/\n\n.loomcode/\n",
        updated: true,
      },
      {
        label: "empty file",
        initial: "",
        expected: ".loomcode/\n",
        updated: true,
      },
      {
        label: "already configured",
        initial: "node_modules/\n.loomcode/\n",
        expected: "node_modules/\n.loomcode/\n",
        updated: false,
      },
      {
        label: "configured with leading and trailing slashes",
        initial: "/.loomcode/\n",
        expected: "/.loomcode/\n",
        updated: false,
      },
      {
        label: "configured without trailing slash",
        initial: ".loomcode\n",
        expected: ".loomcode\n",
        updated: false,
      },
      {
        label: "configured with leading slash and without trailing slash",
        initial: "/.loomcode\n",
        expected: "/.loomcode\n",
        updated: false,
      },
      {
        label: "negated entry after ignore rule",
        initial: ".loomcode/\n!.loomcode/\n",
        expected: ".loomcode/\n!.loomcode/\n.loomcode/\n",
        updated: true,
      },
      {
        label:
          "leading whitespace is significant and not treated as configured",
        initial: "  .loomcode/\n",
        expected: "  .loomcode/\n.loomcode/\n",
        updated: true,
      },
      {
        label: "unescaped trailing spaces are ignored per gitignore(5)",
        initial: ".loomcode/   \n",
        expected: ".loomcode/   \n",
        updated: false,
      },
      {
        label:
          "escaped trailing space is significant and not treated as configured",
        initial: ".loomcode/\\ \n",
        expected: ".loomcode/\\ \n.loomcode/\n",
        updated: true,
      },
      {
        label: "leading-space negation does not negate .loomcode/",
        initial: ".loomcode/\n  !.loomcode/\n",
        expected: ".loomcode/\n  !.loomcode/\n",
        updated: false,
      },
      {
        label: "similar prefix is not treated as configured",
        initial: ".loomcode-old/\n",
        expected: ".loomcode-old/\n.loomcode/\n",
        updated: true,
      },
      {
        label: "commented out entry is not treated as configured",
        initial: "  # .loomcode/\n",
        expected: "  # .loomcode/\n.loomcode/\n",
        updated: true,
      },
    ];

    for (const item of cases) {
      const { fs, git } = await freshRepo();
      fs.files.set(path.join(ROOT, ".gitignore"), item.initial);

      const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

      assert.equal(outcome.ok, true, item.label);
      if (outcome.ok) {
        assert.equal(outcome.gitignoreUpdated, item.updated, item.label);
      }
      assert.equal(
        fs.files.get(path.join(ROOT, ".gitignore")),
        item.expected,
        item.label,
      );
    }
  });

  it("creates .gitignore when missing and writes documented config defaults", async () => {
    const { fs, git } = await freshRepo();

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assertLayoutCreated(fs, outcome);
      assert.deepEqual(Object.keys(EXPECTED_CONFIG), [
        "schemaVersion",
        "coverageTarget",
        "secretScan",
        "checks",
        "versionFiles",
        "initialVersion",
      ]);
      assert.equal(EXPECTED_CONFIG.schemaVersion, 1);
      assert.equal(EXPECTED_CONFIG.coverageTarget, 90);
      assert.equal(EXPECTED_CONFIG.secretScan, true);
      assert.deepEqual(EXPECTED_CONFIG.checks, []);
      assert.deepEqual(EXPECTED_CONFIG.versionFiles, []);
      assert.equal(EXPECTED_CONFIG.initialVersion, "v0.1.0");
    }
  });

  it("reports whether a pre-existing .loomcode directory was initialized", async () => {
    const { fs, git } = await freshRepo();
    fs.dirs.add(path.join(ROOT, ".loomcode"));
    fs.dirs.add(path.join(ROOT, ".loomcode", "evidence"));

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.stateCreated, true);
    }
    assert.ok(fs.dirs.has(path.join(ROOT, ".loomcode", "tokens")));
  });

  const failures: readonly {
    label: string;
    options: FakeGitOptions;
    messagePart: string;
  }[] = [
    {
      label: "not inside a Git repository",
      options: { root: undefined, remotes: [GITHUB_REMOTE] },
      messagePart: "Git repository",
    },
    {
      label: "repository root cannot be resolved",
      options: { rootError: new Error("git exited 128") },
      messagePart: "Unable to determine repository root",
    },
    {
      label: "repository has no remotes",
      options: { root: ROOT, remotes: [] },
      messagePart: "GitHub remote",
    },
    {
      label: "repository remotes cannot be queried",
      options: { root: ROOT, remotes: undefined },
      messagePart: "Unable to determine GitHub remote",
    },
    {
      label: "repository remote query throws",
      options: { root: ROOT, remotesError: new Error("git remote failed") },
      messagePart: "Unable to determine GitHub remote",
    },
    {
      label: "repository only has non-GitHub remotes",
      options: {
        root: ROOT,
        remotes: ["https://gitlab.com/example/repo.git", "/tmp/local.git"],
      },
      messagePart: "GitHub remote",
    },
  ];

  for (const failure of failures) {
    it(`fails clearly when ${failure.label}`, async () => {
      const { fs, git } = await freshRepo(failure.options);

      const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

      assert.equal(outcome.ok, false);
      if (!outcome.ok) {
        assert.ok(
          outcome.error.includes(failure.messagePart),
          `expected "${outcome.error}" to include "${failure.messagePart}"`,
        );
        assert.ok(outcome.error.length > 0);
      }
      assert.equal(fs.files.size, 0);
      assert.deepEqual([...fs.dirs], [ROOT]);
    });
  }

  it("fails clearly when an existing protected file cannot be read", async () => {
    const { fs, git } = await freshRepo();
    fs.files.set(path.join(ROOT, "loomcode.config.json"), "{}");
    fs.readText = async () => {
      throw new Error("EACCES: permission denied");
    };

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(outcome.error.includes("Unable to read"));
      assert.ok(outcome.error.includes("loomcode.config.json"));
    }
  });

  it("fails clearly when existing config or gitignore validity cannot be checked", async () => {
    const badConfig = await freshRepo();
    badConfig.fs.files.set(path.join(ROOT, "loomcode.config.json"), "{bad");
    const invalidConfigOutcome = await initializeProject(
      { cwd: ROOT },
      { git: badConfig.git, fs: badConfig.fs },
    );
    assert.equal(invalidConfigOutcome.ok, false);
    if (!invalidConfigOutcome.ok) {
      assert.ok(invalidConfigOutcome.error.includes("is invalid"));
    }
    assert.equal(badConfig.fs.files.size, 1);
    assert.deepEqual([...badConfig.fs.dirs], [ROOT]);

    const configStatFailure = await freshRepo();
    configStatFailure.fs.existsFailure = (target) =>
      target.endsWith("loomcode.config.json") ? new Error("EACCES") : undefined;
    const configStatOutcome = await initializeProject(
      { cwd: ROOT },
      { git: configStatFailure.git, fs: configStatFailure.fs },
    );
    assert.equal(configStatOutcome.ok, false);
    if (!configStatOutcome.ok) {
      assert.ok(configStatOutcome.error.includes("Unable to read"));
    }

    const stateStatFailure = await freshRepo();
    stateStatFailure.fs.existsFailure = (target) =>
      target.endsWith(".loomcode") ? new Error("EACCES") : undefined;
    const stateStatOutcome = await initializeProject(
      { cwd: ROOT },
      { git: stateStatFailure.git, fs: stateStatFailure.fs },
    );
    assert.equal(stateStatOutcome.ok, false);
    if (!stateStatOutcome.ok) {
      assert.ok(stateStatOutcome.error.includes("Unable to create"));
    }

    const gitignoreStatFailure = await freshRepo();
    gitignoreStatFailure.fs.existsFailure = (target) =>
      target.endsWith(".gitignore") ? new Error("EACCES") : undefined;
    const gitignoreStatOutcome = await initializeProject(
      { cwd: ROOT },
      { git: gitignoreStatFailure.git, fs: gitignoreStatFailure.fs },
    );
    assert.equal(gitignoreStatOutcome.ok, false);
    if (!gitignoreStatOutcome.ok) {
      assert.ok(gitignoreStatOutcome.error.includes("Unable to read"));
    }
  });

  it("fails clearly when writing config or gitignore fails", async () => {
    const unwritableConfig = await freshRepo();
    unwritableConfig.fs.writeFailure = new Error("ENOSPC: no space left");

    const outcome = await initializeProject(
      { cwd: ROOT },
      { git: unwritableConfig.git, fs: unwritableConfig.fs },
    );

    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(outcome.error.includes("Unable to write"));
      assert.ok(outcome.error.includes("loomcode.config.json"));
    }

    const unwritableGitignore = await freshRepo();
    const failOnGitignore = (target: string, content: string): void => {
      if (target.endsWith(".gitignore")) {
        throw new Error("ENOSPC: no space left");
      }
      unwritableGitignore.fs.files.set(target, content);
    };
    unwritableGitignore.fs.writeText = async (target, content) => {
      failOnGitignore(target, content);
    };

    const gitignoreOutcome = await initializeProject(
      { cwd: ROOT },
      { git: unwritableGitignore.git, fs: unwritableGitignore.fs },
    );

    assert.equal(gitignoreOutcome.ok, false);
    if (!gitignoreOutcome.ok) {
      assert.ok(gitignoreOutcome.error.includes("Unable to write"));
      assert.ok(gitignoreOutcome.error.includes(".gitignore"));
    }
  });

  it("fails clearly before writing when a regular file collides with .loomcode paths", async () => {
    for (const collision of [
      path.join(ROOT, ".loomcode"),
      path.join(ROOT, ".loomcode", "evidence"),
    ]) {
      const { fs, git } = await freshRepo();
      if (collision.endsWith("evidence")) {
        fs.dirs.add(path.join(ROOT, ".loomcode"));
      }
      fs.files.set(collision, "not a directory\n");

      const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

      assert.equal(outcome.ok, false, collision);
      if (!outcome.ok) {
        assert.ok(outcome.error.includes("Unable to create"), outcome.error);
        assert.ok(outcome.error.includes(".loomcode/"), outcome.error);
      }
      assert.equal(
        fs.files.has(path.join(ROOT, "loomcode.config.json")),
        false,
        collision,
      );
      assert.equal(
        fs.files.has(path.join(ROOT, ".gitignore")),
        false,
        collision,
      );
      assert.equal(fs.files.get(collision), "not a directory\n", collision);
    }
  });

  it("fails clearly before writing when an existing .gitignore cannot be read", async () => {
    const { fs, git } = await freshRepo();
    fs.files.set(path.join(ROOT, ".gitignore"), "node_modules/\n");
    fs.readFailure = (target) =>
      target.endsWith(".gitignore")
        ? new Error("EACCES: permission denied")
        : undefined;

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(outcome.error.includes("Unable to read"));
      assert.ok(outcome.error.includes(".gitignore"));
    }
    assert.equal(fs.files.has(path.join(ROOT, "loomcode.config.json")), false);
    assert.deepEqual([...fs.dirs], [ROOT]);
  });

  it("fails clearly when creating directories fails", async () => {
    const { fs, git } = await freshRepo();
    fs.ensureDir = async () => {
      throw new Error("EROFS: read-only file system");
    };

    const outcome = await initializeProject({ cwd: ROOT }, { git, fs });

    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(outcome.error.includes("Unable to create"));
    }
  });
});
