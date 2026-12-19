import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { loadCoreModule, repoRoot } from "../helpers/fixtures.ts";
import { assertTask006Error, loadTask006Modules } from "../helpers/task006.ts";

function artifactDoc(documentId: string, revision: number, status?: string): string {
  return [
    "# Artifact",
    "",
    `- Document ID: \`${documentId}\``,
    `- Revision: \`${revision}\``,
    ...(status !== undefined ? [`- Status: \`${status}\``] : []),
    "- Target release: `v0.1.0`",
    "",
    "Body content.",
    "",
  ].join("\n");
}

function taskArtifact(taskId: string, branch: string): string {
  return [
    `# Task: ${taskId}`,
    "",
    `- Task ID: \`${taskId}\``,
    `- Branch: \`${branch}\``,
    "- Release: `v0.1.0`",
    "",
    "## Scope",
    "",
    "Task scope.",
    "",
  ].join("\n");
}

test("parseArtifactSnapshot parses document headers, ignores Status, derives task artifacts, and rejects invalid snapshots", async () => {
  const { status } = await loadTask006Modules();
  const withStatus = status.parseArtifactSnapshot(
    ".loom/design/design.md",
    artifactDoc("design", 10, "draft"),
  );
  const withoutStatus = status.parseArtifactSnapshot(
    ".loom/design/design.md",
    artifactDoc("design", 10),
  );
  assert.equal(withStatus.documentId, "design");
  assert.equal(withStatus.revision, 10);
  assert.equal(withStatus.path, ".loom/design/design.md");
  assert.equal(withStatus.targetRelease, "v0.1.0");
  assert.match(withStatus.contentSha256, /^[0-9a-f]{64}$/);
  assert.notEqual(withStatus.contentSha256, withoutStatus.contentSha256);

  const task = status.parseArtifactSnapshot(
    ".loom/tasks/task-001/task.md",
    taskArtifact("task-001", "task/task-001-baseline"),
  );
  assert.equal(task.documentId, "task-001");
  assert.equal(task.revision, 1);
  assert.equal(task.taskId, "task-001");
  assert.equal(task.branch, "task/task-001-baseline");
  assert.equal(task.targetRelease, "v0.1.0");

  const taskWithoutOptional = status.parseArtifactSnapshot(
    ".loom/tasks/task-002/task.md",
    "# Task: task-002\n\n- Task ID: `task-002`\n",
  );
  assert.equal(taskWithoutOptional.documentId, "task-002");
  assert.equal(taskWithoutOptional.revision, 1);

  for (const [path, content] of [
    ["", "body"],
    ["../escape.md", artifactDoc("x", 1)],
    [".loom/design/design.md", "no headers"],
    [".loom/design/design.md", artifactDoc("design", 0)],
    [".loom/design/design.md", artifactDoc("design", 1.5)],
    [".loom/design/design.md", artifactDoc("", 1)],
    [".loom/tasks/task-003/task.md", "# Task\n\n- Task ID: `bad id!`\n"],
    [".loom/other/file.md", "no headers"],
  ]) {
    assert.throws(
      () => status.parseArtifactSnapshot(path, content),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }
});

test("pinned bootstrap approvals accept only exact historical records and matching artifact content", async () => {
  const { status } = await loadTask006Modules();
  const requirementsPath = ".loom/requirements/requirements.md";
  const architecturePath = ".loom/architecture/architecture.md";
  const requirementsContent = await readFile(join(repoRoot, requirementsPath), "utf8");
  const architectureContent = await readFile(join(repoRoot, architecturePath), "utf8");
  const requirementsApprovalPath = ".loom/evidence/approvals/requirements-r5.md";
  const architectureApprovalPath = ".loom/evidence/approvals/architecture-r7.md";
  const requirementsApproval = await readFile(join(repoRoot, requirementsApprovalPath), "utf8");
  const architectureApproval = await readFile(join(repoRoot, architectureApprovalPath), "utf8");
  assert.equal(status.PINNED_BOOTSTRAP_APPROVALS.length, 2);

  const parsed = status.parseBootstrapApprovalRecord(
    requirementsApprovalPath,
    requirementsApproval,
  );
  assert.equal(parsed.artifact, requirementsPath);
  assert.equal(parsed.documentId, "requirements");
  assert.equal(parsed.revision, 5);
  assert.equal(parsed.prNumber, 1);
  assert.equal(parsed.artifactCommit, "9dc9b8c");
  assert.equal(parsed.decision, "APPROVED");

  const requirementsArtifact = status.parseArtifactSnapshot(requirementsPath, requirementsContent);
  const accepted = status.evaluatePinnedBootstrapApproval(
    requirementsApprovalPath,
    requirementsApproval,
    requirementsArtifact,
  );
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.record?.approver, "codingpotato");

  const architectureArtifact = status.parseArtifactSnapshot(architecturePath, architectureContent);
  const architectureAccepted = status.evaluatePinnedBootstrapApproval(
    architectureApprovalPath,
    architectureApproval,
    architectureArtifact,
  );
  assert.equal(architectureAccepted.accepted, true);

  const unpinned = status.evaluatePinnedBootstrapApproval(
    ".loom/evidence/approvals/design-r10.md",
    requirementsApproval,
    requirementsArtifact,
  );
  assert.equal(unpinned.accepted, false);
  assert.match(unpinned.reason ?? "", /pinned|unsigned/i);

  const tampered = requirementsApproval.replace("- Revision: `5`", "- Revision: `6`");
  const tamperedResult = status.evaluatePinnedBootstrapApproval(
    requirementsApprovalPath,
    tampered,
    requirementsArtifact,
  );
  assert.equal(tamperedResult.accepted, false);
  assert.match(tamperedResult.reason ?? "", /mismatch|tamper/i);

  const editedArtifact = status.parseArtifactSnapshot(
    requirementsPath,
    requirementsContent.replace("pending-developer-approval", "approved"),
  );
  const staleResult = status.evaluatePinnedBootstrapApproval(
    requirementsApprovalPath,
    requirementsApproval,
    editedArtifact,
  );
  assert.equal(staleResult.accepted, false);
  assert.match(staleResult.reason ?? "", /content|stale|hash/i);
  const missingArtifact = status.evaluatePinnedBootstrapApproval(
    requirementsApprovalPath,
    requirementsApproval,
    null,
  );
  assert.equal(missingArtifact.accepted, false);

  for (const malformed of [
    "",
    "# Developer Approval\n",
    requirementsApproval.replace("- Artifact: `.loom/requirements/requirements.md`\n", ""),
    requirementsApproval.replace("- Pull request: #1", "- Pull request: bad"),
    requirementsApproval.replace("- Decision: `APPROVED`", "- Decision: `REJECTED`"),
    requirementsApproval.replace("- Timestamp: `2026-12-19T07:29:45Z`", "- Timestamp: `bad`"),
    requirementsApproval.replace(
      "- Artifact content SHA-256: `",
      "- Artifact content SHA-256: `zz",
    ),
  ]) {
    assert.throws(
      () => status.parseBootstrapApprovalRecord(requirementsApprovalPath, malformed),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }
});

test("categoryForLifecycle maps every lifecycle deterministically", async () => {
  const { status } = await loadTask006Modules();
  assert.deepEqual(status.STATUS_CATEGORIES, [
    "completed",
    "pending",
    "blocked",
    "stale",
    "failed",
  ]);
  assert.deepEqual(status.ARTIFACT_LIFECYCLES, [
    "draft",
    "in_review",
    "changes_requested",
    "approved",
    "reviewed",
    "merged",
    "superseded",
    "accepted",
    "released",
    "blocked",
  ]);
  const expected: Record<string, string> = {
    draft: "pending",
    in_review: "pending",
    changes_requested: "blocked",
    approved: "completed",
    reviewed: "completed",
    merged: "completed",
    superseded: "stale",
    accepted: "completed",
    released: "completed",
    blocked: "blocked",
  };
  for (const [lifecycle, category] of Object.entries(expected)) {
    assert.equal(status.categoryForLifecycle(lifecycle), category);
  }
  assert.throws(
    () => status.categoryForLifecycle("unknown"),
    (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
  );
});

test("buildArtifactsStateProjection derives supersession, pinned approvals, signed evidence, reviews, acceptance, and task bootstrap status", async () => {
  const { status } = await loadTask006Modules();
  const requirementsPath = ".loom/requirements/requirements.md";
  const architecturePath = ".loom/architecture/architecture.md";
  const requirementsContent = await readFile(join(repoRoot, requirementsPath), "utf8");
  const architectureContent = await readFile(join(repoRoot, architecturePath), "utf8");
  const requirementsApprovalPath = ".loom/evidence/approvals/requirements-r5.md";
  const architectureApprovalPath = ".loom/evidence/approvals/architecture-r7.md";
  const requirementsApproval = await readFile(join(repoRoot, requirementsApprovalPath), "utf8");
  const architectureApproval = await readFile(join(repoRoot, architectureApprovalPath), "utf8");
  const designPath = ".loom/design/design.md";
  const designContent = artifactDoc("design", 10);
  const designArtifact = status.parseArtifactSnapshot(designPath, designContent);
  const planPath = ".loom/releases/v0.1.0/plan.md";
  const planContent = artifactDoc("release-plan", 10);
  const backlogPath = ".loom/releases/v0.1.0/backlog.md";
  const backlogContent = artifactDoc("backlog", 10);
  const changePath = ".loom/changes/change-1.md";
  const changeContent = artifactDoc("change-1", 1);
  const taskOnePath = ".loom/tasks/task-001/task.md";
  const taskOneContent = taskArtifact("task-001", "task/task-001-baseline");
  const taskTwoPath = ".loom/tasks/task-002/task.md";
  const taskTwoContent = taskArtifact("task-002", "task/task-002-keys");
  const taskThreePath = ".loom/tasks/task-003/task.md";
  const taskThreeContent = taskArtifact("task-003", "task/task-003-git");
  const taskTenPath = ".loom/tasks/task-010/task.md";
  const taskTenContent = taskArtifact("task-010", "task/task-010-later");

  const projection = status.buildArtifactsStateProjection({
    artifacts: [
      { path: requirementsPath, content: artifactDoc("requirements", 4) },
      { path: requirementsPath, content: requirementsContent },
      { path: architecturePath, content: architectureContent },
      { path: designPath, content: designContent },
      { path: planPath, content: planContent },
      { path: backlogPath, content: backlogContent },
      { path: changePath, content: changeContent },
      { path: taskOnePath, content: taskOneContent },
      { path: taskTwoPath, content: taskTwoContent },
      { path: taskThreePath, content: taskThreeContent },
      { path: taskTenPath, content: taskTenContent },
    ],
    bootstrapApprovals: [
      { path: requirementsApprovalPath, content: requirementsApproval },
      { path: architectureApprovalPath, content: architectureApproval },
      {
        path: ".loom/evidence/approvals/design-r10.md",
        content: requirementsApproval.replace("requirements", "design"),
      },
    ],
    approvals: [
      {
        path: ".loom/evidence/approvals/design-r10.json",
        payload: {
          artifact: designPath,
          documentId: "design",
          revision: 10,
          contentSha256: designArtifact.contentSha256,
          commitSha: "1".repeat(40),
          baseCommitSha: "2".repeat(40),
          prNumber: 10,
          approvedAt: "2026-12-19T10:00:00.000Z",
        },
      },
      {
        path: ".loom/evidence/approvals/stale-design.json",
        payload: {
          artifact: designPath,
          documentId: "design",
          revision: 9,
          contentSha256: "f".repeat(64),
          commitSha: "1".repeat(40),
          baseCommitSha: "2".repeat(40),
          prNumber: 11,
          approvedAt: "2026-12-19T10:00:00.000Z",
        },
      },
    ],
    reviews: [
      {
        path: ".loom/evidence/reviews/pr-10-r1.json",
        authoritative: true,
        artifactPaths: [backlogPath],
        payload: {
          prNumber: 10,
          round: 1,
          baseCommitSha: "2".repeat(40),
          headCommitSha: "1".repeat(40),
          subjectTreeSha: "3".repeat(40),
          verdict: "approved",
          githubMarker: "<!-- loomcode:review:10:1:3333333333333333333333333333333333333333 -->",
          bodyDigest: "4".repeat(64),
          githubReviewId: "100",
          githubCommentId: "200",
          reviewedAt: "2026-12-19T10:00:00.000Z",
        },
      },
      {
        path: ".loom/evidence/reviews/pr-11-r1.json",
        authoritative: true,
        artifactPaths: [changePath],
        payload: {
          prNumber: 11,
          round: 1,
          baseCommitSha: "2".repeat(40),
          headCommitSha: "1".repeat(40),
          subjectTreeSha: "3".repeat(40),
          verdict: "changes_requested",
          githubMarker: "<!-- loomcode:review:11:1:3333333333333333333333333333333333333333 -->",
          bodyDigest: "4".repeat(64),
          githubReviewId: "101",
          githubCommentId: "201",
          reviewedAt: "2026-12-19T10:00:00.000Z",
        },
      },
      {
        path: ".loom/evidence/reviews/unverified.json",
        authoritative: false,
        artifactPaths: [backlogPath],
        payload: {
          prNumber: 12,
          round: 1,
          verdict: "approved",
        },
      },
    ],
    acceptances: [
      {
        path: ".loom/evidence/acceptance/v0.1.0.json",
        payload: {
          version: "v0.1.0",
          candidateTreeSha: "5".repeat(40),
          releaseBranchHead: "6".repeat(40),
          baseCommitSha: "7".repeat(40),
          acceptedAt: "2026-12-19T10:00:00.000Z",
          prNumber: 20,
        },
      },
    ],
    verification: [
      {
        path: ".loom/evidence/verification/plan-verify.json",
        artifactPaths: [planPath],
        payload: { checkName: "format" },
      },
    ],
    taskBootstrap: [
      {
        taskId: "task-001",
        tddPath: ".loom/evidence/tdd/task-001-bootstrap.md",
        verificationPath: ".loom/evidence/verification/task-001-bootstrap.md",
        reviewPath: ".loom/evidence/reviews/pr-4-r4.md",
        reviewVerdict: "approved",
        prNumber: 4,
        merged: true,
        mergeCommitSha: "8".repeat(40),
      },
      {
        taskId: "task-002",
        tddPath: ".loom/evidence/tdd/task-002-bootstrap.md",
        verificationPath: ".loom/evidence/verification/task-002-bootstrap.md",
        reviewPath: ".loom/evidence/reviews/pr-5-r3.md",
        reviewVerdict: "changes_requested",
        prNumber: 5,
        merged: false,
      },
      {
        taskId: "task-003",
        tddPath: ".loom/evidence/tdd/task-003-bootstrap.md",
        verificationPath: ".loom/evidence/verification/task-003-bootstrap.md",
        reviewPath: ".loom/evidence/reviews/pr-6-r2.md",
        reviewVerdict: "approved",
        prNumber: 6,
        merged: false,
      },
      {
        taskId: "task-010",
        tddPath: ".loom/evidence/tdd/task-010-bootstrap.md",
        verificationPath: ".loom/evidence/verification/task-010-bootstrap.md",
        reviewPath: ".loom/evidence/reviews/pr-30-r1.md",
        reviewVerdict: "approved",
        prNumber: 30,
        merged: true,
        mergeCommitSha: "9".repeat(40),
      },
    ],
    tags: ["v0.1.0"],
  });

  const find = (path: string, revision?: number) =>
    projection.artifacts.find(
      (entry) =>
        entry.key.path === path && (revision === undefined || entry.key.revision === revision),
    );
  const oldRequirements = find(requirementsPath, 4);
  const currentRequirements = find(requirementsPath, 5);
  assert.equal(oldRequirements?.lifecycle, "superseded");
  assert.equal(oldRequirements?.category, "stale");
  assert.deepEqual(oldRequirements?.supersededBy, currentRequirements?.key);
  assert.equal(currentRequirements?.lifecycle, "approved");
  assert.equal(currentRequirements?.category, "completed");
  assert.deepEqual(currentRequirements?.provenance.approvals, [requirementsApprovalPath]);
  assert.deepEqual(currentRequirements?.provenance.pullRequests, [1]);

  const architecture = find(architecturePath);
  assert.equal(architecture?.lifecycle, "approved");
  assert.equal(architecture?.provenance.approvals.length, 1);

  const design = find(designPath);
  assert.equal(design?.lifecycle, "approved");
  assert.deepEqual(design?.provenance.approvals, [".loom/evidence/approvals/design-r10.json"]);
  assert.deepEqual(design?.provenance.commits, ["1".repeat(40)]);
  assert.deepEqual(design?.provenance.pullRequests, [10]);

  const plan = find(planPath);
  assert.equal(plan?.lifecycle, "accepted");
  assert.deepEqual(plan?.provenance.acceptance, [".loom/evidence/acceptance/v0.1.0.json"]);
  assert.deepEqual(plan?.provenance.verification, [".loom/evidence/verification/plan-verify.json"]);
  assert.deepEqual(plan?.provenance.pullRequests, [20]);

  const backlog = find(backlogPath);
  assert.equal(backlog?.lifecycle, "reviewed");
  assert.deepEqual(backlog?.provenance.reviews, [".loom/evidence/reviews/pr-10-r1.json"]);

  const change = find(changePath);
  assert.equal(change?.lifecycle, "changes_requested");
  assert.equal(change?.category, "blocked");

  const taskOne = find(taskOnePath);
  assert.equal(taskOne?.lifecycle, "merged");
  assert.equal(taskOne?.category, "completed");
  assert.deepEqual(taskOne?.provenance.tdd, [".loom/evidence/tdd/task-001-bootstrap.md"]);
  assert.deepEqual(taskOne?.provenance.verification, [
    ".loom/evidence/verification/task-001-bootstrap.md",
  ]);
  assert.deepEqual(taskOne?.provenance.reviews, [".loom/evidence/reviews/pr-4-r4.md"]);
  assert.deepEqual(taskOne?.provenance.pullRequests, [4]);
  assert.deepEqual(taskOne?.provenance.commits, ["8".repeat(40)]);

  const taskTwo = find(taskTwoPath);
  assert.equal(taskTwo?.lifecycle, "changes_requested");
  assert.equal(taskTwo?.category, "blocked");
  const taskThree = find(taskThreePath);
  assert.equal(taskThree?.lifecycle, "reviewed");
  assert.equal(taskThree?.category, "completed");
  const taskTen = find(taskTenPath);
  assert.equal(taskTen?.lifecycle, "draft");
  assert.equal(taskTen?.category, "pending");

  assert.deepEqual(
    projection.artifacts.map((entry) => entry.key.path),
    [
      requirementsPath,
      requirementsPath,
      architecturePath,
      designPath,
      planPath,
      backlogPath,
      changePath,
      taskOnePath,
      taskTwoPath,
      taskThreePath,
      taskTenPath,
    ],
  );
  assert.equal("status" in projection.artifacts[0], false);
  assert.equal(
    projection.artifacts.every((entry) => entry.provenance.tags.length === 0),
    true,
  );
});

test("artifact and cleanup projection validators reject malformed shapes and compareProjection detects missing/drift/tamper", async () => {
  const { status } = await loadTask006Modules();
  const validArtifacts = {
    version: 1,
    artifacts: [
      {
        key: {
          documentId: "design",
          revision: 10,
          path: ".loom/design/design.md",
          contentSha256: "a".repeat(64),
        },
        lifecycle: "approved",
        category: "completed",
        provenance: {
          approvals: [],
          reviews: [],
          verification: [],
          acceptance: [],
          tdd: [],
          commits: [],
          pullRequests: [],
          tags: [],
        },
      },
    ],
  };
  assert.deepEqual(status.validateArtifactsStateProjection(validArtifacts), validArtifacts);
  assert.deepEqual(
    status.validateArtifactsStateProjection(structuredClone(validArtifacts)),
    validArtifacts,
  );

  for (const malformed of [
    null,
    {},
    { version: 2, artifacts: [] },
    { version: 1, artifacts: "nope" },
    { version: 1, artifacts: [null] },
    {
      version: 1,
      artifacts: [
        {
          key: { documentId: "", revision: 1, path: "x", contentSha256: "a".repeat(64) },
          lifecycle: "approved",
          category: "completed",
          provenance: validArtifacts.artifacts[0].provenance,
        },
      ],
    },
    {
      version: 1,
      artifacts: [
        {
          key: validArtifacts.artifacts[0].key,
          lifecycle: "bogus",
          category: "completed",
          provenance: validArtifacts.artifacts[0].provenance,
        },
      ],
    },
    {
      version: 1,
      artifacts: [
        {
          key: validArtifacts.artifacts[0].key,
          lifecycle: "approved",
          category: "completed",
          supersededBy: { documentId: "design", revision: 9 },
          provenance: validArtifacts.artifacts[0].provenance,
        },
      ],
    },
    {
      version: 1,
      artifacts: [
        {
          key: validArtifacts.artifacts[0].key,
          lifecycle: "approved",
          category: "completed",
          provenance: { approvals: "nope" },
        },
      ],
    },
  ]) {
    assert.throws(
      () => status.validateArtifactsStateProjection(malformed),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }

  const validCleanup = {
    version: 1,
    pending: true,
    targets: [
      {
        repository: "silicaloom/loomcode",
        branch: "task/task-001-baseline",
        remote: "origin",
        mergedPrNumber: 4,
        reviewedHeadCommit: "1".repeat(40),
        worktreePaths: ["/tmp/worktree"],
        cleanupStatus: "blocked",
        blockers: [
          {
            code: "WORKTREE_DIRTY",
            message: "worktree is dirty",
            path: "/tmp/worktree",
            nextAction: "Commit or stash changes.",
          },
        ],
        taskId: "task-001",
        ownerRole: "author",
      },
    ],
  };
  assert.deepEqual(status.validateCleanupStateProjection(validCleanup), validCleanup);
  for (const malformed of [
    null,
    { version: 1, pending: "yes", targets: [] },
    { version: 1, pending: false, targets: "nope" },
    { version: 1, pending: false, targets: [null] },
    {
      version: 1,
      pending: false,
      targets: [{ ...validCleanup.targets[0], branch: "" }],
    },
    {
      version: 1,
      pending: false,
      targets: [{ ...validCleanup.targets[0], cleanupStatus: "weird" }],
    },
    {
      version: 1,
      pending: false,
      targets: [{ ...validCleanup.targets[0], blockers: [{}] }],
    },
    {
      version: 1,
      pending: false,
      targets: [{ ...validCleanup.targets[0], worktreePaths: [42] }],
    },
  ]) {
    assert.throws(
      () => status.validateCleanupStateProjection(malformed),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }

  const expected = validArtifacts;
  assert.equal(status.compareProjection(expected, null).status, "missing");
  assert.equal(
    status.compareProjection(expected, `${JSON.stringify(expected, null, 2)}\n`).status,
    "current",
  );
  assert.equal(
    status.compareProjection(expected, JSON.stringify({ ...expected, artifacts: [] })).status,
    "drifted",
  );
  assert.equal(status.compareProjection(expected, "{bad json").status, "tampered");
  assert.equal(
    status.compareProjection(expected, JSON.stringify({ version: 1, artifacts: [] }), (raw) => {
      status.validateArtifactsStateProjection(raw);
      return raw;
    }).status,
    "tampered",
  );
  assert.equal(
    status.compareProjection(
      validCleanup,
      JSON.stringify({ ...validCleanup, pending: false }),
      (raw) => status.validateCleanupStateProjection(raw),
    ).status,
    "drifted",
  );
  assert.equal(
    (status.compareProjection(expected, "{bad json", () => null).reason ?? "").length > 0,
    true,
  );
});

test("parseBranchOwnershipProjection validates ownership records", async () => {
  const { status } = await loadTask006Modules();
  const record = {
    repository: "silicaloom/loomcode",
    branch: "task/task-001-baseline",
    remote: "origin",
    ownerRole: "author",
    taskId: "task-001",
    prNumber: 4,
    createdFromCommitSha: "1".repeat(40),
    reviewedHeadCommit: "2".repeat(40),
    mergedPrNumber: 4,
    recordedAt: "2026-12-19T10:00:00.000Z",
  };
  const parsed = status.parseBranchOwnershipProjection({
    version: 1,
    branches: [
      record,
      {
        ...record,
        taskId: undefined,
        prNumber: undefined,
        reviewedHeadCommit: undefined,
        mergedPrNumber: undefined,
      },
    ],
  });
  assert.equal((parsed.branches as unknown[]).length, 2);
  for (const malformed of [
    null,
    { version: 2, branches: [] },
    { version: 1, branches: "nope" },
    { version: 1, branches: [null] },
    { version: 1, branches: [{ ...record, repository: "" }] },
    { version: 1, branches: [{ ...record, branch: "refs/heads/task/x" }] },
    { version: 1, branches: [{ ...record, remote: "" }] },
    { version: 1, branches: [{ ...record, ownerRole: "" }] },
    { version: 1, branches: [{ ...record, createdFromCommitSha: "short" }] },
    { version: 1, branches: [{ ...record, reviewedHeadCommit: "short" }] },
    { version: 1, branches: [{ ...record, mergedPrNumber: 0 }] },
    { version: 1, branches: [{ ...record, recordedAt: "bad" }] },
    { version: 1, branches: [{ ...record, prNumber: 0 }] },
    { version: 1, branches: [{ ...record, taskId: "bad id" }] },
  ]) {
    assert.throws(
      () => status.parseBranchOwnershipProjection(malformed),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }
});

test("deriveDurableActiveTask derives active work, cleanup-pending, and completed state from durable inputs", async () => {
  const { status } = await loadTask006Modules();
  assert.equal(status.extractTaskIdFromBranch("task/task-001-baseline"), "task-001");
  assert.equal(status.extractTaskIdFromBranch("task/req-001-requirements"), "req-001");
  assert.equal(status.extractTaskIdFromBranch("release/v0.1.0"), null);
  assert.equal(status.extractTaskIdFromBranch("task/invalid"), null);
  assert.equal(
    status.extractTaskIdFromPath(".loom/evidence/tdd/task-001-bootstrap.md"),
    "task-001",
  );
  assert.equal(
    status.extractTaskIdFromPath(".loom/evidence/verification/task-004-bootstrap.md"),
    "task-004",
  );
  assert.equal(status.extractTaskIdFromPath(".loom/tasks/task-005/task.md"), "task-005");
  assert.equal(status.extractTaskIdFromPath(".loom/design/design.md"), null);

  const cleanupPending = status.deriveDurableActiveTask({
    taskEvidencePaths: [],
    taskBranches: [],
    pullRequests: [],
    cleanupPending: true,
    cleanupTargets: [
      {
        repository: "silicaloom/loomcode",
        branch: "task/task-001-baseline",
        remote: "origin",
        mergedPrNumber: 4,
        reviewedHeadCommit: "1".repeat(40),
        worktreePaths: [],
        cleanupStatus: "blocked",
        blockers: [],
        taskId: "task-001",
      },
    ],
  });
  assert.equal(cleanupPending?.state, "cleanup-pending");
  assert.equal(cleanupPending?.taskId, "task-001");
  assert.equal(cleanupPending?.branch, "task/task-001-baseline");
  assert.equal(cleanupPending?.prNumber, 4);
  assert.equal(cleanupPending?.stale, false);

  const cleanupWithoutTargets = status.deriveDurableActiveTask({
    taskEvidencePaths: [],
    taskBranches: [],
    pullRequests: [],
    cleanupPending: true,
  });
  assert.equal(cleanupWithoutTargets?.taskId, "cleanup");
  assert.equal(cleanupWithoutTargets?.state, "cleanup-pending");

  const openPr = status.deriveDurableActiveTask({
    taskEvidencePaths: [],
    taskBranches: [],
    pullRequests: [
      { number: 8, state: "open", merged: false, headBranch: "task/task-004-sandbox" },
      { number: 7, state: "open", merged: false, headBranch: "task/task-003-git" },
      { number: 3, state: "closed", merged: false, headBranch: "task/task-002-keys" },
      { number: 2, state: "open", merged: false, headBranch: "docs/readme" },
    ],
    cleanupPending: false,
  });
  assert.equal(openPr?.state, "active");
  assert.equal(openPr?.prNumber, 7);
  assert.equal(openPr?.taskId, "task-003");
  assert.equal(openPr?.branch, "task/task-003-git");

  const branchWork = status.deriveDurableActiveTask({
    taskEvidencePaths: [],
    taskBranches: [
      { branch: "task/task-002-keys", worktreePath: "/tmp/wt" },
      { branch: "task/task-001-baseline" },
    ],
    pullRequests: [
      { number: 4, state: "closed", merged: true, headBranch: "task/task-001-baseline" },
    ],
    cleanupPending: false,
  });
  assert.equal(branchWork?.taskId, "task-002");
  assert.equal(branchWork?.worktreePath, "/tmp/wt");
  assert.equal(branchWork?.branch, "task/task-002-keys");

  const evidenceWork = status.deriveDurableActiveTask({
    taskEvidencePaths: [
      ".loom/evidence/tdd/task-001-bootstrap.md",
      ".loom/evidence/verification/task-002-bootstrap.md",
    ],
    taskBranches: [],
    pullRequests: [
      { number: 4, state: "closed", merged: true, headBranch: "task/task-001-baseline" },
    ],
    cleanupPending: false,
  });
  assert.equal(evidenceWork?.taskId, "task-002");
  assert.equal(evidenceWork?.state, "active");

  const completed = status.deriveDurableActiveTask({
    taskEvidencePaths: [".loom/evidence/tdd/task-001-bootstrap.md", ".loom/tasks/task-002/task.md"],
    taskBranches: [],
    pullRequests: [
      { number: 4, state: "closed", merged: true, headBranch: "task/task-001-baseline" },
      { number: 5, state: "closed", merged: true, headBranch: "task/task-002-keys" },
    ],
    cleanupPending: false,
  });
  assert.equal(completed, null);

  const branchMerged = status.deriveDurableActiveTask({
    taskEvidencePaths: [],
    taskBranches: [{ branch: "task/task-001-baseline" }],
    pullRequests: [
      { number: 4, state: "closed", merged: true, headBranch: "task/task-001-baseline" },
    ],
    cleanupPending: false,
  });
  assert.equal(branchMerged, null);
});

test("computeNextAction prioritizes blockers, cleanup-pending, active task, and projection rebuilds", async () => {
  const { status } = await loadTask006Modules();
  assert.deepEqual(
    status.computeNextAction({
      blockers: [
        { code: "X", message: "first", nextAction: "fix first" },
        { code: "Y", message: "second", nextAction: "fix second" },
      ],
      cleanupPending: true,
      activeTask: { taskId: "task-001", state: "active", stale: false },
      projections: [{ status: "missing" }],
    }),
    { category: "blocked", nextAction: "fix first" },
  );
  assert.deepEqual(
    status.computeNextAction({
      blockers: [{ code: "X", message: "first" }],
      cleanupPending: false,
      activeTask: null,
    }),
    { category: "blocked", nextAction: "first" },
  );
  assert.equal(
    status.computeNextAction({
      blockers: [],
      cleanupPending: true,
      activeTask: null,
    }).category,
    "blocked",
  );
  assert.match(
    status.computeNextAction({
      blockers: [],
      cleanupPending: true,
      activeTask: null,
    }).nextAction,
    /cleanup/i,
  );
  const active = status.computeNextAction({
    blockers: [],
    cleanupPending: false,
    activeTask: { taskId: "task-002", state: "active", stale: false },
  });
  assert.equal(active.category, "pending");
  assert.match(active.nextAction, /task-002/);
  const rebuild = status.computeNextAction({
    blockers: [],
    cleanupPending: false,
    activeTask: null,
    projections: [{ status: "missing" }],
  });
  assert.equal(rebuild.category, "pending");
  assert.match(rebuild.nextAction, /resume|state|projection/i);
  const ready = status.computeNextAction({
    blockers: [],
    cleanupPending: false,
    activeTask: null,
    projections: [{ status: "current" }],
  });
  assert.equal(ready.category, "completed");
  assert.ok(ready.nextAction.length > 0);
});

test("status parsing and projection builders reject malformed snapshots and cover optional fields", async () => {
  const { status } = await loadTask006Modules();
  const designPath = ".loom/design/design.md";
  for (const [path, content] of [
    ["/absolute.md", artifactDoc("x", 1)],
    ["..\\escape.md", artifactDoc("x", 1)],
    [designPath, 42],
    [".loom/tasks/task-003/task.md", "# Task\n\n- Task ID: `task-003`\n- Revision: `0`\n"],
  ] as Array<[string, unknown]>) {
    assert.throws(
      () => status.parseArtifactSnapshot(path, content as string),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }
  const minimalDocument = status.parseArtifactSnapshot(
    designPath,
    "# Artifact\n\n- Document ID: `design`\n- Revision: `1`\n",
  );
  assert.equal("targetRelease" in minimalDocument, false);

  const requirementsApprovalPath = ".loom/evidence/approvals/requirements-r5.md";
  const requirementsApproval = await readFile(join(repoRoot, requirementsApprovalPath), "utf8");
  for (const [path, content] of [
    ["", requirementsApproval],
    [requirementsApprovalPath, 42],
    [requirementsApprovalPath, requirementsApproval.replace("- Document ID: `requirements`\n", "")],
    [requirementsApprovalPath, requirementsApproval.replace("- Revision: `5`", "- Revision: `0`")],
    [requirementsApprovalPath, requirementsApproval.replace("- Artifact commit: `9dc9b8c`\n", "")],
    [
      requirementsApprovalPath,
      requirementsApproval.replace("- Approver: `codingpotato`", "- Approver: `two words`"),
    ],
    [
      requirementsApprovalPath,
      requirementsApproval.replace("- Timestamp: `2026-12-19T07:29:45Z`\n", ""),
    ],
  ] as Array<[string, unknown]>) {
    assert.throws(
      () => status.parseBootstrapApprovalRecord(path, content as string),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }
  const malformedPinned = status.evaluatePinnedBootstrapApproval(
    requirementsApprovalPath,
    "# Broken\n",
    null,
  );
  assert.equal(malformedPinned.accepted, false);
  assert.match(malformedPinned.reason ?? "", /malformed/i);
  const wrongArtifact = status.evaluatePinnedBootstrapApproval(
    requirementsApprovalPath,
    requirementsApproval,
    status.parseArtifactSnapshot(designPath, artifactDoc("design", 5)),
  );
  assert.equal(wrongArtifact.accepted, false);

  assert.throws(
    () => status.buildArtifactsStateProjection({ artifacts: [null] }),
    (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
  );
  const taskPath = ".loom/tasks/task-001/task.md";
  const projection = status.buildArtifactsStateProjection({
    artifacts: [
      { path: designPath, content: artifactDoc("design", 10) },
      { path: ".loom/releases/v0.1.0/plan.md", content: artifactDoc("release-plan", 10) },
      { path: taskPath, content: taskArtifact("task-001", "task/task-001-baseline") },
    ],
    bootstrapApprovals: [{ path: ".loom/evidence/approvals/bad.md", content: "# bad" }],
    approvals: [
      {
        path: ".loom/evidence/approvals/design-minimal.json",
        payload: {
          artifact: designPath,
          documentId: "design",
          revision: 10,
          contentSha256: status.parseArtifactSnapshot(designPath, artifactDoc("design", 10))
            .contentSha256,
        },
      },
    ],
    reviews: [
      {
        path: ".loom/evidence/reviews/pr-10-r1.json",
        authoritative: true,
        payload: { verdict: "approved" },
      },
    ],
    acceptances: [
      {
        path: ".loom/evidence/acceptance/v0.1.0.json",
        payload: { version: 42 },
      },
    ],
    verification: [{ path: ".loom/evidence/verification/no-paths.json" }],
    taskBootstrap: [
      { taskId: "task-001" },
      { taskId: "task-009", tddPath: ".loom/evidence/tdd/task-009-bootstrap.md" },
    ],
  });
  assert.equal(
    projection.artifacts.find((entry) => entry.key.path === designPath)?.lifecycle,
    "approved",
  );
  assert.deepEqual(
    projection.artifacts.find((entry) => entry.key.path === designPath)?.provenance.commits,
    [],
  );
  assert.equal(
    projection.artifacts.find((entry) => entry.key.path === taskPath)?.lifecycle,
    "draft",
  );
});

test("status projection validators and task derivation handle malformed shapes and fallbacks", async () => {
  const { status } = await loadTask006Modules();
  const validArtifacts = {
    version: 1,
    artifacts: [
      {
        key: {
          documentId: "design",
          revision: 10,
          path: ".loom/design/design.md",
          contentSha256: "a".repeat(64),
        },
        lifecycle: "approved",
        category: "completed",
        supersededBy: {
          documentId: "design",
          revision: 11,
          path: ".loom/design/design.md",
          contentSha256: "b".repeat(64),
        },
        provenance: {
          approvals: [],
          reviews: [],
          verification: [],
          acceptance: [],
          tdd: [],
          commits: [],
          pullRequests: [],
          tags: [],
        },
      },
    ],
  };
  assert.deepEqual(status.validateArtifactsStateProjection(validArtifacts), validArtifacts);
  const baseEntry = validArtifacts.artifacts[0];
  for (const malformed of [
    { version: 1, artifacts: [{ ...baseEntry, extra: true }] },
    { version: 1, artifacts: [{ ...baseEntry, key: { ...baseEntry.key, revision: 0 } }] },
    { version: 1, artifacts: [{ ...baseEntry, category: "bogus" }] },
    {
      version: 1,
      artifacts: [
        {
          ...baseEntry,
          provenance: { ...baseEntry.provenance, approvals: "nope" },
        },
      ],
    },
    {
      version: 1,
      artifacts: [
        {
          ...baseEntry,
          provenance: { ...baseEntry.provenance, pullRequests: "nope" },
        },
      ],
    },
  ]) {
    assert.throws(
      () => status.validateArtifactsStateProjection(malformed),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }
  const cleanup = {
    version: 1,
    pending: true,
    targets: [
      {
        repository: "silicaloom/loomcode",
        branch: "task/task-001-baseline",
        remote: "origin",
        mergedPrNumber: 4,
        reviewedHeadCommit: "1".repeat(40),
        worktreePaths: [],
        cleanupStatus: "pending",
        blockers: [{ code: "X", message: "x", nextAction: "retry", path: "/tmp/wt" }],
        taskId: "task-001",
        ownerRole: "author",
      },
    ],
  };
  assert.deepEqual(status.validateCleanupStateProjection(cleanup), cleanup);
  for (const malformed of [
    { ...cleanup, version: 2 },
    { ...cleanup, targets: [{ ...cleanup.targets[0], blockers: "nope" }] },
    {
      ...cleanup,
      targets: [
        {
          ...cleanup.targets[0],
          blockers: [{ code: "X", message: "x", nextAction: "y", path: 42 }],
        },
      ],
    },
    { ...cleanup, targets: [{ ...cleanup.targets[0], ownerRole: "" }] },
  ]) {
    assert.throws(
      () => status.validateCleanupStateProjection(malformed),
      (error: unknown) => assertTask006Error(error, "STATE_INVALID"),
    );
  }
  assert.equal(
    status.compareProjection({ a: 1 }, "{bad", () => {
      throw "non-error";
    }).status,
    "tampered",
  );
  assert.equal(status.extractTaskIdFromBranch(42 as unknown as string), null);
  assert.equal(status.extractTaskIdFromPath(42 as unknown as string), null);

  const cleanupFallback = status.deriveDurableActiveTask({
    cleanupPending: true,
    cleanupTargets: [{ cleanupStatus: "blocked" }],
  });
  assert.equal(cleanupFallback?.taskId, "cleanup");
  const malformedInputs = status.deriveDurableActiveTask({
    pullRequests: [
      { state: "open", merged: false },
      { number: 2, state: "open", merged: false },
      { number: 3, state: "open", merged: false, headBranch: "docs/readme" },
      { number: 4, state: "open", merged: false, headBranch: "task/task-004-sandbox" },
      { number: 5, merged: true, headBranch: 42 },
    ],
    taskBranches: [{ branch: 42 }, { branch: "task/task-005-git" }],
    taskEvidencePaths: [42, ".loom/design/design.md"],
    cleanupPending: false,
  });
  assert.equal(malformedInputs?.taskId, "task-004");
  const activeCleanup = status.computeNextAction({
    blockers: [],
    cleanupPending: false,
    activeTask: { taskId: "task-001", state: "cleanup-pending", stale: false },
  });
  assert.equal(activeCleanup.category, "blocked");
});

test("task-006 error classes provide default and custom details", async () => {
  const errors = await loadCoreModule<{
    LockError: new (message: string, options: Record<string, unknown>) => Record<string, unknown>;
    StateError: new (message: string, options: Record<string, unknown>) => Record<string, unknown>;
    VerificationError: new (
      message: string,
      options: Record<string, unknown>,
    ) => Record<string, unknown>;
    ReconcileError: new (
      message: string,
      options: Record<string, unknown>,
    ) => Record<string, unknown>;
  }>("src/core/errors.ts");
  for (const [ErrorClass, code] of [
    [errors.LockError, "LOCK_INVALID"],
    [errors.StateError, "STATE_INVALID"],
    [errors.VerificationError, "VERIFICATION_INVALID"],
    [errors.ReconcileError, "RECONCILE_INVALID"],
  ] as const) {
    const failure = new ErrorClass("failed", { path: "test.path" });
    assert.equal(failure.code, code);
    assert.equal(failure.path, "test.path");
    assert.ok(String(failure.nextAction).length > 0);
  }
  const custom = new errors.ReconcileError("custom", {
    code: "CUSTOM",
    path: "custom.path",
    nextAction: "fix it",
    context: { detail: 1 },
  });
  assert.equal(custom.code, "CUSTOM");
  assert.equal(custom.nextAction, "fix it");
  assert.deepEqual(custom.context, { detail: 1 });
});
