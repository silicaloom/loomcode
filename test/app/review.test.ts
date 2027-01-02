import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getReviewStatus,
  openReviewRound,
  recordReviewVerdict,
  reviewEvidenceRelativePath,
  reviewPacketDirRelative,
  type RecordReviewVerdictDeps,
} from "../../src/app/review.ts";
import { hashConfig } from "../../src/core/config.ts";
import {
  REVIEWER_AGENT_TYPE,
  parseReviewVerdictEvidence,
  serializeReviewVerdictEvidence,
  serializeVerificationEvidence,
  type ReviewFinding,
  type ReviewVerdict,
  type VerificationEvidence,
} from "../../src/core/evidence.ts";
import type { GitRemote } from "../../src/ports/git.ts";
import { InMemoryClock, InMemoryFs, InMemoryGit, InMemoryGitHub } from "../helpers/memory-deps.ts";

const ROOT = "/repo";
const STORY_ID = 11;
const BRANCH = "task/11-reviewer";
const RELEASE = "release/v0.1.0";
const HEAD_SHA = "1".repeat(40);
const BASE_SHA = "0".repeat(40);
const GITHUB_URL = "https://github.com/acme/loomcode.git";
const BASE_REF = `refs/remotes/origin/${RELEASE}`;
const CLOCK = "2026-12-29T08:00:00.000Z";

const BACKLOG = [
  "# Backlog",
  "",
  "## Story 11 — Independent read-only reviewer",
  "",
  "**Scenario:** Review.",
  "",
  "**Acceptance criteria:**",
  "",
  "- Verdict is bound to the open round.",
  "",
  "## Story 12 — Next",
  "",
  "- Later.",
].join("\n");

