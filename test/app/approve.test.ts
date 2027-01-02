import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { APPROVAL_BRANCH, approveProject, checkApproval } from "../../src/app/approve.ts";
import {
  APPROVAL_FILE,
  APPROVAL_TARGETS,
  createApprovalRecord,
  parseApprovalRecord,
  serializeApprovalRecord,
  type ApprovalTarget,
} from "../../src/core/approval.ts";
import { createDefaultConfig, serializeConfig } from "../../src/core/config.ts";
import { sha256NormalizedHex } from "../../src/core/hash.ts";
import type { GitRemote, WorkingTreeChange } from "../../src/ports/git.ts";
import { InMemoryFs, InMemoryGit, InMemoryGitHub } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const GITHUB_URL = "https://github.com/acme/demo.git";

const CONTENTS: Record<ApprovalTarget, string> = {
  "docs/requirements.md": "# Requirements\n",
  "docs/architecture.md": "# Architecture\n",
  "loomcode.config.json": serializeConfig(createDefaultConfig()),
};

interface SetupOptions {
  branchNames?: string[];
  currentBranch?: string | null;
  workingTreeClean?: boolean;
  contents?: Partial<Record<ApprovalTarget, string>>;
  configText?: string;
  remotes?: GitRemote[];
  trackedFiles?: string[];
  refs?: Record<string, string>;
  changedPaths?: Record<string, string[]>;
  workingTreeChanges?: WorkingTreeChange[];
}