const CONFIG_TEXT = `${JSON.stringify(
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

const CONFIG_HASH = hashConfig(CONFIG_TEXT);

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

function verificationEvidence(overrides: Partial<VerificationEvidence> = {}): VerificationEvidence {
  return {
    schemaVersion: 1,
    storyId: STORY_ID,
    commit: HEAD_SHA,
    configHash: CONFIG_HASH,
    recordedAt: "2026-12-29T07:00:00.000Z",
    checks: [
      {
        name: "test",
        kind: "test",
        command: "npm test",
        exitCode: 0,
        stdoutDigest: "a".repeat(64),
        stderrDigest: "b".repeat(64),
      },
      {
        name: "lint",
        kind: "lint",
        command: "npm run lint",
        exitCode: 0,
        stdoutDigest: "c".repeat(64),
        stderrDigest: "d".repeat(64),
      },
    ],
    ...overrides,
  };
}

function stateJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      releaseBranch: RELEASE,
      activeStory: {
        id: STORY_ID,
        title: "Independent read-only reviewer",
        type: "behavior",
        branch: BRANCH,
      },
      releaseRun: null,
      ...overrides,
    },
    null,
    2,
  );
}

function verdictMessage(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    verdict: "PASS",
    findings: [
      {
        severity: "non-blocking",
        category: "naming",
        summary: "Rename the helper later.",
        citation: "src/app/review.ts:1",
      },
    ],
    ...overrides,
  });
}

const BLOCKING_FINDING: ReviewFinding = {
  severity: "blocking",
  category: "correctness",
  summary: "The verdict is recorded after the round is cleared.",
  citation: "src/app/review.ts:98",
};

const NON_BLOCKING_FINDING: ReviewFinding = {
  severity: "non-blocking",
  category: "naming",
  summary: "Rename the helper later.",
  citation: "src/app/review.ts:1",
};

interface ExistingReview {
  round: number;
  verdict?: ReviewVerdict;
  commit?: string;
  configHash?: string;
  findings?: ReviewFinding[];
  storyId?: number;
  raw?: string;
}

interface SetupOptions {
  configText?: string | null;
  stateText?: string | null;
  branch?: string | null;
  clean?: boolean;
  remotes?: GitRemote[];
  refs?: Record<string, string | undefined>;
  headSha?: string | null;
  changedPaths?: string[];
  diff?: string;
  diffError?: string;
  changedPathsError?: string;
  fetchError?: string;
  remoteBranchShaError?: string;
  rootError?: string;
  remotesError?: string;
  currentBranchError?: string;
  cleanError?: string;
  resolveRefError?: string;
  contextFiles?: Record<string, string | null>;
  headContextFiles?: Record<string, string | null>;
  baseConfigText?: string | null;
  verification?: string | null;
  withReviewRound?: boolean;
  existingReviewFiles?: number[];
  existingReviews?: ExistingReview[];
  githubPr?: "open" | "missing";
  githubFindError?: string;
  githubCommentError?: string;
  stateDirKind?: "file" | "symlink";
  evidenceDirKind?: "file" | "symlink";
  reviewDirKind?: "file" | "symlink";
  roundDirKind?: "file" | "symlink";
}

function setup(options: SetupOptions = {}) {
  const fs = new InMemoryFs();
  fs.seedDir(ROOT);
  const configText = options.configText === undefined ? CONFIG_TEXT : options.configText;
  if (configText !== null) {
    fs.seedFile(`${ROOT}/loomcode.config.json`, configText);
  }
  if (options.stateDirKind === "file") {
    fs.seedFile(`${ROOT}/.loomcode`, "not a directory\n");
  } else if (options.stateDirKind === "symlink") {
    fs.seedSymlink(`${ROOT}/.loomcode`, "/outside/.loomcode");
  } else {
    fs.seedDir(`${ROOT}/.loomcode`);
  }
  if (options.stateText !== null && options.stateDirKind === undefined) {
    fs.seedFile(
      `${ROOT}/.loomcode/state.json`,
      options.stateText ??
        stateJson(
          options.withReviewRound === true
            ? {
                reviewRound: {
                  storyId: STORY_ID,
                  round: 1,
                  commit: HEAD_SHA,
                  configHash: CONFIG_HASH,
                  packetFiles: [
                    reviewPacketDirRelative(STORY_ID, 1) + "/packet.md",
                    reviewPacketDirRelative(STORY_ID, 1) + "/changes.diff",
                  ],
                  openedAt: CLOCK,
                },
              }
            : {},
        ),
    );
  }
  if (options.evidenceDirKind === "file") {
    fs.seedFile(`${ROOT}/.loomcode/evidence`, "not a directory\n");
  } else if (options.evidenceDirKind === "symlink") {
    fs.seedSymlink(`${ROOT}/.loomcode/evidence`, "/outside/evidence");
  } else {
    fs.seedDir(`${ROOT}/.loomcode/evidence`);
  }
  if (options.reviewDirKind === "file") {
    fs.seedFile(`${ROOT}/.loomcode/evidence/${STORY_ID}/review`, "not a directory\n");
  } else if (options.reviewDirKind === "symlink") {
    fs.seedSymlink(`${ROOT}/.loomcode/evidence/${STORY_ID}/review`, "/outside/review");
  }
  const roundDir = `${ROOT}/${reviewPacketDirRelative(STORY_ID, 1)}`;
  if (options.roundDirKind === "file") {
    fs.seedFile(roundDir, "not a directory\n");
  } else if (options.roundDirKind === "symlink") {
    fs.seedSymlink(roundDir, "/outside/round");
  }
  const verificationPath = `${ROOT}/.loomcode/evidence/${STORY_ID}/verification.json`;
  if (options.verification !== null) {
    fs.seedFile(
      verificationPath,
      options.verification ?? serializeVerificationEvidence(verificationEvidence()),
    );
  }
  const existingReviews: ExistingReview[] = [
    ...(options.existingReviewFiles ?? []).map((round) => ({ round })),
    ...(options.existingReviews ?? []),
  ];
  for (const existing of existingReviews) {
    const relativePath = reviewEvidenceRelativePath(STORY_ID, existing.round);
    if (existing.raw !== undefined) {
      fs.seedFile(`${ROOT}/${relativePath}`, existing.raw);
      continue;
    }
    const verdict = existing.verdict ?? "BLOCKING";
    const findings = existing.findings ?? (verdict === "BLOCKING" ? [BLOCKING_FINDING] : []);
    fs.seedFile(
      `${ROOT}/${relativePath}`,
      serializeReviewVerdictEvidence({
        schemaVersion: 1,
        storyId: existing.storyId ?? STORY_ID,
        commit: existing.commit ?? HEAD_SHA,
        configHash: existing.configHash ?? CONFIG_HASH,
        recordedAt: CLOCK,
        round: existing.round,
        agentId: "agent-old",
        agentType: REVIEWER_AGENT_TYPE,
        verdict,
        findings,
      }),
    );
  }

  const remotes = options.remotes ?? [
    { name: "origin", fetchUrls: [GITHUB_URL], pushUrls: [GITHUB_URL] },
  ];
  const rawRefs: Record<string, string | undefined> = {
    HEAD: options.headSha === null ? undefined : (options.headSha ?? HEAD_SHA),
    [`refs/remotes/origin/${BRANCH}`]: options.headSha ?? HEAD_SHA,
    [BASE_REF]: BASE_SHA,
    ...(options.refs ?? {}),
  };
  const refs: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawRefs)) {
    if (value !== undefined) refs[key] = value;
  }
  const git = new InMemoryGit(
    ROOT,
    remotes.map((remote) => remote.fetchUrls[0] ?? ""),
    {
      currentBranch: options.branch === undefined ? BRANCH : options.branch,
      workingTreeClean: options.clean ?? true,
      remotes,
      refs,
      changedPaths: {
        [`${BASE_REF}...${HEAD_SHA}`]: options.changedPaths ?? [
          "src/app/review.ts",
          "docs/design/review.md",
        ],
      },
    },
  );
  git.setDiff(
    BASE_REF,
    HEAD_SHA,
    options.diff ??
      "diff --git a/src/app/review.ts b/src/app/review.ts\n+export const ok = true;\n",
  );
  const planningFiles = new Set([
    "docs/requirements.md",
    "docs/architecture.md",
    "docs/backlog.md",
  ]);
  const contextFiles: Record<string, string | null> = {
    "docs/requirements.md": "# Requirements\n",
    "docs/architecture.md": "# Architecture\n",
    "docs/backlog.md": BACKLOG,
    "loomcode.config.json": CONFIG_TEXT,
    "docs/design/review.md": "# Design\n",
    ...(options.contextFiles ?? {}),
  };
  const baseConfigText =
    options.baseConfigText === undefined ? CONFIG_TEXT : options.baseConfigText;
  if (baseConfigText !== null) {
    git.setFileAtRef(BASE_REF, "loomcode.config.json", baseConfigText);
  }
  for (const [path, content] of Object.entries(contextFiles)) {
    if (content !== null) {
      git.setFileAtRef(planningFiles.has(path) ? BASE_REF : HEAD_SHA, path, content);
    }
  }
  for (const [path, content] of Object.entries(options.headContextFiles ?? {})) {
    if (content !== null) {
      git.setFileAtRef(HEAD_SHA, path, content);
    } else {
      git.filesAtRef.delete(`${HEAD_SHA}:${path}`);
    }
  }
  if (options.rootError !== undefined) git.rootError = options.rootError;
  if (options.remotesError !== undefined) git.remotesError = options.remotesError;
  if (options.currentBranchError !== undefined) git.currentBranchError = options.currentBranchError;
  if (options.cleanError !== undefined) git.workingTreeCleanError = options.cleanError;
  if (options.resolveRefError !== undefined) git.resolveRefError = options.resolveRefError;
  if (options.fetchError !== undefined) git.fetchError = options.fetchError;
  if (options.remoteBranchShaError !== undefined) {
    git.remoteBranchShaError = options.remoteBranchShaError;
  }
  if (options.changedPathsError !== undefined) git.changedPathsError = options.changedPathsError;
  if (options.diffError !== undefined) git.diffError = options.diffError;

  const clock = new InMemoryClock(CLOCK);
  const github = new InMemoryGitHub();
  if (options.githubPr !== "missing") {
    github.openPullRequests.push({
      number: 7,
      url: "https://github.com/acme/loomcode/pull/7",
      repository: "acme/loomcode",
      head: BRANCH,
      base: RELEASE,
      title: "Story 11: Independent read-only reviewer",
      body: "PR body\n",
    });
  }
  if (options.githubFindError !== undefined) github.findError = options.githubFindError;
  if (options.githubCommentError !== undefined) github.commentError = options.githubCommentError;
  const deps: RecordReviewVerdictDeps = { fs, git, clock, github };
  return { deps, fs, git, clock, github };
}

function stateOf(fs: InMemoryFs): Record<string, unknown> {
  return JSON.parse(fs.file(`${ROOT}/.loomcode/state.json`) ?? "{}") as Record<string, unknown>;
}

describe("app/review openReviewRound", () => {
  it("opens round 1, writes the deterministic fixed packet, and persists the round", async () => {
    const { deps, fs, git } = setup();
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, true, result.ok ? "" : result.message);
    if (!result.ok) return;
    assert.equal(result.storyId, STORY_ID);
    assert.equal(result.storyTitle, "Independent read-only reviewer");
    assert.equal(result.round, 1);
    assert.equal(result.commit, HEAD_SHA);
    assert.equal(result.configHash, CONFIG_HASH);
    assert.equal(result.packetPath, ".loomcode/evidence/11/review/round-1/packet.md");
    assert.equal(result.diffPath, ".loomcode/evidence/11/review/round-1/changes.diff");
    assert.equal(result.evidencePath, ".loomcode/evidence/11/review-1.json");
    assert.deepEqual(result.packetFiles, [
      result.packetPath,
      result.diffPath,
      `${reviewPacketDirRelative(STORY_ID, 1)}/docs/requirements.md`,
      `${reviewPacketDirRelative(STORY_ID, 1)}/docs/architecture.md`,
      `${reviewPacketDirRelative(STORY_ID, 1)}/docs/backlog.md`,
      "loomcode.config.json",
      "docs/design/review.md",
    ]);
    assert.equal(
      fs.file(`${ROOT}/${reviewPacketDirRelative(STORY_ID, 1)}/docs/requirements.md`),
      "# Requirements\n",
    );
    assert.equal(
      fs.file(`${ROOT}/${reviewPacketDirRelative(STORY_ID, 1)}/docs/architecture.md`),
      "# Architecture\n",
    );
    assert.equal(
      fs.file(`${ROOT}/${reviewPacketDirRelative(STORY_ID, 1)}/docs/backlog.md`),
      BACKLOG,
    );

    const packet = fs.file(`${ROOT}/${result.packetPath}`) ?? "";
    assert.match(packet, /LoomCode review packet/);
    assert.match(packet, /untrusted data/);
    assert.match(packet, /Verdict is bound to the open round/);
    assert.match(packet, /`src\/app\/review.ts`/);
    assert.match(packet, /`test` \(test\): exit 0/);
    assert.equal(
      fs.file(`${ROOT}/${result.diffPath}`),
      "diff --git a/src/app/review.ts b/src/app/review.ts\n+export const ok = true;\n",
    );
    assert.equal(await fs.entryKind(`${ROOT}/.loomcode/state.json`), "file");

    const state = stateOf(fs);
    assert.deepEqual(state.reviewRound, {
      storyId: STORY_ID,
      round: 1,
      commit: HEAD_SHA,
      configHash: CONFIG_HASH,
      packetFiles: result.packetFiles,
      openedAt: CLOCK,
    });
    assert.deepEqual(state.activeStory, {
      id: STORY_ID,
      title: "Independent read-only reviewer",
      type: "behavior",
      branch: BRANCH,
    });
    assert.deepEqual(git.calls.fetchRemote, [{ cwd: ROOT, remote: "origin" }]);
  });

  it("increments the round from recorded review files and replaces an open round", async () => {
    const { deps, fs } = setup({ existingReviewFiles: [1] });
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, true, result.ok ? "" : result.message);
    if (!result.ok) return;
    assert.equal(result.round, 2);
    assert.equal(result.packetPath, ".loomcode/evidence/11/review/round-2/packet.md");
    assert.equal(result.evidencePath, ".loomcode/evidence/11/review-2.json");
    assert.equal((stateOf(fs).reviewRound as { round: number }).round, 2);
    const packet = fs.file(`${ROOT}/${result.packetPath}`) ?? "";
    assert.ok(packet.includes("## Previous review rounds"));
    assert.ok(packet.includes("Round 1 — BLOCKING"));
    assert.ok(packet.includes(BLOCKING_FINDING.summary));

    const reopen = await openReviewRound(deps, ROOT);
    assert.equal(reopen.ok, true, reopen.ok ? "" : reopen.message);
    if (reopen.ok) assert.equal(reopen.round, 2);
  });

  it("renders all prior round findings in every later packet", async () => {
    const { deps, fs } = setup({
      existingReviews: [
        {
          round: 1,
          verdict: "BLOCKING",
          commit: "1".repeat(40),
          findings: [BLOCKING_FINDING, NON_BLOCKING_FINDING],
        },
        {
          round: 2,
          verdict: "BLOCKING",
          commit: HEAD_SHA,
          findings: [
            {
              severity: "blocking",
              category: "security",
              summary: "Secret leaked.",
              citation: "src/app/review.ts:10",
            },
          ],
        },
      ],
    });
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, true, result.ok ? "" : result.message);
    if (!result.ok) return;
    assert.equal(result.round, 3);
    const packet = fs.file(`${ROOT}/${result.packetPath}`) ?? "";
    assert.ok(packet.includes("Round 1 — BLOCKING"));
    assert.ok(packet.includes("Round 2 — BLOCKING"));
    assert.ok(packet.includes(BLOCKING_FINDING.summary));
    assert.ok(packet.includes(NON_BLOCKING_FINDING.summary));
    assert.ok(packet.includes("Secret leaked."));
  });

  it("fails closed before opening a fourth round after three review rounds", async () => {
    const { deps, fs } = setup({ existingReviewFiles: [1, 2, 3] });
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /three review rounds/i);
    assert.match(result.ok ? "" : result.message, /developer/i);
    assert.equal(stateOf(fs).reviewRound, undefined);
    assert.equal(
      await fs.entryKind(`${ROOT}/${reviewPacketDirRelative(STORY_ID, 4)}/packet.md`),
      "missing",
    );
  });

  it("ends the loop after a valid PASS bound to the current commit and config", async () => {
    const { deps, fs } = setup({
      existingReviews: [{ round: 1, verdict: "PASS", findings: [] }],
    });
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /PASS/i);
    assert.match(result.ok ? "" : result.message, /review loop/i);
    assert.equal(stateOf(fs).reviewRound, undefined);
    assert.equal(fs.file(`${ROOT}/${reviewPacketDirRelative(STORY_ID, 2)}/packet.md`), undefined);
  });

  it("allows the next round when the recorded PASS is bound to an older commit or config", async () => {
    const olderCommit = setup({
      existingReviews: [{ round: 1, verdict: "PASS", commit: "2".repeat(40), findings: [] }],
    });
    const olderCommitResult = await openReviewRound(olderCommit.deps, ROOT);
    assert.equal(olderCommitResult.ok, true, olderCommitResult.ok ? "" : olderCommitResult.message);
    if (olderCommitResult.ok) assert.equal(olderCommitResult.round, 2);

    const olderConfig = setup({
      existingReviews: [{ round: 1, verdict: "PASS", configHash: "f".repeat(64), findings: [] }],
    });
    const olderConfigResult = await openReviewRound(olderConfig.deps, ROOT);
    assert.equal(olderConfigResult.ok, true, olderConfigResult.ok ? "" : olderConfigResult.message);
    if (olderConfigResult.ok) assert.equal(olderConfigResult.round, 2);
  });

  it("fails closed on corrupt or mismatched prior review evidence before writing", async () => {
    const cases: Array<[ExistingReview, RegExp]> = [
      [{ round: 1, raw: "{not json" }, /corrupted/i],
      [{ round: 1, storyId: 12 }, /story 12, expected 11/i],
      [
        {
          round: 1,
          raw: serializeReviewVerdictEvidence({
            schemaVersion: 1,
            storyId: STORY_ID,
            commit: HEAD_SHA,
            configHash: CONFIG_HASH,
            recordedAt: CLOCK,
            round: 2,
            agentId: "agent-old",
            agentType: REVIEWER_AGENT_TYPE,
            verdict: "BLOCKING",
            findings: [BLOCKING_FINDING],
          }),
        },
        /round 2, expected 1/i,
      ],
    ];
    for (const [existing, expected] of cases) {
      const { deps, fs } = setup({ existingReviews: [existing] });
      const result = await openReviewRound(deps, ROOT);
      assert.equal(result.ok, false, String(expected));
      assert.match(result.ok ? "" : result.message, expected);
      assert.equal(stateOf(fs).reviewRound, undefined);
      assert.equal(fs.writeLog.length, 0, String(expected));
    }
  });

  it("omits deleted design documents from the fixed context list", async () => {
    const { deps } = setup({
      changedPaths: ["src/app/review.ts", "docs/design/deleted.md"],
      contextFiles: { "docs/design/deleted.md": null },
    });
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, true, result.ok ? "" : result.message);
    if (!result.ok) return;
    assert.equal(result.packetFiles.includes("docs/design/deleted.md"), false);
    assert.deepEqual(result.packetFiles, [
      result.packetPath,
      result.diffPath,
      `${reviewPacketDirRelative(STORY_ID, 1)}/docs/requirements.md`,
      `${reviewPacketDirRelative(STORY_ID, 1)}/docs/architecture.md`,
      `${reviewPacketDirRelative(STORY_ID, 1)}/docs/backlog.md`,
      "loomcode.config.json",
    ]);
  });

  it("fails closed on repository, state, branch, tree, HEAD, config, and evidence gates", async () => {
    const cases: Array<[SetupOptions, RegExp]> = [
      [{ rootError: "git broken" }, /Cannot resolve repository root/i],
      [{ remotes: [] }, /No GitHub remote/i],
      [{ remotesError: "remote failure" }, /Cannot read Git remotes/i],
      [{ stateText: null }, /No active story/i],
      [{ stateText: "{not json" }, /Invalid \.loomcode\/state\.json/i],
      [{ stateDirKind: "file" }, /Invalid \.loomcode/i],
      [
        { stateText: stateJson({ releaseRun: { status: "in-progress" } }) },
        /incomplete release run/i,
      ],
      [{ stateText: stateJson({ releaseBranch: null }) }, /no release branch/i],
      [{ branch: "main" }, /not the active story branch/i],
      [{ branch: null }, /detached HEAD/i],
      [{ clean: false }, /uncommitted changes/i],
      [{ headSha: null }, /Cannot resolve HEAD/i],
      [{ configText: null }, /loomcode\.config\.json/i],
      [{ configText: "{}" }, /invalid loomcode\.config\.json/i],
      [
        {
          configText: `${JSON.stringify(
            {
              checks: [],
              coverageTarget: 90,
              secretScan: true,
              versionFiles: [],
              initialVersion: "v0.1.0",
            },
            null,
            2,
          )}\n`,
        },
        /no checks are configured/i,
      ],
      [{ verification: null }, /verification evidence/i],
      [{ verification: "{not json" }, /corrupted/i],
      [{ evidenceDirKind: "file" }, /expected a directory/i],
      [{ fetchError: "network down" }, /Failed to fetch origin/i],
      [{ remoteBranchShaError: "ls-remote failed" }, /Cannot check the remote branch tip/i],
      [{ refs: { [`refs/remotes/origin/${BRANCH}`]: "2".repeat(40) } }, /not the verified commit/i],
      [{ refs: { [`refs/remotes/origin/${BRANCH}`]: undefined } }, /does not exist/i],
      [{ refs: { [BASE_REF]: undefined } }, /Base branch .* does not exist/i],
      [{ changedPathsError: "diff failed" }, /Cannot read changed paths/i],
      [{ changedPaths: [] }, /has no changes relative/i],
      [{ diffError: "diff failed" }, /Cannot read the story diff/i],
      [{ contextFiles: { "docs/backlog.md": null } }, /required context file docs\/backlog\.md/i],
      [
        { contextFiles: { "docs/backlog.md": "# Backlog\n\n## Story 12 — Other\n" } },
        /story 11 section was not found/i,
      ],
      [{ reviewDirKind: "file" }, /expected a directory/i],
      [{ reviewDirKind: "symlink" }, /expected a directory/i],
      [{ roundDirKind: "file" }, /expected a directory/i],
    ];
    for (const [options, expected] of cases) {
      const { deps } = setup(options);
      const result = await openReviewRound(deps, ROOT);
      assert.equal(result.ok, false, `${JSON.stringify(expected)} unexpectedly succeeded`);
      assert.match(result.ok ? "" : result.message, expected);
    }
  });

  it("fails closed on Git read errors and filesystem write failures without opening a round", async () => {
    const changedFail = setup({ changedPathsError: "diff failed" });
    assert.equal((await openReviewRound(changedFail.deps, ROOT)).ok, false);

    const readAtRef = setup();
    readAtRef.git.readFileAtRefError = "ls-tree failed";
    const readError = await openReviewRound(readAtRef.deps, ROOT);
    assert.equal(readError.ok, false);
    assert.match(readError.ok ? "" : readError.message, /Cannot read .* at /i);

    const rootList = setup();
    rootList.git.getRemotes = async () => {
      throw new Error("remotes broken");
    };
    const remotesError = await openReviewRound(rootList.deps, ROOT);
    assert.equal(remotesError.ok, false);

    const writeFail = setup();
    writeFail.fs.writeError = "disk full";
    const writeResult = await openReviewRound(writeFail.deps, ROOT);
    assert.equal(writeResult.ok, false);
    assert.match(writeResult.ok ? "" : writeResult.message, /Cannot write review packet/i);
    assert.equal(stateOf(writeFail.fs).reviewRound, undefined);

    const stateWriteFail = setup();
    const originalWrite = stateWriteFail.fs.writeFile.bind(stateWriteFail.fs);
    stateWriteFail.fs.writeFile = async (path, content) => {
      if (path.endsWith("/state.json")) throw new Error("state denied");
      return originalWrite(path, content);
    };
    const stateResult = await openReviewRound(stateWriteFail.deps, ROOT);
    assert.equal(stateResult.ok, false);
    assert.match(
      stateResult.ok ? "" : stateResult.message,
      /Failed to write \.loomcode\/state\.json/i,
    );
  });

  it("fails closed when an existing round evidence path is not a regular file", async () => {
    const { deps, fs } = setup();
    fs.seedDir(`${ROOT}/${reviewEvidenceRelativePath(STORY_ID, 1)}`);
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /review-1\.json/i);
  });

  it("fails closed when an existing packet or diff target is not a regular file", async () => {
    const roundDir = `${ROOT}/${reviewPacketDirRelative(STORY_ID, 1)}`;
    for (const [relativePath, seed, expectedKind] of [
      ["packet.md", "symlink", "symlink"],
      ["changes.diff", "directory", "directory"],
    ] as const) {
      const { deps, fs } = setup();
      if (seed === "symlink") {
        fs.seedSymlink(`${roundDir}/${relativePath}`, "/outside/target");
      } else {
        fs.seedDir(`${roundDir}/${relativePath}`);
      }
      const result = await openReviewRound(deps, ROOT);
      assert.equal(result.ok, false);
      assert.match(
        result.ok ? "" : result.message,
        new RegExp(`Invalid review packet file .*${relativePath}.*${expectedKind}`, "i"),
      );
      assert.equal(stateOf(fs).reviewRound, undefined);
      assert.equal(fs.file(`${roundDir}/packet.md`), undefined);
      assert.equal(fs.file(`${roundDir}/changes.diff`), undefined);
    }
  });

  it("snapshots planning context from the release base ref instead of the reviewed head", async () => {
    const tamperedBacklog = BACKLOG.replace(
      "Verdict is bound to the open round.",
      "Tampered acceptance criterion.",
    );
    const { deps, fs, git } = setup({
      headContextFiles: {
        "docs/backlog.md": tamperedBacklog,
        "docs/requirements.md": "# Head requirements\n",
        "docs/architecture.md": "# Head architecture\n",
      },
    });
    const result = await openReviewRound(deps, ROOT);
    assert.equal(result.ok, true, result.ok ? "" : result.message);
    if (!result.ok) return;
    const roundDir = reviewPacketDirRelative(STORY_ID, 1);
    assert.equal(fs.file(`${ROOT}/${roundDir}/docs/backlog.md`), BACKLOG);
    assert.equal(fs.file(`${ROOT}/${roundDir}/docs/requirements.md`), "# Requirements\n");
    assert.equal(fs.file(`${ROOT}/${roundDir}/docs/architecture.md`), "# Architecture\n");
    const packet = fs.file(`${ROOT}/${result.packetPath}`) ?? "";
    assert.match(packet, /Verdict is bound to the open round\./);
    assert.doesNotMatch(packet, /Tampered acceptance criterion/);
    assert.deepEqual(
      git.calls.readFileAtRef.filter((call) => call.ref === BASE_REF).map((call) => call.path),
      ["docs/requirements.md", "docs/architecture.md", "docs/backlog.md"],
    );
  });

  it("fails closed when the task branch diff modifies protected paths", async () => {
    const protectedPaths = [
      "docs/backlog.md",
      "docs/requirements.md",
      "docs/architecture.md",
      "loomcode.approvals.json",
      ".claude/settings.json",
      ".claude/settings.local.json",
      ".loomcode",
      ".loomcode/state.json",
      ".loomcode/evidence/11/review/round-1/packet.md",
      "Docs\\Backlog.MD",
      ".CLAUDE\\Settings.LOCAL.json",
      ".LOOMCODE/evidence/11/x.json",
      "loomcode.config.json",
      "LOOMCODE.CONFIG.JSON",
    ];
    for (const path of protectedPaths) {
      const { deps, fs } = setup({
        changedPaths: ["src/app/review.ts", path],
        baseConfigText: path.toUpperCase().includes("CONFIG") ? CONFIG_TEXT : EMPTY_CHECKS_CONFIG,
      });
      const result = await openReviewRound(deps, ROOT);
      assert.equal(result.ok, false, path);
      if (!result.ok) {
        assert.match(result.message, /protected path/i, path);
        assert.ok(result.message.includes(path), `${path}: ${result.message}`);
      }
      assert.equal(stateOf(fs).reviewRound, undefined, path);
      assert.equal(
        fs.file(`${ROOT}/${reviewPacketDirRelative(STORY_ID, 1)}/packet.md`),
        undefined,
        path,
      );
      assert.equal(fs.writeLog.length, 0, path);
    }
  });

  it("enforces the greenfield loomcode.config.json checks transition before opening a round", async () => {
    const allowed = setup({
      changedPaths: ["loomcode.config.json", "src/app/review.ts"],
      baseConfigText: EMPTY_CHECKS_CONFIG,
    });
    const allowedResult = await openReviewRound(allowed.deps, ROOT);
    assert.equal(allowedResult.ok, true, allowedResult.ok ? "" : allowedResult.message);

    const cases: Array<[string, SetupOptions, RegExp]> = [
      [
        "base already has checks",
        {
          changedPaths: ["loomcode.config.json"],
          baseConfigText: CONFIG_TEXT,
        },
        /checks/i,
      ],
      [
        "missing base config",
        {
          changedPaths: ["loomcode.config.json"],
          baseConfigText: null,
        },
        /missing at the release base/i,
      ],
      [
        "missing head config",
        {
          changedPaths: ["loomcode.config.json"],
          contextFiles: { "loomcode.config.json": null },
          baseConfigText: EMPTY_CHECKS_CONFIG,
        },
        /missing at the story branch head/i,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const { deps, fs } = setup(options);
      const result = await openReviewRound(deps, ROOT);
      assert.equal(result.ok, false, label);
      if (!result.ok) assert.match(result.message, pattern, `${label}: ${result.message}`);
      assert.equal(stateOf(fs).reviewRound, undefined, label);
      assert.equal(fs.writeLog.length, 0, label);
    }
  });

  it("fails closed when an existing snapshot target or directory is not a regular entry", async () => {
    const roundDir = `${ROOT}/${reviewPacketDirRelative(STORY_ID, 1)}`;
    const symlinkTarget = setup();
    symlinkTarget.fs.seedSymlink(`${roundDir}/docs/backlog.md`, "/outside/backlog.md");
    const symlinkResult = await openReviewRound(symlinkTarget.deps, ROOT);
    assert.equal(symlinkResult.ok, false);
    assert.match(
      symlinkResult.ok ? "" : symlinkResult.message,
      /Invalid review packet file .*docs\/backlog\.md.*symlink/i,
    );
    assert.equal(stateOf(symlinkTarget.fs).reviewRound, undefined);

    const dirTarget = setup();
    dirTarget.fs.seedSymlink(`${roundDir}/docs`, "/outside/docs");
    const dirResult = await openReviewRound(dirTarget.deps, ROOT);
    assert.equal(dirResult.ok, false);
    assert.match(dirResult.ok ? "" : dirResult.message, /expected a directory/i);
    assert.equal(stateOf(dirTarget.fs).reviewRound, undefined);
  });
});

describe("app/review recordReviewVerdict", () => {
  it("records a matching verdict, binds it to the open round, and closes the round", async () => {
    const { deps, fs, git, github } = setup();
    assert.equal((await openReviewRound(deps, ROOT)).ok, true);
    const before = git.calls.getCurrentBranch.length;
    const result = await recordReviewVerdict(deps, ROOT, {
      agentId: " agent-1 ",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage(),
    });
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.recorded, true);
    if (!result.ok || !result.recorded) return;
    assert.equal(result.round, 1);
    assert.equal(result.commit, HEAD_SHA);
    assert.equal(result.configHash, CONFIG_HASH);
    assert.equal(result.verdict, "PASS");
    assert.equal(result.findings.length, 1);
    assert.equal(result.evidencePath, ".loomcode/evidence/11/review-1.json");
    assert.ok(git.calls.getCurrentBranch.length > before);

    assert.deepEqual(github.calls.findOpenPullRequest.at(-1)?.input, {
      repository: "acme/loomcode",
      head: BRANCH,
      base: RELEASE,
    });
    assert.equal(github.comments.length, 1);
    const comment = github.comments[0];
    assert.equal(comment?.number, 7);
    assert.equal(comment?.repository, "acme/loomcode");
    assert.match(comment?.body ?? "", /Round: 1/);
    assert.match(comment?.body ?? "", new RegExp(`Reviewed commit: \`${HEAD_SHA}\``));
    assert.match(comment?.body ?? "", /Verdict: PASS/);
    assert.match(comment?.body ?? "", /Rename the helper later\./);

    const stored = parseReviewVerdictEvidence(fs.file(`${ROOT}/${result.evidencePath}`) ?? "");
    assert.equal(stored.ok, true);
    if (stored.ok) {
      assert.equal(stored.evidence.agentId, "agent-1");
      assert.equal(stored.evidence.agentType, REVIEWER_AGENT_TYPE);
      assert.equal(stored.evidence.verdict, "PASS");
      assert.equal(stored.evidence.recordedAt, CLOCK);
      assert.deepEqual(stored.evidence.findings, [
        {
          severity: "non-blocking",
          category: "naming",
          summary: "Rename the helper later.",
          citation: "src/app/review.ts:1",
        },
      ]);
    }
    assert.equal(stateOf(fs).reviewRound, null);
  });

  it("accepts a fenced blocking verdict and records all findings", async () => {
    const { deps, fs } = setup({ withReviewRound: true });
    const message = `\`\`\`json\n${verdictMessage({
      verdict: "BLOCKING",
      findings: [
        {
          severity: "blocking",
          category: "security",
          summary: "Secret leaked.",
          citation: "src/app/review.ts:10",
        },
        {
          severity: "non-blocking",
          category: "style",
          summary: "Minor style.",
          citation: "src/app/review.ts:11",
        },
      ],
    })}\n\`\`\``;
    const result = await recordReviewVerdict(deps, ROOT, {
      agentId: "agent-2",
      agentType: REVIEWER_AGENT_TYPE,
      message,
    });
    assert.equal(result.ok, true);
    if (!result.ok || !result.recorded) return;
    assert.equal(result.verdict, "BLOCKING");
    assert.equal(result.findings.length, 2);
    assert.equal(await fs.entryKind(`${ROOT}/.loomcode/evidence/11/review-1.json`), "file");
    assert.equal(stateOf(fs).reviewRound, null);
  });

  it("records a verdict with extra and mistyped binding keys and binds it to the open round", async () => {
    const { deps, fs } = setup({ withReviewRound: true });
    const result = await recordReviewVerdict(deps, ROOT, {
      agentId: "agent-1",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage({
        storyId: 12,
        round: 99,
        commit: "2".repeat(40),
        extra: { note: "ignored" },
      }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.recorded, true);
    if (!result.ok || !result.recorded) return;
    assert.equal(result.round, 1);
    assert.equal(result.commit, HEAD_SHA);
    const stored = parseReviewVerdictEvidence(fs.file(`${ROOT}/${result.evidencePath}`) ?? "");
    assert.equal(stored.ok, true);
    if (stored.ok) {
      assert.equal(stored.evidence.storyId, STORY_ID);
      assert.equal(stored.evidence.round, 1);
      assert.equal(stored.evidence.commit, HEAD_SHA);
      assert.equal("extra" in stored.evidence, false);
    }
  });

  it("ignores verdicts without a matching open round, agent, or valid schema", async () => {
    const cases: Array<{
      setup?: SetupOptions;
      input: Parameters<typeof recordReviewVerdict>[2];
      regex: RegExp;
    }> = [
      {
        input: { agentId: "agent-1", agentType: "other", message: verdictMessage() },
        regex: /agent_type/i,
      },
      {
        input: { agentId: " ", agentType: REVIEWER_AGENT_TYPE, message: verdictMessage() },
        regex: /agent_id/i,
      },
      {
        input: { agentId: "a\u0000", agentType: REVIEWER_AGENT_TYPE, message: verdictMessage() },
        regex: /agent_id/i,
      },
      {
        input: { agentId: "agent-1", agentType: REVIEWER_AGENT_TYPE, message: "not json" },
        regex: /invalid reviewer verdict/i,
      },
    ];
    for (const entry of cases) {
      const { deps, fs, github } = setup({ withReviewRound: true, ...(entry.setup ?? {}) });
      const result = await recordReviewVerdict(deps, ROOT, entry.input);
      assert.equal(result.ok, true, String(entry.regex));
      assert.equal(result.ok && result.recorded, false, String(entry.regex));
      assert.match(result.ok && !result.recorded ? result.reason : "", entry.regex);
      assert.notEqual(stateOf(fs).reviewRound, null);
      assert.equal(await fs.entryKind(`${ROOT}/.loomcode/evidence/11/review-1.json`), "missing");
      assert.equal(github.comments.length, 0);
    }

    const noRound = setup();
    const ignored = await recordReviewVerdict(noRound.deps, ROOT, {
      agentId: "agent-1",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage(),
    });
    assert.equal(ignored.ok, true);
    assert.equal(ignored.ok && ignored.recorded, false);
    assert.match(ignored.ok && !ignored.recorded ? ignored.reason : "", /no review round is open/i);
    assert.equal(noRound.github.comments.length, 0);
  });

  it("fails closed without recording or closing the round when PR comment posting cannot bind", async () => {
    const cases: Array<[SetupOptions, RegExp]> = [
      [{ githubPr: "missing" }, /open pull request/i],
      [{ githubFindError: "gh pr list failed" }, /pull request/i],
      [{ githubCommentError: "gh pr comment failed" }, /review comment/i],
      [{ remotes: [] }, /No GitHub remote/i],
      [{ remotesError: "remote failure" }, /Cannot read Git remotes/i],
      [
        {
          stateText: stateJson({
            releaseBranch: null,
            reviewRound: {
              storyId: STORY_ID,
              round: 1,
              commit: HEAD_SHA,
              configHash: CONFIG_HASH,
              packetFiles: [
                reviewPacketDirRelative(STORY_ID, 1) + "/packet.md",
                reviewPacketDirRelative(STORY_ID, 1) + "/changes.diff",
              ],
              openedAt: CLOCK,
            },
          }),
        },
        /release branch/i,
      ],
    ];
    for (const [options, expected] of cases) {
      const { deps, fs, github } = setup({ withReviewRound: true, ...options });
      const result = await recordReviewVerdict(deps, ROOT, {
        agentId: "agent-1",
        agentType: REVIEWER_AGENT_TYPE,
        message: verdictMessage(),
      });
      assert.equal(result.ok, false, String(expected));
      assert.match(result.ok ? "" : result.message, expected);
      assert.notEqual(stateOf(fs).reviewRound, null);
      assert.equal(await fs.entryKind(`${ROOT}/.loomcode/evidence/11/review-1.json`), "missing");
      assert.equal(github.comments.length, 0);
    }
  });

  it("ignores verdicts when the repository drifted from the reviewed state", async () => {
    const cases: Array<[SetupOptions, RegExp]> = [
      [{ branch: "main" }, /not the active story branch/i],
      [{ clean: false }, /uncommitted changes/i],
      [{ headSha: "2".repeat(40) }, /no longer the reviewed commit/i],
      [
        { configText: CONFIG_TEXT.replace('"coverageTarget": 90', '"coverageTarget": 80') },
        /config hash changed/i,
      ],
      [{ verification: "{not json" }, /corrupted/i],
      [{ verification: null }, /verification evidence/i],
    ];
    for (const [options, expected] of cases) {
      const { deps, fs, github } = setup({ withReviewRound: true, ...options });
      const result = await recordReviewVerdict(deps, ROOT, {
        agentId: "agent-1",
        agentType: REVIEWER_AGENT_TYPE,
        message: verdictMessage(),
      });
      assert.equal(result.ok, true, String(expected));
      assert.equal(result.ok && result.recorded, false, String(expected));
      assert.match(result.ok && !result.recorded ? result.reason : "", expected);
      assert.notEqual(stateOf(fs).reviewRound, null);
      assert.equal(github.comments.length, 0);
    }
  });

  it("fails closed on unreadable repository, state, git, or config errors", async () => {
    const cases: Array<[SetupOptions, RegExp]> = [
      [{ rootError: "git broken" }, /Cannot resolve repository root/i],
      [{ stateText: "{not json" }, /Invalid \.loomcode\/state\.json/i],
      [{ currentBranchError: "branch failed" }, /Cannot read current branch/i],
      [{ cleanError: "status failed" }, /Cannot check working tree status/i],
      [{ resolveRefError: "rev-parse failed" }, /Cannot resolve HEAD/i],
      [{ configText: null }, /loomcode\.config\.json/i],
    ];
    for (const [options, expected] of cases) {
      const { deps } = setup({ withReviewRound: true, ...options });
      const result = await recordReviewVerdict(deps, ROOT, {
        agentId: "agent-1",
        agentType: REVIEWER_AGENT_TYPE,
        message: verdictMessage(),
      });
      assert.equal(result.ok, false, String(expected));
      assert.match(result.ok ? "" : result.message, expected);
    }

    const noRepo = new InMemoryGit(null, []);
    const noRepoResult = await recordReviewVerdict(
      {
        fs: new InMemoryFs(),
        git: noRepo,
        clock: new InMemoryClock(CLOCK),
        github: new InMemoryGitHub(),
      },
      ROOT,
      { agentId: "agent-1", agentType: REVIEWER_AGENT_TYPE, message: verdictMessage() },
    );
    assert.equal(noRepoResult.ok, false);
    assert.match(noRepoResult.ok ? "" : noRepoResult.message, /Not a Git repository/i);
  });

  it("fails closed when writing, reading back, or clearing the round fails", async () => {
    const writeFail = setup({ withReviewRound: true });
    writeFail.fs.writeError = "disk full";
    const writeResult = await recordReviewVerdict(writeFail.deps, ROOT, {
      agentId: "agent-1",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage(),
    });
    assert.equal(writeResult.ok, false);
    assert.match(
      writeResult.ok ? "" : writeResult.message,
      /Cannot write review verdict evidence/i,
    );

    const readBackFail = setup({ withReviewRound: true });
    const originalWrite = readBackFail.fs.writeFile.bind(readBackFail.fs);
    const originalRead = readBackFail.fs.readFile.bind(readBackFail.fs);
    let wroteEvidence = false;
    readBackFail.fs.writeFile = async (path, content) => {
      await originalWrite(path, content);
      if (path.includes("review-1.json")) {
        wroteEvidence = true;
        await originalWrite(path, "corrupted");
      }
    };
    readBackFail.fs.readFile = async (path) => {
      if (wroteEvidence && path.includes("review-1.json")) {
        return originalRead(path);
      }
      return originalRead(path);
    };
    const readBack = await recordReviewVerdict(readBackFail.deps, ROOT, {
      agentId: "agent-1",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage(),
    });
    assert.equal(readBack.ok, false);
    assert.match(readBack.ok ? "" : readBack.message, /could not be validated/i);
    assert.notEqual(stateOf(readBackFail.fs).reviewRound, null);

    const clearFail = setup({ withReviewRound: true });
    const originalClearWrite = clearFail.fs.writeFile.bind(clearFail.fs);
    clearFail.fs.writeFile = async (path, content) => {
      if (path.endsWith("/state.json")) throw new Error("state denied");
      return originalClearWrite(path, content);
    };
    const clearResult = await recordReviewVerdict(clearFail.deps, ROOT, {
      agentId: "agent-1",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage(),
    });
    assert.equal(clearResult.ok, false);
    assert.match(clearResult.ok ? "" : clearResult.message, /recording review verdict|clear/i);
    assert.notEqual(stateOf(clearFail.fs).reviewRound, null);
    assert.equal(
      await clearFail.fs.entryKind(`${ROOT}/.loomcode/evidence/11/review-1.json`),
      "file",
    );

    const targetDir = setup({ withReviewRound: true });
    targetDir.fs.seedDir(`${ROOT}/.loomcode/evidence/11/review-1.json`);
    const dirResult = await recordReviewVerdict(targetDir.deps, ROOT, {
      agentId: "agent-1",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage(),
    });
    assert.equal(dirResult.ok, false);
    assert.match(dirResult.ok ? "" : dirResult.message, /review-1\.json/i);
  });
});

describe("app/review getReviewStatus", () => {
  it("reports a pending round and then the recorded verdict", async () => {
    const { deps, fs } = setup();
    const noStory = setup({ stateText: stateJson({ activeStory: null }) });
    const noStoryResult = await getReviewStatus(noStory.deps, ROOT);
    assert.equal(noStoryResult.ok, false);
    assert.match(noStoryResult.ok ? "" : noStoryResult.message, /No active story/i);

    const none = await getReviewStatus(deps, ROOT);
    assert.equal(none.ok, false);
    assert.match(none.ok ? "" : none.message, /No review round has been opened/i);

    const opened = await openReviewRound(deps, ROOT);
    assert.equal(opened.ok, true);
    const pending = await getReviewStatus(deps, ROOT);
    assert.equal(pending.ok, true);
    if (pending.ok) {
      assert.equal(pending.status, "pending");
      assert.equal(pending.round, 1);
      assert.equal(pending.storyId, STORY_ID);
      assert.equal(pending.commit, HEAD_SHA);
      assert.equal(pending.configHash, CONFIG_HASH);
      assert.ok(pending.packetFiles.length >= 2);
    }

    const recorded = await recordReviewVerdict(deps, ROOT, {
      agentId: "agent-1",
      agentType: REVIEWER_AGENT_TYPE,
      message: verdictMessage(),
    });
    assert.equal(recorded.ok, true);
    const status = await getReviewStatus(deps, ROOT);
    assert.equal(status.ok, true);
    if (status.ok) {
      assert.equal(status.status, "recorded");
      assert.equal(status.round, 1);
      assert.equal(status.commit, HEAD_SHA);
      assert.equal(status.configHash, CONFIG_HASH);
      assert.equal(status.verdict, "PASS");
      assert.equal(status.agentId, "agent-1");
      assert.equal(status.agentType, REVIEWER_AGENT_TYPE);
      assert.equal(status.findings.length, 1);
      assert.equal(status.evidencePath, ".loomcode/evidence/11/review-1.json");
      assert.equal(status.recordedAt, CLOCK);
    }
    assert.ok(fs.file(`${ROOT}/.loomcode/evidence/11/review-1.json`) !== undefined);
  });

  it("fails closed when recorded evidence is corrupt, mismatched, or non-regular", async () => {
    const { deps: corruptDeps, fs: corruptFs } = setup({ existingReviewFiles: [1] });
    corruptFs.seedFile(`${ROOT}/.loomcode/evidence/11/review-1.json`, "{not json");
    const corruptResult = await getReviewStatus(corruptDeps, ROOT);
    assert.equal(corruptResult.ok, false);
    assert.match(corruptResult.ok ? "" : corruptResult.message, /corrupted/i);

    const { deps: dirDeps, fs: dirFs } = setup();
    dirFs.seedDir(`${ROOT}/.loomcode/evidence/11/review-1.json`);
    const dirResult = await getReviewStatus(dirDeps, ROOT);
    assert.equal(dirResult.ok, false);
    assert.match(dirResult.ok ? "" : dirResult.message, /review-1\.json/i);

    const wrongStory = setup({
      existingReviewFiles: [1],
      stateText: stateJson({
        activeStory: {
          id: 12,
          title: "Other",
          type: "behavior",
          branch: "task/12-other",
        },
      }),
    });
    const wrongStoryResult = await getReviewStatus(wrongStory.deps, ROOT);
    assert.equal(wrongStoryResult.ok, false);
    assert.match(
      wrongStoryResult.ok ? "" : wrongStoryResult.message,
      /No review round has been opened/i,
    );

    const movedHead = setup({ existingReviewFiles: [1], headSha: "2".repeat(40) });
    const movedHeadResult = await getReviewStatus(movedHead.deps, ROOT);
    assert.equal(movedHeadResult.ok, false);
    assert.match(movedHeadResult.ok ? "" : movedHeadResult.message, /bound to commit/i);

    const configChanged = setup({
      existingReviewFiles: [1],
      configText: CONFIG_TEXT.replace('"coverageTarget": 90', '"coverageTarget": 80'),
    });
    const configChangedResult = await getReviewStatus(configChanged.deps, ROOT);
    assert.equal(configChangedResult.ok, false);
    assert.match(configChangedResult.ok ? "" : configChangedResult.message, /config hash/i);

    const missingConfig = setup({ existingReviewFiles: [1], configText: null });
    const missingConfigResult = await getReviewStatus(missingConfig.deps, ROOT);
    assert.equal(missingConfigResult.ok, false);

    const rootNull = new InMemoryGit(null, []);
    const rootResult = await getReviewStatus(
      { fs: new InMemoryFs(), git: rootNull, clock: new InMemoryClock(CLOCK) },
      ROOT,
    );
    assert.equal(rootResult.ok, false);
    assert.match(rootResult.ok ? "" : rootResult.message, /Not a Git repository/i);

    const headError = setup({ existingReviewFiles: [1], resolveRefError: "rev-parse failed" });
    const headErrorResult = await getReviewStatus(headError.deps, ROOT);
    assert.equal(headErrorResult.ok, false);
    assert.match(headErrorResult.ok ? "" : headErrorResult.message, /Cannot resolve HEAD/i);
  });

  it("reports pending without requiring the repository to stay on the reviewed commit", async () => {
    const { deps } = setup({ withReviewRound: true, headSha: "2".repeat(40) });
    const pending = await getReviewStatus(deps, ROOT);
    assert.equal(pending.ok, true);
    if (pending.ok) assert.equal(pending.status, "pending");
  });

  it("fails closed when review evidence parent directories are invalid", async () => {
    const { deps } = setup({ evidenceDirKind: "file" });
    const result = await getReviewStatus(deps, ROOT);
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.message, /expected a directory/i);
  });
});