function setup(options: SetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  for (const target of APPROVAL_TARGETS) {
    if (target === "loomcode.config.json" && options.configText !== undefined) {
      fs.seedFile(`${ROOT}/${target}`, options.configText);
      continue;
    }
    const content = options.contents?.[target] ?? CONTENTS[target];
    fs.seedFile(`${ROOT}/${target}`, content);
  }
  const branchNames = options.branchNames ?? ["main", "release/v0.1.0"];
  const remotes = options.remotes ?? [
    { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
  ];
  const refs: Record<string, string> = {};
  for (const branch of branchNames) {
    refs[`refs/heads/${branch}`] = "base-sha";
    for (const remote of remotes) {
      refs[`refs/remotes/${remote.name}/${branch}`] = "base-sha";
    }
  }
  const git = new InMemoryGit(ROOT, [GITHUB_URL], {
    currentBranch: options.currentBranch === undefined ? "release/v0.1.0" : options.currentBranch,
    branchNames,
    workingTreeClean: options.workingTreeClean ?? true,
    ...(options.workingTreeChanges === undefined
      ? {}
      : { workingTreeChanges: options.workingTreeChanges }),
    trackedFiles: options.trackedFiles ?? [...APPROVAL_TARGETS],
    refs: { ...refs, ...(options.refs ?? {}) },
    ...(options.changedPaths === undefined ? {} : { changedPaths: options.changedPaths }),
    ...(options.remotes === undefined ? {} : { remotes: options.remotes }),
  });
  const github = new InMemoryGitHub();
  const deps = { fs, git, github };
  return { fs, git, github, deps };
}

function expectedRecordText(records: Partial<Record<ApprovalTarget, string>> = {}): string {
  return serializeApprovalRecord(
    createApprovalRecord({
      "docs/requirements.md": records["docs/requirements.md"] ?? CONTENTS["docs/requirements.md"],
      "docs/architecture.md": records["docs/architecture.md"] ?? CONTENTS["docs/architecture.md"],
      "loomcode.config.json": records["loomcode.config.json"] ?? CONTENTS["loomcode.config.json"],
    }),
  );
}

describe("app/approve", () => {
  it("approves the three locked files on an approval branch and merges a pull request into the active release branch", async () => {
    const { fs, git, github, deps } = setup();
    const result = await approveProject(deps, `${ROOT}/nested/dir`);

    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.root, ROOT);
    assert.equal(result.baseBranch, "release/v0.1.0");
    assert.equal(result.remote, "origin");
    assert.equal(result.recordPath, APPROVAL_FILE);
    assert.equal(result.branch, APPROVAL_BRANCH);
    assert.equal(result.committed, true);
    assert.equal(result.merged, true);
    assert.equal(result.prUrl, "https://github.com/acme/demo/pull/1");
    assert.deepEqual(result.warnings, []);
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), expectedRecordText());

    const parsed = parseApprovalRecord(fs.file(`${ROOT}/${APPROVAL_FILE}`) ?? "");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(result.files, parsed.record.files);

    assert.deepEqual(git.calls.commitFile, [
      { cwd: ROOT, path: APPROVAL_FILE, message: "chore: record LoomCode approval" },
    ]);
    assert.deepEqual(git.calls.createAndSwitchBranch, [
      { cwd: ROOT, branch: APPROVAL_BRANCH, startRef: "refs/heads/release/v0.1.0" },
    ]);
    assert.deepEqual(git.calls.pushBranch, [
      { cwd: ROOT, remote: "origin", branch: APPROVAL_BRANCH },
    ]);
    assert.deepEqual(github.calls.createPullRequest, [
      {
        cwd: ROOT,
        input: {
          repository: "acme/demo",
          head: APPROVAL_BRANCH,
          base: "release/v0.1.0",
          title: "chore: record LoomCode approval",
          body: "Records content-hash approval of `docs/requirements.md`, `docs/architecture.md`, and `loomcode.config.json` in `loomcode.approvals.json`.\n",
        },
      },
    ]);
    assert.deepEqual(github.calls.mergePullRequest, [
      {
        cwd: ROOT,
        input: { repository: "acme/demo", number: 1, expectedHeadOid: "commit-1" },
      },
    ]);
    assert.equal(git.currentBranch, "release/v0.1.0");
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), false);
  });

  it("falls back to main when no release branch exists", async () => {
    const { git, deps } = setup({ branchNames: ["main"], currentBranch: "main" });
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.baseBranch, "main");
    assert.deepEqual(git.calls.pushBranch, [
      { cwd: ROOT, remote: "origin", branch: APPROVAL_BRANCH },
    ]);
  });

  it("ignores release branch names with invalid version components", async () => {
    const { git, deps } = setup({
      branchNames: ["main", "release/v0.01.0"],
      currentBranch: "main",
    });
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.baseBranch, "main");
    assert.deepEqual(git.calls.pushBranch, [
      { cwd: ROOT, remote: "origin", branch: APPROVAL_BRANCH },
    ]);
  });

  it("fails closed when multiple release branches exist", async () => {
    const { fs, git, deps } = setup({
      branchNames: ["main", "release/v0.2.0", "release/v0.1.0"],
      currentBranch: "release/v0.1.0",
    });
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /multiple release branches/i);
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("rejects detached HEAD, wrong branch, and dirty working trees without writing", async () => {
    const cases: Array<[SetupOptions, RegExp]> = [
      [{ currentBranch: null }, /detached/i],
      [
        { branchNames: ["main"], currentBranch: "main", contents: {} },
        /active base branch|release/i,
      ],
      [
        { workingTreeChanges: [{ path: "notes.txt", kind: "modified" }] },
        /outside the planning\/init allowlist.*notes\.txt/i,
      ],
    ];
    for (const [options, pattern] of cases) {
      let adjusted = options;
      if (options.currentBranch === "main" && options.branchNames?.[0] === "main") {
        adjusted = { ...options, branchNames: ["main", "release/v0.1.0"], currentBranch: "main" };
      }
      const { fs, git, deps } = setup(adjusted);
      const result = await approveProject(deps, ROOT);
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.match(result.message, pattern);
      assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
      assert.equal(git.calls.commitFile.length, 0);
      assert.equal(git.calls.pushBranch.length, 0);
    }
  });

  it("fails closed on missing target files and invalid config", async () => {
    const missingFs = new InMemoryFs();
    missingFs.seedDir(ROOT);
    missingFs.seedFile(`${ROOT}/loomcode.config.json`, CONTENTS["loomcode.config.json"]);
    const missingGit = new InMemoryGit(ROOT, [GITHUB_URL], {
      currentBranch: "release/v0.1.0",
      branchNames: ["main", "release/v0.1.0"],
      refs: {
        "refs/heads/release/v0.1.0": "base-sha",
        "refs/remotes/origin/release/v0.1.0": "base-sha",
      },
    });
    const missing = await approveProject(
      { fs: missingFs, git: missingGit, github: new InMemoryGitHub() },
      ROOT,
    );
    assert.equal(missing.ok, false);
    if (missing.ok) return;
    assert.match(missing.message, /docs\/requirements\.md/);
    assert.equal(missingFs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);

    const badConfig = setup({ configText: "{ not json" });
    const invalid = await approveProject(badConfig.deps, ROOT);
    assert.equal(invalid.ok, false);
    if (invalid.ok) return;
    assert.match(invalid.message, /invalid.*loomcode\.config\.json/i);
    assert.equal(badConfig.fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
    assert.equal(badConfig.git.calls.commitFile.length, 0);
  });

  it("fails clearly outside a Git repository", async () => {
    const fs = new InMemoryFs();
    fs.seedDir(ROOT);
    const git = new InMemoryGit(null, []);
    const deps = { fs, git, github: new InMemoryGitHub() };
    const approve = await approveProject(deps, ROOT);
    assert.equal(approve.ok, false);
    if (!approve.ok) assert.match(approve.message, /not a git repository/i);
    const check = await checkApproval(deps, ROOT);
    assert.equal(check.ok, false);
    if (!check.ok) assert.match(check.message, /not a git repository/i);
  });

  it("rejects target files whose working-tree content differs from HEAD without a visible local change", async () => {
    const { fs, git, github, deps } = setup();
    fs.seedFile(`${ROOT}/docs/requirements.md`, "# Requirements edited\n");
    git.dirtyFiles.add("docs/requirements.md");
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(
      result.message,
      /docs\/requirements\.md in the working tree does not match HEAD; commit or restore it/,
    );
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(github.calls.createPullRequest.length, 0);
  });

  it("derives draft, approved, and stale states and reports drifted files", async () => {
    const { fs, deps } = setup();
    const draft = await checkApproval(deps, ROOT);
    assert.equal(draft.ok, true);
    if (!draft.ok) return;
    assert.equal(draft.status, "draft");
    assert.deepEqual(draft.drifted, []);

    await approveProject(deps, ROOT);
    const approved = await checkApproval(deps, `${ROOT}/subdir`);
    assert.equal(approved.ok, true);
    if (!approved.ok) return;
    assert.equal(approved.status, "approved");
    assert.deepEqual(approved.drifted, []);

    fs.seedFile(`${ROOT}/docs/architecture.md`, "# Architecture changed\n");
    const stale = await checkApproval(deps, ROOT);
    assert.equal(stale.ok, true);
    if (!stale.ok) return;
    assert.equal(stale.status, "stale");
    assert.deepEqual(stale.drifted, ["docs/architecture.md"]);

    fs.removeFile(`${ROOT}/docs/architecture.md`);
    const missing = await checkApproval(deps, ROOT);
    assert.equal(missing.ok, true);
    if (!missing.ok) return;
    assert.equal(missing.status, "stale");
    assert.deepEqual(missing.drifted, ["docs/architecture.md"]);
  });

  it("does not treat docs/backlog.md changes or removal as approval drift", async () => {
    const { fs, deps } = setup();
    assert.equal((await approveProject(deps, ROOT)).ok, true);

    fs.seedFile(`${ROOT}/docs/backlog.md`, "# Backlog changed\n");
    const changed = await checkApproval(deps, ROOT);
    assert.equal(changed.ok, true);
    if (!changed.ok) return;
    assert.equal(changed.status, "approved");
    assert.deepEqual(changed.drifted, []);

    fs.removeFile(`${ROOT}/docs/backlog.md`);
    const removed = await checkApproval(deps, ROOT);
    assert.equal(removed.ok, true);
    if (!removed.ok) return;
    assert.equal(removed.status, "approved");
    assert.deepEqual(removed.drifted, []);
  });

  it("fails closed on a legacy four-key approval record and replaces it cleanly when re-approved", async () => {
    const { fs, git, deps } = setup();
    const legacyFiles = {
      ...createApprovalRecord(CONTENTS).files,
      "docs/backlog.md": sha256NormalizedHex("# Backlog\n"),
    };
    const legacyText = `${JSON.stringify({ schemaVersion: 1, files: legacyFiles }, null, 2)}\n`;
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, legacyText);
    git.trackedFiles.add(APPROVAL_FILE);

    const check = await checkApproval(deps, ROOT);
    assert.equal(check.ok, false);
    if (check.ok) return;
    assert.match(
      check.message,
      /invalid loomcode\.approvals\.json.*unknown path\(s\): docs\/backlog\.md/i,
    );

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.committed, true);
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), expectedRecordText());
    const parsed = parseApprovalRecord(fs.file(`${ROOT}/${APPROVAL_FILE}`) ?? "");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.deepEqual(Object.keys(parsed.record.files), [...APPROVAL_TARGETS]);

    const after = await checkApproval(deps, ROOT);
    assert.equal(after.ok, true);
    if (!after.ok) return;
    assert.equal(after.status, "approved");
  });

  it("fails closed on a corrupted approval record", async () => {
    const { fs, deps } = setup();
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, "{ not json");
    const result = await checkApproval(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /invalid loomcode\.approvals\.json/i);
  });

  it("re-approving changed files replaces the recorded hashes", async () => {
    const { fs, git, deps } = setup();
    assert.equal((await approveProject(deps, ROOT)).ok, true);
    fs.seedFile(`${ROOT}/docs/requirements.md`, "# Requirements v2\n");
    assert.equal((await checkApproval(deps, ROOT)).ok, true);

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.committed, true);
    assert.equal(
      fs.file(`${ROOT}/${APPROVAL_FILE}`),
      expectedRecordText({
        "docs/requirements.md": "# Requirements v2\n",
      }),
    );
    const check = await checkApproval(deps, ROOT);
    assert.equal(check.ok, true);
    if (!check.ok) return;
    assert.equal(check.status, "approved");
    assert.equal(git.calls.commitFile.length, 2);
    assert.equal(git.calls.pushBranch.length, 2);
  });

  it("is idempotent when the record is already committed on the base branch", async () => {
    const { fs, git, github, deps } = setup();
    assert.equal((await approveProject(deps, ROOT)).ok, true);
    const writes = fs.writeLog.length;

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.committed, false);
    assert.equal(result.merged, false);
    assert.equal(result.prUrl, null);
    assert.equal(result.branch, APPROVAL_BRANCH);
    assert.equal(fs.writeLog.length, writes);
    assert.equal(git.calls.commitFile.length, 1);
    assert.equal(git.calls.pushBranch.length, 1);
    assert.equal(github.calls.mergePullRequest.length, 1);
  });

  it("treats a CRLF-checked-out approval record as unchanged", async () => {
    const { fs, git, deps } = setup();
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText().replace(/\n/g, "\r\n"));
    git.trackedFiles.add(APPROVAL_FILE);
    const writes = fs.writeLog.length;

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.committed, false);
    assert.equal(result.merged, false);
    assert.equal(fs.writeLog.length, writes);
    assert.equal(git.calls.commitFile.length, 0);
  });

  it("keeps the local commit after a push failure so a retry only pushes", async () => {
    const { fs, git, deps } = setup({
      changedPaths: { "base-sha...commit-1": [APPROVAL_FILE] },
    });
    git.pushError = "network down";
    const first = await approveProject(deps, ROOT);
    assert.equal(first.ok, false);
    if (first.ok) return;
    assert.match(first.message, /push.*network down/i);
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), expectedRecordText());
    assert.equal(git.calls.commitFile.length, 1);
    assert.equal(git.calls.pushBranch.length, 1);

    git.pushError = null;
    const second = await approveProject(deps, ROOT);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.committed, false);
    assert.equal(git.calls.commitFile.length, 1);
    assert.equal(git.calls.pushBranch.length, 2);
  });

  it("restores the previous approval file when committing fails", async () => {
    const fresh = setup();
    fresh.git.commitError = "hook failed";
    const first = await approveProject(fresh.deps, ROOT);
    assert.equal(first.ok, false);
    if (first.ok) return;
    assert.match(first.message, /commit.*hook failed/i);
    assert.equal(fresh.fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
    assert.equal(fresh.git.calls.pushBranch.length, 0);

    const existing = setup();
    existing.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, "old record\n");
    existing.git.trackedFiles.add(APPROVAL_FILE);
    existing.git.commitError = "hook failed";
    const second = await approveProject(existing.deps, ROOT);
    assert.equal(second.ok, false);
    if (second.ok) return;
    assert.equal(existing.fs.file(`${ROOT}/${APPROVAL_FILE}`), "old record\n");
    assert.equal(existing.git.calls.pushBranch.length, 0);
  });

  it("reports a greenfield config drift as stale after checks are populated", async () => {
    const { fs, deps } = setup({ contents: {} });
    assert.equal((await approveProject(deps, ROOT)).ok, true);
    const updatedConfig = serializeConfig({
      ...createDefaultConfig(),
      checks: [{ name: "test", kind: "test", command: "cargo test" }],
    });
    fs.seedFile(`${ROOT}/loomcode.config.json`, updatedConfig);

    const result = await checkApproval(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.status, "stale");
    assert.deepEqual(result.drifted, ["loomcode.config.json"]);
  });

  it("pushes to the unique GitHub remote instead of hardcoding origin", async () => {
    const { git, deps } = setup({
      remotes: [{ name: "upstream", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] }],
    });
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.remote, "upstream");
    assert.deepEqual(git.calls.pushBranch, [
      { cwd: ROOT, remote: "upstream", branch: APPROVAL_BRANCH },
    ]);
    assert.deepEqual(git.calls.getBranchNames, [{ cwd: ROOT, remote: "upstream" }]);
  });

  it("fails closed when fetching the selected remote fails", async () => {
    const { fs, git, deps } = setup();
    git.fetchError = "network down";
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /fetch.*network down/i);
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
    assert.equal(git.calls.getBranchNames.length, 0);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("fails closed on missing, non-GitHub, or ambiguous GitHub remotes before writing", async () => {
    const cases: Array<[GitRemote[], RegExp]> = [
      [[], /no github remote/i],
      [
        [
          {
            name: "origin",
            fetchUrls: ["/local/repo.git"],
            pushUrls: ["/local/repo.git"],
          },
        ],
        /no github remote/i,
      ],
      [
        [
          {
            name: "origin",
            fetchUrls: [GITHUB_URL],
            pushUrls: ["https://gitlab.com/acme/demo.git"],
          },
        ],
        /no github remote/i,
      ],
      [
        [
          {
            name: "origin",
            fetchUrls: [GITHUB_URL],
            pushUrls: [GITHUB_URL, "https://gitlab.com/acme/demo.git"],
          },
        ],
        /no github remote/i,
      ],
      [
        [
          { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
          {
            name: "upstream",
            fetchUrls: ["https://github.com/acme/other.git"],
            pushUrls: ["https://github.com/acme/other.git"],
          },
        ],
        /multiple github remotes/i,
      ],
    ];
    for (const [remotes, pattern] of cases) {
      const { fs, git, deps } = setup({ remotes });
      const result = await approveProject(deps, ROOT);
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.match(result.message, pattern);
      assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
      assert.equal(git.calls.commitFile.length, 0);
      assert.equal(git.calls.pushBranch.length, 0);
    }
  });

  it("rejects symlink or directory approval paths without writing outside the repository", async () => {
    const symlink = setup();
    symlink.fs.seedSymlink(`${ROOT}/${APPROVAL_FILE}`, "/outside/approval.json");
    const result = await approveProject(symlink.deps, ROOT);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.message, /regular file.*symlink/i);
    assert.equal(symlink.fs.symlinks.has(`${ROOT}/${APPROVAL_FILE}`), true);
    assert.equal(symlink.fs.file("/outside/approval.json"), undefined);
    assert.equal(symlink.fs.writeLog.length, 0);
    assert.equal(symlink.git.calls.commitFile.length, 0);
    assert.equal(symlink.git.calls.pushBranch.length, 0);

    const directory = setup();
    directory.fs.seedDir(`${ROOT}/${APPROVAL_FILE}`);
    const directoryResult = await approveProject(directory.deps, ROOT);
    assert.equal(directoryResult.ok, false);
    if (!directoryResult.ok) assert.match(directoryResult.message, /regular file.*directory/i);
    assert.equal(directory.fs.writeLog.length, 0);

    const target = setup();
    target.fs.seedSymlink(`${ROOT}/docs/requirements.md`, "/outside/requirements.md");
    const targetResult = await approveProject(target.deps, ROOT);
    assert.equal(targetResult.ok, false);
    if (!targetResult.ok) {
      assert.match(targetResult.message, /docs\/requirements\.md.*regular file/i);
    }
    assert.equal(target.fs.writeLog.length, 0);

    const ancestor = setup();
    for (const targetPath of ["docs/requirements.md", "docs/architecture.md"]) {
      ancestor.fs.removeFile(`${ROOT}/${targetPath}`);
    }
    ancestor.fs.seedSymlink(`${ROOT}/docs`, "/outside/docs");
    const ancestorResult = await approveProject(ancestor.deps, ROOT);
    assert.equal(ancestorResult.ok, false);
    if (!ancestorResult.ok) {
      assert.match(ancestorResult.message, /docs\/requirements\.md.*regular file.*symlink/i);
    }
    assert.equal(ancestor.fs.writeLog.length, 0);
    assert.equal(ancestor.git.calls.commitFile.length, 0);
  });

  it("fails closed when an approval target is not tracked by Git", async () => {
    const { fs, git, deps } = setup({
      trackedFiles: APPROVAL_TARGETS.filter((target) => target !== "docs/requirements.md"),
    });
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /docs\/requirements\.md.*not tracked/i);
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("fails closed on symlink approval records and targets during status checks", async () => {
    const { fs, deps } = setup();
    fs.seedSymlink(`${ROOT}/${APPROVAL_FILE}`, "/outside/approval.json");
    const result = await checkApproval(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /invalid loomcode\.approvals\.json.*regular file/i);

    const ancestor = setup();
    for (const targetPath of ["docs/requirements.md", "docs/architecture.md"]) {
      ancestor.fs.removeFile(`${ROOT}/${targetPath}`);
    }
    ancestor.fs.seedSymlink(`${ROOT}/docs`, "/outside/docs");
    const ancestorResult = await checkApproval(ancestor.deps, ROOT);
    assert.equal(ancestorResult.ok, false);
    if (ancestorResult.ok) return;
    assert.match(ancestorResult.message, /docs\/requirements\.md.*regular file.*symlink/i);
  });

  it("fails closed when an identical approval record is untracked", async () => {
    const { fs, git, deps } = setup();
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /loomcode\.approvals\.json.*not tracked/i);
    assert.equal(
      git.calls.isFileTracked.some((call) => call.path === APPROVAL_FILE),
      true,
    );
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);

    const check = await checkApproval(deps, ROOT);
    assert.equal(check.ok, false);
    if (check.ok) return;
    assert.match(check.message, /loomcode\.approvals\.json.*not committed/i);
  });

  it("fails closed when an approved target is not committed clean", async () => {
    const { git, deps } = setup();
    assert.equal((await approveProject(deps, ROOT)).ok, true);
    git.dirtyFiles.add("docs/architecture.md");
    const dirty = await checkApproval(deps, ROOT);
    assert.equal(dirty.ok, false);
    if (dirty.ok) return;
    assert.match(
      dirty.message,
      /docs\/architecture\.md is not committed to the current branch; commit it before relying on approval/,
    );

    const untracked = setup();
    assert.equal((await approveProject(untracked.deps, ROOT)).ok, true);
    untracked.git.trackedFiles.delete("docs/requirements.md");
    const untrackedResult = await checkApproval(untracked.deps, ROOT);
    assert.equal(untrackedResult.ok, false);
    if (untrackedResult.ok) return;
    assert.match(
      untrackedResult.message,
      /docs\/requirements\.md is not committed to the current branch/,
    );
  });

  it("fails closed when the approval record does not match HEAD", async () => {
    const { git, deps } = setup();
    assert.equal((await approveProject(deps, ROOT)).ok, true);
    git.dirtyFiles.add(APPROVAL_FILE);
    const result = await checkApproval(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /loomcode\.approvals\.json.*not committed/i);
  });

  it("reuses an open approval pull request after a merge failure and keeps the head commit", async () => {
    const { fs, git, github, deps } = setup({
      changedPaths: { "base-sha...commit-1": [APPROVAL_FILE] },
    });
    github.mergeError = "review required";
    const first = await approveProject(deps, ROOT);
    assert.equal(first.ok, false);
    if (first.ok) return;
    assert.match(first.message, /pull request .* was not merged: review required/i);
    assert.equal(git.calls.commitFile.length, 1);
    assert.equal(git.calls.pushBranch.length, 1);
    assert.equal(github.calls.createPullRequest.length, 1);
    assert.equal(github.calls.mergePullRequest.length, 1);
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), true);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), true);

    github.mergeError = null;
    const second = await approveProject(deps, ROOT);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.committed, false);
    assert.equal(second.merged, true);
    assert.equal(second.prUrl, "https://github.com/acme/demo/pull/1");
    assert.equal(git.calls.commitFile.length, 1);
    assert.equal(git.calls.pushBranch.length, 2);
    assert.equal(github.calls.createPullRequest.length, 1);
    assert.equal(github.calls.mergePullRequest.length, 2);
    assert.equal(github.calls.updatePullRequest.length, 1);
    assert.deepEqual(github.calls.updatePullRequest[0]?.input, {
      repository: "acme/demo",
      number: 1,
      title: "chore: record LoomCode approval",
      body: "Records content-hash approval of `docs/requirements.md`, `docs/architecture.md`, and `loomcode.config.json` in `loomcode.approvals.json`.\n",
    });
    assert.deepEqual(
      github.calls.mergePullRequest.map((call) => call.input.expectedHeadOid),
      ["commit-1", "commit-1"],
    );
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), false);
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), expectedRecordText());
  });

  it("reports pull request lookup and creation failures after pushing the approval branch", async () => {
    const lookup = setup();
    lookup.github.findError = "gh unavailable";
    const lookupResult = await approveProject(lookup.deps, ROOT);
    assert.equal(lookupResult.ok, false);
    if (lookupResult.ok) return;
    assert.match(lookupResult.message, /pushed but querying pull requests failed: gh unavailable/);
    assert.equal(lookup.git.calls.pushBranch.length, 1);
    assert.equal(lookup.github.calls.createPullRequest.length, 0);

    const create = setup();
    create.github.createError = "permission denied";
    const createResult = await approveProject(create.deps, ROOT);
    assert.equal(createResult.ok, false);
    if (createResult.ok) return;
    assert.match(
      createResult.message,
      /pushed but opening a pull request failed: permission denied/,
    );
    assert.equal(create.git.calls.commitFile.length, 1);
    assert.equal(create.github.calls.mergePullRequest.length, 0);
  });

  it("reports failures after the approval pull request was merged", async () => {
    const fetchFailure = setup();
    const originalFetch = fetchFailure.git.fetchRemote.bind(fetchFailure.git);
    let fetchCalls = 0;
    fetchFailure.git.fetchRemote = async (cwd, remote) => {
      fetchCalls += 1;
      if (fetchCalls === 2) {
        throw new Error("network after merge");
      }
      return originalFetch(cwd, remote);
    };
    const fetchResult = await approveProject(fetchFailure.deps, ROOT);
    assert.equal(fetchResult.ok, false);
    if (fetchResult.ok) return;
    assert.match(
      fetchResult.message,
      /pull request .* was merged, but fetching origin failed: network after merge/,
    );
    assert.equal(fetchFailure.git.calls.pushBranch.length, 1);

    const syncFailure = setup();
    const originalSync = syncFailure.git.syncBranchFromRemote.bind(syncFailure.git);
    let syncCalls = 0;
    syncFailure.git.syncBranchFromRemote = async (cwd, remote, branch) => {
      syncCalls += 1;
      if (syncCalls === 2) {
        throw new Error("sync broke");
      }
      return originalSync(cwd, remote, branch);
    };
    const syncResult = await approveProject(syncFailure.deps, ROOT);
    assert.equal(syncResult.ok, false);
    if (syncResult.ok) return;
    assert.match(
      syncResult.message,
      /pull request .* was merged, but updating local release\/v0\.1\.0 failed: sync broke/,
    );
  });

  it("reports branch cleanup warnings after merging without failing approval", async () => {
    const { git, github, deps } = setup();
    git.deleteBranchError = "local branch locked";
    git.deleteRemoteError = "remote branch locked";
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.merged, true);
    assert.equal(result.warnings.length, 2);
    assert.match(
      result.warnings[0] ?? "",
      /Failed to delete local loomcode\/approval: local branch locked/,
    );
    assert.match(
      result.warnings[1] ?? "",
      /Failed to delete remote origin\/loomcode\/approval: remote branch locked/,
    );
    assert.equal(github.calls.mergePullRequest.length, 1);
  });

  it("fast-forwards a lingering merged remote approval branch on re-approval", async () => {
    const { fs, git, github, deps } = setup();
    git.deleteRemoteError = "remote branch locked";
    const first = await approveProject(deps, ROOT);
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.merged, true);
    assert.equal(git.refs.get("refs/remotes/origin/loomcode/approval"), "commit-1");

    git.reachableShas.add("commit-1");
    fs.seedFile(`${ROOT}/docs/requirements.md`, "# Requirements v2\n");
    const second = await approveProject(deps, ROOT);
    assert.equal(second.ok, true);
    if (!second.ok) return;
    assert.equal(second.merged, true);
    assert.equal(second.prUrl, "https://github.com/acme/demo/pull/2");
    assert.ok(
      second.warnings.some((warning) =>
        warning.startsWith("Failed to delete merged remote origin/loomcode/approval"),
      ),
    );
    assert.equal(git.refs.get("refs/remotes/origin/loomcode/approval"), "commit-2");
    assert.equal(git.calls.commitFile.length, 2);
    assert.equal(git.calls.pushBranch.length, 2);
    assert.equal(github.calls.createPullRequest.length, 2);
  });

  it("cleans up merged approval branches left behind by earlier runs", async () => {
    const clean = setup({
      refs: {
        "refs/heads/loomcode/approval": "base-sha",
        "refs/remotes/origin/loomcode/approval": "base-sha",
      },
    });
    const result = await approveProject(clean.deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.warnings, []);
    assert.equal(clean.git.calls.deleteLocalBranch.length, 2);
    assert.equal(clean.git.calls.deleteRemoteBranch.length, 2);
    assert.equal(clean.git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(clean.git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), false);

    const locked = setup({
      refs: { "refs/heads/loomcode/approval": "base-sha" },
    });
    locked.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    locked.git.trackedFiles.add(APPROVAL_FILE);
    locked.git.deleteBranchError = "local branch locked";
    const lockedResult = await approveProject(locked.deps, ROOT);
    assert.equal(lockedResult.ok, true);
    if (!lockedResult.ok) return;
    assert.equal(lockedResult.merged, false);
    assert.equal(lockedResult.prUrl, null);
    assert.ok(
      lockedResult.warnings.includes(
        "Failed to delete merged local loomcode/approval: local branch locked",
      ),
    );
    assert.equal(locked.git.calls.deleteLocalBranch.length, 1);
    assert.equal(locked.github.calls.createPullRequest.length, 0);
  });

  it("reuses a remote-only approval branch and its existing commit", async () => {
    const { fs, git, github, deps } = setup({
      refs: { "refs/remotes/origin/loomcode/approval": "pending-sha" },
      changedPaths: { "base-sha...pending-sha": [APPROVAL_FILE] },
    });
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    git.trackedFiles.add(APPROVAL_FILE);
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.committed, false);
    assert.equal(result.merged, true);
    assert.deepEqual(git.calls.createAndSwitchBranch, [
      {
        cwd: ROOT,
        branch: APPROVAL_BRANCH,
        startRef: "refs/remotes/origin/loomcode/approval",
      },
    ]);
    assert.equal(git.calls.commitFile.length, 0);
    assert.deepEqual(github.calls.mergePullRequest, [
      {
        cwd: ROOT,
        input: {
          repository: "acme/demo",
          number: 1,
          expectedHeadOid: "pending-sha",
        },
      },
    ]);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), false);
  });

  it("keeps current base approval hashes when a reused pending branch did not change locked targets", async () => {
    const { fs, git, github, deps } = setup({
      contents: { "docs/requirements.md": "# Requirements current\n" },
      refs: { "refs/remotes/origin/loomcode/approval": "pending-sha" },
      changedPaths: { "base-sha...pending-sha": [APPROVAL_FILE] },
    });
    const createAndSwitch = git.createAndSwitchBranch.bind(git);
    git.createAndSwitchBranch = async (cwd, branch, startRef) => {
      await createAndSwitch(cwd, branch, startRef);
      fs.seedFile(`${ROOT}/docs/requirements.md`, "# Requirements old\n");
    };
    const merge = github.mergePullRequest.bind(github);
    github.mergePullRequest = async (cwd, input) => {
      await merge(cwd, input);
      fs.seedFile(`${ROOT}/docs/requirements.md`, "# Requirements current\n");
    };

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.merged, true);
    assert.equal(
      fs.file(`${ROOT}/${APPROVAL_FILE}`),
      expectedRecordText({ "docs/requirements.md": "# Requirements current\n" }),
    );
  });

  it("cleans up a newly created local branch when pending record recomputation fails", async () => {
    const makeFixture = () => {
      const fixture = setup({
        refs: { "refs/remotes/origin/loomcode/approval": "pending-sha" },
        changedPaths: { "base-sha...pending-sha": [APPROVAL_FILE, "docs/requirements.md"] },
      });
      const createAndSwitch = fixture.git.createAndSwitchBranch.bind(fixture.git);
      fixture.git.createAndSwitchBranch = async (cwd, branch, startRef) => {
        await createAndSwitch(cwd, branch, startRef);
        fixture.fs.removeFile(`${ROOT}/docs/requirements.md`);
      };
      return fixture;
    };

    const clean = makeFixture();
    const result = await approveProject(clean.deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /Cannot approve: missing required file docs\/requirements\.md/);
    assert.equal(result.message.includes("Cleanup issues"), false);
    assert.equal(clean.git.currentBranch, "release/v0.1.0");
    assert.equal(clean.git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.deepEqual(clean.git.calls.deleteLocalBranch, [{ cwd: ROOT, branch: APPROVAL_BRANCH }]);

    const blocked = makeFixture();
    blocked.git.deleteBranchError = "branch locked";
    const blockedResult = await approveProject(blocked.deps, ROOT);
    assert.equal(blockedResult.ok, false);
    if (blockedResult.ok) return;
    assert.match(
      blockedResult.message,
      /Cleanup issues: deleting local loomcode\/approval failed: branch locked\./,
    );
  });

  it("fails cleanly when the approval branch cannot be prepared or returned from", async () => {
    const prepare = setup();
    prepare.git.createAndSwitchError = "branch lock";
    const prepareResult = await approveProject(prepare.deps, ROOT);
    assert.equal(prepareResult.ok, false);
    if (prepareResult.ok) return;
    assert.match(
      prepareResult.message,
      /Failed to prepare approval branch 'loomcode\/approval': branch lock/,
    );
    assert.equal(prepare.fs.writeLog.length, 0);
    assert.equal(prepare.git.calls.pushBranch.length, 0);

    const stuck = setup();
    stuck.git.switchError = "checkout blocked";
    const stuckResult = await approveProject(stuck.deps, ROOT);
    assert.equal(stuckResult.ok, false);
    if (stuckResult.ok) return;
    assert.match(
      stuckResult.message,
      /Approval commit exists on loomcode\/approval but returning to release\/v0\.1\.0 failed: checkout blocked/,
    );
    assert.equal(stuck.git.calls.commitFile.length, 1);
    assert.equal(stuck.git.calls.pushBranch.length, 0);
  });

  it("restores the branch record when a re-approval commit fails", async () => {
    const { fs, git, github, deps } = setup({
      changedPaths: { "base-sha...commit-1": [APPROVAL_FILE] },
    });
    github.mergeError = "review required";
    const first = await approveProject(deps, ROOT);
    assert.equal(first.ok, false);
    const oldRecord = expectedRecordText();
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), oldRecord);
    github.mergeError = null;
    git.commitError = "hook failed";
    fs.seedFile(`${ROOT}/docs/requirements.md`, "# Requirements v2\n");

    const second = await approveProject(deps, ROOT);
    assert.equal(second.ok, false);
    if (second.ok) return;
    assert.match(
      second.message,
      /Failed to commit loomcode\.approvals\.json on loomcode\/approval: hook failed/,
    );
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), oldRecord);
    assert.equal(git.calls.commitFile.length, 2);
    assert.equal(git.calls.pushBranch.length, 1);
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), true);
  });

  it("fails cleanly when the approval branch commit cannot be resolved", async () => {
    const { fs, git, deps } = setup();
    const originalResolve = git.resolveRef.bind(git);
    git.resolveRef = async (cwd, ref) => {
      if (ref === `refs/heads/${APPROVAL_BRANCH}` && git.calls.commitFile.length > 0) {
        return null;
      }
      return originalResolve(cwd, ref);
    };
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /Cannot resolve approval branch 'loomcode\/approval'/);
    assert.equal(result.message.includes("Unable to return"), false);
    assert.equal(git.currentBranch, "release/v0.1.0");
    assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), expectedRecordText());
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("refuses pending approval branches that contain changes outside the approval record", async () => {
    const remoteOnly = setup({
      refs: { "refs/remotes/origin/loomcode/approval": "evil-sha" },
      changedPaths: { "base-sha...evil-sha": [APPROVAL_FILE, "evil.txt"] },
    });
    const remoteResult = await approveProject(remoteOnly.deps, ROOT);
    assert.equal(remoteResult.ok, false);
    if (remoteResult.ok) return;
    assert.match(remoteResult.message, /changes outside the approval allowlist \(evil\.txt\)/);
    assert.equal(remoteOnly.git.calls.createAndSwitchBranch.length, 0);
    assert.equal(remoteOnly.git.calls.commitFile.length, 0);
    assert.equal(remoteOnly.git.calls.pushBranch.length, 0);
    assert.equal(remoteOnly.github.calls.mergePullRequest.length, 0);

    const localOnly = setup({
      refs: { "refs/heads/loomcode/approval": "evil-sha" },
      changedPaths: { "base-sha...evil-sha": ["nested/secret.txt"] },
    });
    const localResult = await approveProject(localOnly.deps, ROOT);
    assert.equal(localResult.ok, false);
    if (localResult.ok) return;
    assert.match(
      localResult.message,
      /local branch 'loomcode\/approval'.*changes outside the approval allowlist.*nested\/secret\.txt/,
    );
    assert.equal(localOnly.git.calls.switchBranch.length, 0);
    assert.equal(localOnly.git.calls.pushBranch.length, 0);

    const noRecord = setup({
      refs: { "refs/remotes/origin/loomcode/approval": "empty-sha" },
      changedPaths: { "base-sha...empty-sha": [] },
    });
    const noRecordResult = await approveProject(noRecord.deps, ROOT);
    assert.equal(noRecordResult.ok, false);
    if (noRecordResult.ok) return;
    assert.match(
      noRecordResult.message,
      /does not change any allowlisted path or loomcode\.approvals\.json/,
    );
  });

  it("rejects a pending branch whose approval record is not a regular file", async () => {
    const { fs, git, deps } = setup();
    const originalEntryKind = fs.entryKind.bind(fs);
    fs.entryKind = async (path) => {
      if (path === `${ROOT}/${APPROVAL_FILE}` && git.currentBranch === APPROVAL_BRANCH) {
        return "symlink";
      }
      return originalEntryKind(path);
    };
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(
      result.message,
      /loomcode\.approvals\.json on loomcode\/approval must be a regular file \(found symlink\)/,
    );
    assert.equal(git.currentBranch, "release/v0.1.0");
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("reports failures while inspecting pending approval branches", async () => {
    const { git, deps } = setup({
      refs: { "refs/remotes/origin/loomcode/approval": "pending-sha" },
    });
    git.getChangedPaths = async () => {
      throw new Error("diff exploded");
    };
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(
      result.message,
      /Cannot inspect pending remote branch 'origin\/loomcode\/approval' before merging: diff exploded/,
    );
  });

  it("reconciles local and remote approval branches instead of dead-ending retries", async () => {
    const originalAncestor = (git: InMemoryGit): InMemoryGit["isAncestor"] =>
      git.isAncestor.bind(git);

    const remoteAhead = setup({
      refs: {
        "refs/heads/loomcode/approval": "old-local",
        "refs/remotes/origin/loomcode/approval": "new-remote",
      },
      changedPaths: { "base-sha...new-remote": [APPROVAL_FILE] },
    });
    const baseAncestor = originalAncestor(remoteAhead.git);
    remoteAhead.git.isAncestor = async (cwd, ancestor, descendant) => {
      if (ancestor === "old-local" && descendant === "new-remote") return true;
      if (descendant === "base-sha") return ancestor === "base-sha";
      return baseAncestor(cwd, ancestor, descendant);
    };
    remoteAhead.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    remoteAhead.git.trackedFiles.add(APPROVAL_FILE);
    const remoteResult = await approveProject(remoteAhead.deps, ROOT);
    assert.equal(remoteResult.ok, true);
    if (!remoteResult.ok) return;
    assert.equal(remoteResult.committed, false);
    assert.equal(remoteResult.prUrl, "https://github.com/acme/demo/pull/1");
    assert.equal(
      remoteAhead.git.calls.deleteLocalBranch.some((call) => call.branch === APPROVAL_BRANCH),
      true,
    );
    assert.deepEqual(remoteAhead.git.calls.createAndSwitchBranch, [
      {
        cwd: ROOT,
        branch: APPROVAL_BRANCH,
        startRef: "refs/remotes/origin/loomcode/approval",
      },
    ]);
    assert.equal(remoteAhead.github.calls.mergePullRequest[0]?.input.expectedHeadOid, "new-remote");

    const localAhead = setup({
      refs: {
        "refs/heads/loomcode/approval": "new-local",
        "refs/remotes/origin/loomcode/approval": "old-remote",
      },
      changedPaths: { "base-sha...new-local": [APPROVAL_FILE] },
    });
    const localBaseAncestor = originalAncestor(localAhead.git);
    localAhead.git.isAncestor = async (cwd, ancestor, descendant) => {
      if (ancestor === "old-remote" && descendant === "new-local") return true;
      if (descendant === "base-sha") return ancestor === "base-sha";
      return localBaseAncestor(cwd, ancestor, descendant);
    };
    localAhead.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    localAhead.git.trackedFiles.add(APPROVAL_FILE);
    const localResult = await approveProject(localAhead.deps, ROOT);
    assert.equal(localResult.ok, true);
    if (!localResult.ok) return;
    assert.equal(localResult.committed, false);
    assert.equal(localAhead.git.calls.createAndSwitchBranch.length, 0);
    assert.equal(localAhead.github.calls.mergePullRequest[0]?.input.expectedHeadOid, "new-local");

    const diverged = setup({
      refs: {
        "refs/heads/loomcode/approval": "local-sha",
        "refs/remotes/origin/loomcode/approval": "remote-sha",
      },
    });
    const divergedBaseAncestor = originalAncestor(diverged.git);
    diverged.git.isAncestor = async (cwd, ancestor, descendant) => {
      if (descendant === "base-sha") return ancestor === "base-sha";
      return divergedBaseAncestor(cwd, ancestor, descendant);
    };
    const divergedResult = await approveProject(diverged.deps, ROOT);
    assert.equal(divergedResult.ok, false);
    if (divergedResult.ok) return;
    assert.match(divergedResult.message, /have diverged; delete one of them/);
    assert.equal(diverged.git.calls.switchBranch.length, 0);
    assert.equal(diverged.git.calls.createAndSwitchBranch.length, 0);
    assert.equal(diverged.git.calls.pushBranch.length, 0);
    assert.equal(diverged.github.calls.createPullRequest.length, 0);
  });

  it("handles failures while replacing a stale local approval branch", async () => {
    const setupRemoteAhead = (options: {
      deleteError?: string;
      createError?: string;
      restoreError?: string;
    }) => {
      const fixture = setup({
        refs: {
          "refs/heads/loomcode/approval": "old-local",
          "refs/remotes/origin/loomcode/approval": "new-remote",
        },
        changedPaths: { "base-sha...new-remote": [APPROVAL_FILE] },
      });
      const baseAncestor = fixture.git.isAncestor.bind(fixture.git);
      fixture.git.isAncestor = async (cwd, ancestor, descendant) => {
        if (ancestor === "old-local" && descendant === "new-remote") return true;
        if (descendant === "base-sha") return ancestor === "base-sha";
        return baseAncestor(cwd, ancestor, descendant);
      };
      fixture.git.deleteBranchError = options.deleteError ?? null;
      fixture.git.createAndSwitchError = options.createError ?? null;
      fixture.git.createBranchError = options.restoreError ?? null;
      return fixture;
    };

    const deleteFailed = setupRemoteAhead({ deleteError: "branch locked" });
    const deleteResult = await approveProject(deleteFailed.deps, ROOT);
    assert.equal(deleteResult.ok, false);
    if (deleteResult.ok) return;
    assert.match(deleteResult.message, /Cannot replace stale local branch.*branch locked/);
    assert.equal(deleteFailed.git.calls.createAndSwitchBranch.length, 0);
    assert.equal(deleteFailed.git.calls.pushBranch.length, 0);

    const switchFailed = setupRemoteAhead({ createError: "switch failed" });
    const switchResult = await approveProject(switchFailed.deps, ROOT);
    assert.equal(switchResult.ok, false);
    if (switchResult.ok) return;
    assert.match(switchResult.message, /Failed to update local branch.*switch failed/);
    assert.equal(switchFailed.git.refs.get(`refs/heads/${APPROVAL_BRANCH}`), "old-local");

    const restoreFailed = setupRemoteAhead({
      createError: "switch failed",
      restoreError: "restore failed",
    });
    const restoreResult = await approveProject(restoreFailed.deps, ROOT);
    assert.equal(restoreResult.ok, false);
    if (restoreResult.ok) return;
    assert.match(
      restoreResult.message,
      /Failed to update local branch.*switch failed; restoring the old local branch failed: restore failed\./,
    );
  });

  it("fails closed when a merged local approval branch cannot be deleted and a new approval is needed", async () => {
    const { git, deps } = setup({
      refs: { "refs/heads/loomcode/approval": "base-sha" },
    });
    git.deleteBranchError = "local branch locked";
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /already merged.*could not be deleted; delete it/);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 0);
    assert.equal(git.calls.createAndSwitchBranch.length, 0);
  });

  it("returns to the base branch and cleans up when branch operations fail after switching", async () => {
    const inspect = setup();
    const originalEntryKind = inspect.fs.entryKind.bind(inspect.fs);
    inspect.fs.entryKind = async (path) => {
      if (path === `${ROOT}/${APPROVAL_FILE}` && inspect.git.currentBranch === APPROVAL_BRANCH) {
        throw new Error("stat failed");
      }
      return originalEntryKind(path);
    };
    const inspectResult = await approveProject(inspect.deps, ROOT);
    assert.equal(inspectResult.ok, false);
    if (inspectResult.ok) return;
    assert.match(inspectResult.message, /Failed to inspect loomcode\.approvals\.json.*stat failed/);
    assert.equal(inspect.git.currentBranch, "release/v0.1.0");
    assert.equal(inspect.git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(inspect.git.calls.pushBranch.length, 0);

    const write = setup();
    write.fs.writeError = "disk full";
    const writeResult = await approveProject(write.deps, ROOT);
    assert.equal(writeResult.ok, false);
    if (writeResult.ok) return;
    assert.match(writeResult.message, /Failed to write loomcode\.approvals\.json.*disk full/);
    assert.equal(write.git.currentBranch, "release/v0.1.0");
    assert.equal(write.git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(write.git.calls.pushBranch.length, 0);

    const resolve = setup();
    const originalResolve = resolve.git.resolveRef.bind(resolve.git);
    resolve.git.resolveRef = async (cwd, ref) => {
      if (ref === `refs/heads/${APPROVAL_BRANCH}` && resolve.git.calls.commitFile.length > 0) {
        throw new Error("resolve failed");
      }
      return originalResolve(cwd, ref);
    };
    const resolveResult = await approveProject(resolve.deps, ROOT);
    assert.equal(resolveResult.ok, false);
    if (resolveResult.ok) return;
    assert.match(
      resolveResult.message,
      /Failed to resolve approval branch 'loomcode\/approval': resolve failed/,
    );
    assert.equal(resolve.git.currentBranch, "release/v0.1.0");
    assert.equal(resolve.git.calls.pushBranch.length, 0);
  });

  it("reports cleanup problems when returning to the base branch also fails", async () => {
    const { git, deps } = setup();
    git.commitError = "hook failed";
    git.switchError = "checkout blocked";
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /Failed to commit.*hook failed/);
    assert.match(
      result.message,
      /Cleanup issues: returning to release\/v0\.1\.0 failed: checkout blocked/,
    );
    assert.equal(git.calls.pushBranch.length, 0);
  });

  it("verifies that the approval record landed on the base branch after merge", async () => {
    const tampered = setup();
    const originalMerge = tampered.github.mergePullRequest.bind(tampered.github);
    tampered.github.mergePullRequest = async (cwd, input) => {
      await originalMerge(cwd, input);
      tampered.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, "tampered\n");
    };
    const tamperedResult = await approveProject(tampered.deps, ROOT);
    assert.equal(tamperedResult.ok, false);
    if (tamperedResult.ok) return;
    assert.match(tamperedResult.message, /was merged, but .*does not match the recorded approval/);
    assert.equal(tampered.github.calls.mergePullRequest.length, 1);

    const missing = setup();
    const originalMissingMerge = missing.github.mergePullRequest.bind(missing.github);
    missing.github.mergePullRequest = async (cwd, input) => {
      await originalMissingMerge(cwd, input);
      missing.fs.removeFile(`${ROOT}/${APPROVAL_FILE}`);
    };
    const missingResult = await approveProject(missing.deps, ROOT);
    assert.equal(missingResult.ok, false);
    if (missingResult.ok) return;
    assert.match(missingResult.message, /was merged, but .*is not a regular file/);

    const dirty = setup();
    const originalDirtyMerge = dirty.github.mergePullRequest.bind(dirty.github);
    dirty.github.mergePullRequest = async (cwd, input) => {
      await originalDirtyMerge(cwd, input);
      dirty.git.dirtyFiles.add(APPROVAL_FILE);
    };
    const dirtyResult = await approveProject(dirty.deps, ROOT);
    assert.equal(dirtyResult.ok, false);
    if (dirtyResult.ok) return;
    assert.match(dirtyResult.message, /was merged, but .*is not committed clean/);

    const unreadable = setup();
    const originalUnreadableMerge = unreadable.github.mergePullRequest.bind(unreadable.github);
    unreadable.github.mergePullRequest = async (cwd, input) => {
      await originalUnreadableMerge(cwd, input);
      const originalRead = unreadable.fs.readFile.bind(unreadable.fs);
      unreadable.fs.readFile = async (path) => {
        if (path === `${ROOT}/${APPROVAL_FILE}`) throw new Error("read failed");
        return originalRead(path);
      };
    };
    const unreadableResult = await approveProject(unreadable.deps, ROOT);
    assert.equal(unreadableResult.ok, false);
    if (unreadableResult.ok) return;
    assert.match(unreadableResult.message, /checking loomcode\.approvals\.json.*read failed/);

    const dirtyTarget = setup();
    const originalDirtyTargetMerge = dirtyTarget.github.mergePullRequest.bind(dirtyTarget.github);
    dirtyTarget.github.mergePullRequest = async (cwd, input) => {
      await originalDirtyTargetMerge(cwd, input);
      dirtyTarget.git.dirtyFiles.add("docs/requirements.md");
    };
    const dirtyTargetResult = await approveProject(dirtyTarget.deps, ROOT);
    assert.equal(dirtyTargetResult.ok, false);
    if (dirtyTargetResult.ok) return;
    assert.match(
      dirtyTargetResult.message,
      /was merged, but docs\/requirements\.md on .* is not committed clean/,
    );

    const staleTarget = setup();
    const originalStaleTargetMerge = staleTarget.github.mergePullRequest.bind(staleTarget.github);
    staleTarget.github.mergePullRequest = async (cwd, input) => {
      await originalStaleTargetMerge(cwd, input);
      staleTarget.fs.seedFile(`${ROOT}/docs/requirements.md`, "# Requirements advanced\n");
    };
    const staleTargetResult = await approveProject(staleTarget.deps, ROOT);
    assert.equal(staleTargetResult.ok, false);
    if (staleTargetResult.ok) return;
    assert.match(staleTargetResult.message, /was merged, but .*stale approval/);
  });

  it("refuses a remote whose fetch and push URLs point to different repositories", async () => {
    const { git, deps } = setup({
      remotes: [
        {
          name: "origin",
          fetchUrls: ["https://github.com/acme/demo.git"],
          pushUrls: ["https://github.com/acme/other.git"],
        },
      ],
    });
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /does not identify a single GitHub repository/);
    assert.equal(git.calls.fetchRemote.length, 0);
    assert.equal(git.calls.commitFile.length, 0);
  });

  it("bundles dirty and untracked allowlisted changes with the approval record in one commit", async () => {
    const { fs, git, github, deps } = setup({
      contents: { "docs/requirements.md": "# Requirements edited\n" },
      workingTreeChanges: [
        { path: "docs/requirements.md", kind: "modified" },
        { path: "docs/backlog.md", kind: "untracked" },
        { path: ".claude/settings.json", kind: "untracked" },
      ],
    });
    fs.seedFile(`${ROOT}/docs/backlog.md`, "# Backlog\n");
    fs.seedFile(`${ROOT}/.claude/settings.json`, '{"permissions":{}}\n');
    git.dirtyFiles.add("docs/requirements.md");
    git.trackedFiles.add("docs/backlog.md");

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.committed, true);
    assert.equal(result.merged, true);
    assert.equal(result.baseBranch, "release/v0.1.0");
    assert.equal(result.prUrl, "https://github.com/acme/demo/pull/1");
    assert.equal(
      fs.file(`${ROOT}/${APPROVAL_FILE}`),
      expectedRecordText({
        "docs/requirements.md": "# Requirements edited\n",
      }),
    );

    assert.equal(git.calls.commitFile.length, 0);
    assert.deepEqual(git.calls.commitPaths, [
      {
        cwd: ROOT,
        paths: [".claude/settings.json", "docs/backlog.md", "docs/requirements.md", APPROVAL_FILE],
        message: "chore: record LoomCode approval",
      },
    ]);
    assert.deepEqual(git.calls.createAndSwitchBranch, [
      { cwd: ROOT, branch: APPROVAL_BRANCH, startRef: "refs/heads/release/v0.1.0" },
    ]);
    assert.equal(github.calls.mergePullRequest.length, 1);
    assert.equal(git.calls.pushBranch.length, 1);
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), false);
  });

  it("bundles untracked allowlisted approval targets and hashes their working-tree content", async () => {
    const { fs, git, deps } = setup({
      trackedFiles: APPROVAL_TARGETS.filter((target) => target !== "docs/requirements.md"),
      contents: { "docs/requirements.md": "# New requirements\n" },
      workingTreeChanges: [{ path: "docs/requirements.md", kind: "untracked" }],
    });

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(
      fs.file(`${ROOT}/${APPROVAL_FILE}`),
      expectedRecordText({
        "docs/requirements.md": "# New requirements\n",
      }),
    );
    assert.deepEqual(git.calls.commitPaths[0]?.paths, ["docs/requirements.md", APPROVAL_FILE]);
  });

  it("bundles allowlisted changes even when the record already matches", async () => {
    const { fs, git, github, deps } = setup({
      trackedFiles: [...APPROVAL_TARGETS, APPROVAL_FILE],
      workingTreeChanges: [{ path: ".gitignore", kind: "untracked" }],
    });
    fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    fs.seedFile(`${ROOT}/.gitignore`, ".loomcode/\n");

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.committed, true);
    assert.equal(result.merged, true);
    assert.equal(git.calls.commitFile.length, 0);
    assert.deepEqual(git.calls.commitPaths[0]?.paths, [".gitignore", APPROVAL_FILE]);
    assert.equal(github.calls.createPullRequest.length, 1);
    assert.equal(github.calls.mergePullRequest.length, 1);
  });

  it("bundles deletion of an allowlisted non-target file", async () => {
    const { fs, git, deps } = setup({
      trackedFiles: [...APPROVAL_TARGETS, "docs/backlog.md"],
      workingTreeChanges: [{ path: "docs/backlog.md", kind: "deleted" }],
    });

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    assert.deepEqual(git.calls.commitPaths[0]?.paths, ["docs/backlog.md", APPROVAL_FILE]);
    assert.equal(fs.file(`${ROOT}/docs/backlog.md`), undefined);
  });

  it("fails closed before branch creation or writes for outside, conflicted, or symlinked changes", async () => {
    const cases: Array<{
      options: SetupOptions;
      seed?: (fs: InMemoryFs) => void;
      pattern: RegExp;
    }> = [
      {
        options: { workingTreeChanges: [{ path: "notes.txt", kind: "untracked" }] },
        pattern: /outside the planning\/init allowlist.*notes\.txt/i,
      },
      {
        options: {
          workingTreeChanges: [
            { path: "docs/backlog.md", kind: "modified" },
            { path: "docs/other.md", kind: "modified" },
          ],
        },
        pattern: /outside the planning\/init allowlist.*docs\/other\.md/i,
      },
      {
        options: { workingTreeChanges: [{ path: "docs/backlog.md", kind: "conflicted" }] },
        pattern: /unresolved conflicts.*docs\/backlog\.md/i,
      },
      {
        options: { workingTreeChanges: [{ path: ".gitignore", kind: "untracked" }] },
        seed: (fs) => fs.seedSymlink(`${ROOT}/.gitignore`, "/outside/ignore"),
        pattern: /\.gitignore.*must be a regular file.*symlink/i,
      },
    ];
    for (const testCase of cases) {
      const { fs, git, deps } = setup(testCase.options);
      testCase.seed?.(fs);
      const result = await approveProject(deps, ROOT);
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.match(result.message, testCase.pattern);
      assert.equal(git.calls.createAndSwitchBranch.length, 0);
      assert.equal(git.calls.commitFile.length, 0);
      assert.equal(git.calls.commitPaths.length, 0);
      assert.equal(git.calls.pushBranch.length, 0);
      assert.equal(fs.writeLog.length, 0);
      assert.equal(fs.file(`${ROOT}/${APPROVAL_FILE}`), undefined);
    }
  });

  it("fails closed on invalid config in bundle mode and ignored untracked targets in clean-tree mode", async () => {
    const invalid = setup({
      configText: "{ not json",
      workingTreeChanges: [{ path: "loomcode.config.json", kind: "modified" }],
    });
    invalid.git.dirtyFiles.add("loomcode.config.json");
    const invalidResult = await approveProject(invalid.deps, ROOT);
    assert.equal(invalidResult.ok, false);
    if (invalidResult.ok) return;
    assert.match(invalidResult.message, /invalid.*loomcode\.config\.json/i);
    assert.equal(invalid.git.calls.createAndSwitchBranch.length, 0);
    assert.equal(invalid.fs.writeLog.length, 0);

    const ignored = setup({
      trackedFiles: APPROVAL_TARGETS.filter((target) => target !== "docs/requirements.md"),
    });
    const ignoredResult = await approveProject(ignored.deps, ROOT);
    assert.equal(ignoredResult.ok, false);
    if (ignoredResult.ok) return;
    assert.match(ignoredResult.message, /docs\/requirements\.md.*not tracked/i);
    assert.equal(ignored.git.calls.createAndSwitchBranch.length, 0);
  });

  it("rolls back bundled changes before push and deletes the new approval branch", async () => {
    const { fs, git, deps } = setup({
      contents: { "docs/requirements.md": "# Requirements edited\n" },
      workingTreeChanges: [
        { path: "docs/requirements.md", kind: "modified" },
        { path: ".gitignore", kind: "untracked" },
      ],
    });
    fs.seedFile(`${ROOT}/.gitignore`, ".loomcode/\n");
    git.dirtyFiles.add("docs/requirements.md");
    git.pushError = "rejected by test";

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /push|rejected/i);
    assert.equal(git.calls.commitPaths.length, 1);
    assert.deepEqual(git.calls.forceSwitchBranch, [{ cwd: ROOT, branch: "release/v0.1.0" }]);
    assert.equal(git.currentBranch, "release/v0.1.0");
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(git.calls.deleteLocalBranch.length, 1);
    assert.equal(git.calls.deleteLocalBranch[0]?.branch, APPROVAL_BRANCH);
    assert.equal(fs.file(`${ROOT}/docs/requirements.md`), "# Requirements edited\n");
    assert.equal(fs.file(`${ROOT}/.gitignore`), ".loomcode/\n");
  });

  it("rolls back a deleted allowlisted draft before push", async () => {
    const { fs, git, deps } = setup({
      trackedFiles: [...APPROVAL_TARGETS, "docs/backlog.md"],
      workingTreeChanges: [{ path: "docs/backlog.md", kind: "deleted" }],
    });
    fs.seedFile(`${ROOT}/docs/backlog.md`, "# Backlog\n");
    fs.removeFile(`${ROOT}/docs/backlog.md`);
    git.pushError = "rejected by test";

    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /push|rejected/i);
    assert.deepEqual(git.calls.commitPaths[0]?.paths, ["docs/backlog.md", APPROVAL_FILE]);
    assert.deepEqual(git.calls.forceSwitchBranch, [{ cwd: ROOT, branch: "release/v0.1.0" }]);
    assert.equal(fs.file(`${ROOT}/docs/backlog.md`), undefined);
    assert.equal(fs.removeLog.includes(`${ROOT}/docs/backlog.md`), true);
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
  });

  it("rolls back bundled changes when branch preparation or commit fails", async () => {
    const commitFailure = setup({
      contents: { "docs/requirements.md": "# Requirements edited\n" },
      workingTreeChanges: [{ path: "docs/requirements.md", kind: "modified" }],
    });
    commitFailure.git.dirtyFiles.add("docs/requirements.md");
    commitFailure.git.commitError = "commit failed";
    const commitResult = await approveProject(commitFailure.deps, ROOT);
    assert.equal(commitResult.ok, false);
    if (commitResult.ok) return;
    assert.match(commitResult.message, /Failed to commit.*commit failed/);
    assert.equal(commitFailure.git.currentBranch, "release/v0.1.0");
    assert.equal(commitFailure.git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(commitFailure.fs.file(`${ROOT}/docs/requirements.md`), "# Requirements edited\n");

    const switchFailure = setup({
      contents: { "docs/requirements.md": "# Requirements edited\n" },
      workingTreeChanges: [{ path: "docs/requirements.md", kind: "modified" }],
    });
    switchFailure.git.dirtyFiles.add("docs/requirements.md");
    switchFailure.git.createAndSwitchError = "switch failed";
    const switchResult = await approveProject(switchFailure.deps, ROOT);
    assert.equal(switchResult.ok, false);
    if (switchResult.ok) return;
    assert.match(switchResult.message, /Failed to prepare approval branch.*switch failed/);
    assert.equal(switchFailure.git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(switchFailure.fs.file(`${ROOT}/docs/requirements.md`), "# Requirements edited\n");
  });

  it("rejects bundling local changes alongside a pending approval branch", async () => {
    for (const pendingRef of [
      `refs/heads/${APPROVAL_BRANCH}`,
      `refs/remotes/origin/${APPROVAL_BRANCH}`,
    ]) {
      const { fs, git, deps } = setup({
        workingTreeChanges: [{ path: ".gitignore", kind: "untracked" }],
        refs: { [pendingRef]: "pending-sha" },
      });
      fs.seedFile(`${ROOT}/.gitignore`, ".loomcode/\n");
      const result = await approveProject(deps, ROOT);
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.match(
        result.message,
        /pending approval branch.*local changes|local changes.*pending/i,
      );
      assert.equal(git.calls.createAndSwitchBranch.length, 0);
      assert.equal(git.calls.switchBranch.length, 0);
      assert.equal(git.calls.commitFile.length, 0);
      assert.equal(git.calls.commitPaths.length, 0);
      assert.equal(git.calls.pushBranch.length, 0);
      assert.equal(fs.writeLog.length, 0);
    }
  });

  it("keeps the pushed bundled branch after a post-push failure and reuses it on retry", async () => {
    const { fs, git, github, deps } = setup({
      contents: { "docs/requirements.md": "# Requirements edited\n" },
      workingTreeChanges: [{ path: "docs/requirements.md", kind: "modified" }],
      changedPaths: {
        "base-sha...commit-1": [APPROVAL_FILE, "docs/requirements.md"],
      },
    });
    git.dirtyFiles.add("docs/requirements.md");
    github.mergeError = "review required";

    const first = await approveProject(deps, ROOT);
    assert.equal(first.ok, false);
    if (first.ok) return;
    assert.match(first.message, /pull request .* was not merged: review required/);
    assert.equal(git.calls.commitPaths.length, 1);
    assert.equal(git.calls.forceSwitchBranch.length, 0);
    assert.equal(git.calls.deleteLocalBranch.length, 0);
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), true);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), true);
    assert.equal(github.calls.createPullRequest.length, 1);

    github.mergeError = null;
    const retried = await approveProject(deps, ROOT);
    assert.equal(retried.ok, true);
    if (!retried.ok) return;
    assert.equal(retried.committed, false);
    assert.equal(retried.merged, true);
    assert.equal(git.calls.commitPaths.length, 1);
    assert.equal(git.calls.commitFile.length, 0);
    assert.equal(git.calls.pushBranch.length, 2);
    assert.equal(github.calls.updatePullRequest.length, 1);
    assert.equal(github.calls.mergePullRequest.length, 2);
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), false);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), false);
    assert.equal(
      fs.file(`${ROOT}/${APPROVAL_FILE}`),
      expectedRecordText({
        "docs/requirements.md": "# Requirements edited\n",
      }),
    );
  });

  it("fails closed when new local allowlisted edits appear alongside a pending approval branch", async () => {
    const { fs, git, github, deps } = setup({
      contents: { "docs/requirements.md": "# Requirements edited\n" },
      workingTreeChanges: [{ path: "docs/requirements.md", kind: "modified" }],
    });
    git.dirtyFiles.add("docs/requirements.md");
    github.mergeError = "review required";
    const first = await approveProject(deps, ROOT);
    assert.equal(first.ok, false);

    git.workingTreeChanges.push({ path: ".gitignore", kind: "untracked" });
    fs.seedFile(`${ROOT}/.gitignore`, ".loomcode/\n");
    const retried = await approveProject(deps, ROOT);
    assert.equal(retried.ok, false);
    if (retried.ok) return;
    assert.match(retried.message, /pending approval branch.*local changes|local changes.*pending/i);
    assert.equal(git.calls.commitPaths.length, 1);
    assert.equal(git.calls.pushBranch.length, 1);
    assert.equal(github.calls.mergePullRequest.length, 1);
  });

  it("permits pending approval branches whose diff is a non-empty allowlisted subset", async () => {
    const { git, deps } = setup({
      refs: { "refs/remotes/origin/loomcode/approval": "pending-sha" },
      changedPaths: {
        "base-sha...pending-sha": [APPROVAL_FILE, "docs/backlog.md", ".claude/settings.json"],
      },
    });
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.merged, true);
    assert.equal(git.calls.commitFile.length, 1);
    assert.equal(
      git.calls.createAndSwitchBranch[0]?.startRef,
      "refs/remotes/origin/loomcode/approval",
    );
  });

  it("reports pull request update failures after pushing", async () => {
    const { git, github, deps } = setup();
    github.openPullRequests.push({
      number: 1,
      url: "https://github.com/acme/demo/pull/1",
      repository: "acme/demo",
      head: APPROVAL_BRANCH,
      base: "release/v0.1.0",
      title: "old title",
      body: "old body",
    });
    github.updateError = "edit denied";
    const result = await approveProject(deps, ROOT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.message, /pushed but updating pull request failed: edit denied/);
    assert.equal(git.calls.pushBranch.length, 1);
    assert.equal(github.calls.mergePullRequest.length, 0);
    assert.equal(git.refs.has(`refs/heads/${APPROVAL_BRANCH}`), true);
    assert.equal(git.refs.has(`refs/remotes/origin/${APPROVAL_BRANCH}`), true);
  });

  it("fails closed without rejecting when git or fs throws in checkApproval or approveProject", async () => {
    const checkRootFail = setup();
    checkRootFail.git.rootError = "root boom";
    const checkRootResult = await checkApproval(checkRootFail.deps, ROOT);
    assert.equal(checkRootResult.ok, false);
    assert.match(checkRootResult.ok ? "" : checkRootResult.message, /root boom/);

    const checkReadFail = setup();
    checkReadFail.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    checkReadFail.fs.readError = "read boom";
    const checkReadResult = await checkApproval(checkReadFail.deps, ROOT);
    assert.equal(checkReadResult.ok, false);
    assert.match(checkReadResult.ok ? "" : checkReadResult.message, /read boom/);

    const checkCleanFail = setup();
    checkCleanFail.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    checkCleanFail.git.committedCleanError = "hash boom";
    const checkCleanResult = await checkApproval(checkCleanFail.deps, ROOT);
    assert.equal(checkCleanResult.ok, false);
    assert.match(checkCleanResult.ok ? "" : checkCleanResult.message, /hash boom/);

    const approveRootFail = setup();
    approveRootFail.git.rootError = "root boom";
    const approveRootResult = await approveProject(approveRootFail.deps, ROOT);
    assert.equal(approveRootResult.ok, false);
    assert.match(approveRootResult.ok ? "" : approveRootResult.message, /root boom/);

    const approveBranchFail = setup();
    approveBranchFail.git.currentBranchError = "branch boom";
    const approveBranchResult = await approveProject(approveBranchFail.deps, ROOT);
    assert.equal(approveBranchResult.ok, false);
    assert.match(approveBranchResult.ok ? "" : approveBranchResult.message, /branch boom/);

    const approveStatusFail = setup();
    approveStatusFail.git.workingTreeChangesError = "status boom";
    const approveStatusResult = await approveProject(approveStatusFail.deps, ROOT);
    assert.equal(approveStatusResult.ok, false);
    assert.match(approveStatusResult.ok ? "" : approveStatusResult.message, /status boom/);

    const approveTrackedFail = setup();
    approveTrackedFail.git.trackedError = "ls-files boom";
    const approveTrackedResult = await approveProject(approveTrackedFail.deps, ROOT);
    assert.equal(approveTrackedResult.ok, false);
    assert.match(approveTrackedResult.ok ? "" : approveTrackedResult.message, /ls-files boom/);

    const approveRecordFail = setup();
    approveRecordFail.fs.seedFile(`${ROOT}/${APPROVAL_FILE}`, expectedRecordText());
    const originalEntryKind = approveRecordFail.fs.entryKind.bind(approveRecordFail.fs);
    approveRecordFail.fs.entryKind = async (path) => {
      if (path === `${ROOT}/${APPROVAL_FILE}`) throw new Error("lstat boom");
      return originalEntryKind(path);
    };
    const approveRecordResult = await approveProject(approveRecordFail.deps, ROOT);
    assert.equal(approveRecordResult.ok, false);
    assert.match(approveRecordResult.ok ? "" : approveRecordResult.message, /lstat boom/);
  });
});
