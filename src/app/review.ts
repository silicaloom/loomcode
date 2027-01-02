import type { ClockPort } from "../ports/clock.ts";
import type { FsPort } from "../ports/fs.ts";
import type { GitPort } from "../ports/git.ts";
import type { GitHubPort } from "../ports/github.ts";
import {
  REVIEWER_AGENT_TYPE,
  parseReviewVerdictEvidence,
  parseReviewerVerdict,
  serializeReviewVerdictEvidence,
  validateReviewVerdictEvidence,
  type ReviewFinding,
  type ReviewVerdict,
  type ReviewVerdictEvidence,
  type VerificationEvidence,
} from "../core/evidence.ts";
import {
  extractStorySection,
  renderReviewComment,
  renderReviewPacket,
} from "../core/review-packet.ts";
import type { LoomCodeState } from "../core/state.ts";
import { errorDetail } from "./errors.ts";
import {
  CONFIG_FILE,
  EVIDENCE_DIR,
  STATE_DIR,
  evidenceDirs,
  loadVerificationEvidence,
  type EvidenceGate,
} from "./evidence-gate.ts";
import { resolveGitHubRepository, type ResolveGitHubRepositoryResult } from "./github-remote.ts";
import { readState, writeState } from "./state-file.ts";
import { loadActiveStoryGate, loadProjectConfig } from "./story-gate.ts";
import { enforceTaskProtectedDiff } from "./task-diff-guard.ts";

export interface ReviewDeps {
  fs: FsPort;
  git: GitPort;
  clock: ClockPort;
}

export interface RecordReviewVerdictDeps extends ReviewDeps {
  github: GitHubPort;
}

export interface RecordReviewVerdictInput {
  agentId: string;
  agentType: string;
  message: string;
}

export interface OpenReviewRoundSuccess {
  ok: true;
  root: string;
  storyId: number;
  storyTitle: string;
  storyType: string;
  round: number;
  commit: string;
  configHash: string;
  packetPath: string;
  diffPath: string;
  packetFiles: string[];
  evidencePath: string;
}

export type OpenReviewRoundResult = OpenReviewRoundSuccess | { ok: false; message: string };

export type RecordReviewVerdictResult =
  | {
      ok: true;
      recorded: true;
      root: string;
      storyId: number;
      round: number;
      commit: string;
      configHash: string;
      evidencePath: string;
      verdict: ReviewVerdict;
      findings: ReviewFinding[];
    }
  | { ok: true; recorded: false; reason: string }
  | { ok: false; message: string };

export type ReviewStatusResult =
  | {
      ok: true;
      status: "pending";
      root: string;
      storyId: number;
      round: number;
      commit: string;
      configHash: string;
      packetFiles: string[];
      evidencePath: string;
    }
  | {
      ok: true;
      status: "recorded";
      root: string;
      storyId: number;
      round: number;
      commit: string;
      configHash: string;
      agentId: string;
      agentType: string;
      verdict: ReviewVerdict;
      findings: ReviewFinding[];
      evidencePath: string;
      recordedAt: string;
    }
  | { ok: false; message: string };

const MAX_REVIEW_ROUND = 3;
const PLANNING_CONTEXT_FILES = [
  "docs/requirements.md",
  "docs/architecture.md",
  "docs/backlog.md",
] as const;
const REQUIRED_CONTEXT_FILES = [...PLANNING_CONTEXT_FILES, CONFIG_FILE] as const;
const PLANNING_CONTEXT_SET = new Set<string>(PLANNING_CONTEXT_FILES);
const DESIGN_DOCUMENT = /^docs\/design\/.+\.md$/;
const CONTROL_CHARACTER = /[\p{Cc}\u2028\u2029]/u;

export function reviewEvidenceRelativePath(storyId: number, round: number): string {
  return `${EVIDENCE_DIR}/${storyId}/review-${round}.json`;
}

export function reviewPacketDirRelative(storyId: number, round: number): string {
  return `${EVIDENCE_DIR}/${storyId}/review/round-${round}`;
}

function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

function ignore(reason: string): {
  ok: true;
  recorded: false;
  reason: string;
} {
  return { ok: true, recorded: false, reason };
}

type DirectoryInspection = { ok: true; missing: string[] } | { ok: false; message: string };

type RepositoryState =
  { ok: true; root: string; state: LoomCodeState } | { ok: false; message: string };

async function loadRepositoryState(deps: ReviewDeps, cwd: string): Promise<RepositoryState> {
  const { fs, git } = deps;
  let root: string | null;
  try {
    root = await git.getRepositoryRoot(cwd);
  } catch (error) {
    return fail(`Cannot resolve repository root: ${errorDetail(error)}`);
  }
  if (root === null) {
    return fail(
      "Not a Git repository (or any parent directory). Run LoomCode inside the target repository.",
    );
  }
  let stateResult;
  try {
    stateResult = await readState(fs, root);
  } catch (error) {
    return fail(`Cannot read .loomcode/state.json: ${errorDetail(error)}`);
  }
  if (!stateResult.ok) {
    return fail(stateResult.message);
  }
  return { ok: true, root, state: stateResult.state };
}

async function resolveRepositoryRemote(
  git: GitPort,
  root: string,
): Promise<ResolveGitHubRepositoryResult> {
  let remotes;
  try {
    remotes = await git.getRemotes(root);
  } catch (error) {
    return fail(`Cannot read Git remotes: ${errorDetail(error)}`);
  }
  return resolveGitHubRepository(remotes);
}

async function inspectDirectories(
  fs: FsPort,
  root: string,
  relativeDirs: readonly string[],
  label: string,
): Promise<DirectoryInspection> {
  const missing: string[] = [];
  for (const relative of relativeDirs) {
    let kind;
    try {
      kind = await fs.entryKind(`${root}/${relative}`);
    } catch (error) {
      return fail(`Cannot inspect ${label} directory ${relative}: ${errorDetail(error)}`);
    }
    if (kind === "directory") {
      continue;
    }
    if (kind === "missing") {
      missing.push(relative);
      continue;
    }
    return fail(`Invalid ${label} directory ${relative}: expected a directory but found ${kind}.`);
  }
  return { ok: true, missing };
}

async function ensureRegularOrMissingFile(
  fs: FsPort,
  root: string,
  relativePath: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  let kind;
  try {
    kind = await fs.entryKind(`${root}/${relativePath}`);
  } catch (error) {
    return fail(`Cannot inspect review packet file ${relativePath}: ${errorDetail(error)}`);
  }
  if (kind !== "missing" && kind !== "file") {
    return fail(
      `Invalid review packet file ${relativePath}: expected a regular file but found ${kind}.`,
    );
  }
  return { ok: true };
}

async function createDirectories(
  fs: FsPort,
  root: string,
  relativeDirs: readonly string[],
): Promise<{ ok: true } | { ok: false; message: string }> {
  for (const relative of relativeDirs) {
    try {
      await fs.mkdir(`${root}/${relative}`);
    } catch (error) {
      return fail(`Cannot create directory ${relative}: ${errorDetail(error)}`);
    }
  }
  return { ok: true };
}

export interface RecordedReview {
  relativePath: string;
  evidence: ReviewVerdictEvidence;
}

type ReadRecordedReviewsResult =
  { ok: true; reviews: RecordedReview[] } | { ok: false; message: string };

async function readRecordedReviews(
  fs: FsPort,
  root: string,
  storyId: number,
): Promise<ReadRecordedReviewsResult> {
  const reviews: RecordedReview[] = [];
  for (let round = 1; round <= MAX_REVIEW_ROUND + 1; round += 1) {
    const relativePath = reviewEvidenceRelativePath(storyId, round);
    let kind;
    try {
      kind = await fs.entryKind(`${root}/${relativePath}`);
    } catch (error) {
      return fail(`Cannot inspect review verdict evidence ${relativePath}: ${errorDetail(error)}`);
    }
    if (kind === "missing") {
      break;
    }
    if (kind !== "file") {
      return fail(
        `Invalid review verdict evidence ${relativePath}: expected a regular file but found ${kind}.`,
      );
    }
    let raw: string;
    try {
      raw = await fs.readFile(`${root}/${relativePath}`);
    } catch (error) {
      return fail(`Cannot read review verdict evidence ${relativePath}: ${errorDetail(error)}`);
    }
    const parsed = parseReviewVerdictEvidence(raw);
    if (!parsed.ok) {
      return fail(`Review verdict evidence ${relativePath} is corrupted: ${parsed.error}.`);
    }
    if (parsed.evidence.storyId !== storyId) {
      return fail(
        `Review verdict evidence ${relativePath} is bound to story ${parsed.evidence.storyId}, expected ${storyId}.`,
      );
    }
    if (parsed.evidence.round !== round) {
      return fail(
        `Review verdict evidence ${relativePath} records round ${parsed.evidence.round}, expected ${round}.`,
      );
    }
    reviews.push({ relativePath, evidence: parsed.evidence });
  }
  return { ok: true, reviews };
}

export async function loadRecordedReviews(
  fs: FsPort,
  root: string,
  storyId: number,
): Promise<ReadRecordedReviewsResult> {
  const inspected = await inspectDirectories(
    fs,
    root,
    [STATE_DIR, EVIDENCE_DIR, `${EVIDENCE_DIR}/${storyId}`],
    "evidence",
  );
  if (!inspected.ok) return inspected;
  return readRecordedReviews(fs, root, storyId);
}

export async function openReviewRound(
  deps: ReviewDeps,
  cwd: string,
): Promise<OpenReviewRoundResult> {
  const { fs, git } = deps;
  const loaded = await loadActiveStoryGate(deps, cwd, {
    command: "loomcode review",
    action: "open a review round",
    beforeReleaseRun: "opening a review round",
    beforeCleanTree: "opening a review round",
    requireReleaseBranch: true,
    missingHeadMessage: "Cannot resolve HEAD commit.",
    missingChecksMessage:
      `Cannot open a review round: no checks are configured in ${CONFIG_FILE}. ` +
      "Record confirmed checks before opening a review round.",
  });
  if (!loaded.ok) return loaded;

  const { root, state, story, releaseBranch, headSha, config, configHash } = loaded;
  const gate: EvidenceGate = {
    root,
    storyId: story.id,
    headSha,
    configHash,
    config,
    dirs: evidenceDirs(root, story.id),
  };

  const verification = await loadVerificationEvidence(deps, gate);
  if (!verification.ok) {
    return fail(verification.message);
  }

  const resolved = await resolveRepositoryRemote(git, root);
  if (!resolved.ok) {
    return resolved;
  }
  const remote = resolved.remote;

  try {
    await git.fetchRemote(root, remote.name);
  } catch (error) {
    return fail(`Failed to fetch ${remote.name}: ${errorDetail(error)}`);
  }

  let remoteSha: string | null;
  try {
    remoteSha = await git.getRemoteBranchSha(root, remote.name, story.branch);
  } catch (error) {
    return fail(
      `Cannot check the remote branch tip for ${remote.name}/${story.branch}: ${errorDetail(error)}`,
    );
  }
  if (remoteSha === null) {
    return fail(
      `Remote branch '${remote.name}/${story.branch}' does not exist; push the story branch with loomcode push before opening a review round.`,
    );
  }
  if (remoteSha !== headSha) {
    return fail(
      `Remote branch '${remote.name}/${story.branch}' tip ${remoteSha} is not the verified commit ${headSha}; run loomcode push before opening a review round.`,
    );
  }

  const baseRef = `refs/remotes/${remote.name}/${releaseBranch}`;
  let baseSha: string | null;
  try {
    baseSha = await git.resolveRef(root, baseRef);
  } catch (error) {
    return fail(`Cannot resolve base branch ${releaseBranch}: ${errorDetail(error)}`);
  }
  if (baseSha === null) {
    return fail(
      `Base branch '${releaseBranch}' does not exist on ${remote.name}; fetch the release branch before opening a review round.`,
    );
  }

  let changedPaths: string[];
  try {
    changedPaths = await git.getChangedPaths(root, baseRef, headSha);
  } catch (error) {
    return fail(`Cannot read changed paths for story ${story.id}: ${errorDetail(error)}`);
  }
  if (changedPaths.length === 0) {
    return fail(
      `Story ${story.id} has no changes relative to ${releaseBranch}; nothing to review.`,
    );
  }

  const guarded = await enforceTaskProtectedDiff(git, root, baseRef, headSha, changedPaths);
  if (!guarded.ok) {
    return fail(`Cannot open a review round: ${guarded.message}`);
  }

  let diff: string;
  try {
    diff = await git.getDiff(root, baseRef, headSha);
  } catch (error) {
    return fail(`Cannot read the story diff: ${errorDetail(error)}`);
  }

  const contextFiles: Array<{ path: string; content: string }> = [];
  for (const path of REQUIRED_CONTEXT_FILES) {
    const contextRef = PLANNING_CONTEXT_SET.has(path) ? baseRef : headSha;
    let content: string | null;
    try {
      content = await git.readFileAtRef(root, contextRef, path);
    } catch (error) {
      return fail(`Cannot read ${path} at ${contextRef}: ${errorDetail(error)}`);
    }
    if (content === null) {
      return fail(
        `Cannot open a review round: missing required context file ${path} at ${contextRef}.`,
      );
    }
    contextFiles.push({ path, content });
  }
  const designPaths = changedPaths.filter((path) => DESIGN_DOCUMENT.test(path)).sort();
  for (const path of designPaths) {
    let content: string | null;
    try {
      content = await git.readFileAtRef(root, headSha, path);
    } catch (error) {
      return fail(`Cannot read ${path} at ${headSha}: ${errorDetail(error)}`);
    }
    if (content !== null) {
      contextFiles.push({ path, content });
    }
  }
  const backlog = contextFiles.find((file) => file.path === "docs/backlog.md");
  const storySection = extractStorySection(backlog?.content ?? "", story.id);
  if (storySection === null) {
    return fail(`Story ${story.id} section was not found in docs/backlog.md.`);
  }

  const storyEvidenceDir = `${EVIDENCE_DIR}/${story.id}`;
  const reviewDir = `${storyEvidenceDir}/review`;
  const baseDirs = [STATE_DIR, EVIDENCE_DIR, storyEvidenceDir, reviewDir];
  const baseInspection = await inspectDirectories(fs, root, baseDirs, "review");
  if (!baseInspection.ok) return baseInspection;

  const recorded = await readRecordedReviews(fs, root, story.id);
  if (!recorded.ok) return recorded;
  const reviews = recorded.reviews;
  if (
    reviews.some(
      (review) =>
        review.evidence.verdict === "PASS" &&
        review.evidence.commit === headSha &&
        review.evidence.configHash === configHash,
    )
  ) {
    return fail(
      `The review loop already ended with a valid PASS verdict bound to the current commit ${headSha} and config hash; a new commit is required to open another review round.`,
    );
  }
  if (reviews.length >= MAX_REVIEW_ROUND) {
    return fail(
      `Review loop stopped: three review rounds have already been recorded for story ${story.id}; the developer must decide how to proceed (for example split the story or run loomcode story --abort).`,
    );
  }
  const round = reviews.length + 1;
  const priorRounds = reviews.map((review) => ({
    round: review.evidence.round,
    commit: review.evidence.commit,
    verdict: review.evidence.verdict,
    findings: review.evidence.findings,
  }));

  const packetDir = reviewPacketDirRelative(story.id, round);
  const snapshotDir = `${packetDir}/docs`;
  const roundInspection = await inspectDirectories(fs, root, [packetDir, snapshotDir], "review");
  if (!roundInspection.ok) return roundInspection;

  const packetPath = `${packetDir}/packet.md`;
  const diffPath = `${packetDir}/changes.diff`;
  const packetPathFor = (path: string): string =>
    PLANNING_CONTEXT_SET.has(path) ? `${packetDir}/${path}` : path;
  const snapshots = contextFiles
    .filter((file) => PLANNING_CONTEXT_SET.has(file.path))
    .map((file) => ({ path: packetPathFor(file.path), content: file.content }));
  for (const relativePath of [
    packetPath,
    diffPath,
    ...snapshots.map((snapshot) => snapshot.path),
  ]) {
    const target = await ensureRegularOrMissingFile(fs, root, relativePath);
    if (!target.ok) return target;
  }
  const packetFiles = [
    packetPath,
    diffPath,
    ...contextFiles.map((file) => packetPathFor(file.path)),
  ];
  let packet: string;
  try {
    packet = renderReviewPacket({
      story: { id: story.id, title: story.title, type: story.type },
      round,
      commit: headSha,
      configHash,
      baseBranch: releaseBranch,
      changedPaths,
      storySection,
      verification: verification.evidence as VerificationEvidence,
      packetFiles,
      priorRounds,
    });
  } catch (error) {
    return fail(`Cannot render review packet: ${errorDetail(error)}`);
  }

  const missingDirs = [...baseInspection.missing, ...roundInspection.missing];
  const created = await createDirectories(fs, root, missingDirs);
  if (!created.ok) return created;

  try {
    await fs.writeFile(`${root}/${packetPath}`, packet);
    await fs.writeFile(`${root}/${diffPath}`, diff);
    for (const snapshot of snapshots) {
      await fs.writeFile(`${root}/${snapshot.path}`, snapshot.content);
    }
  } catch (error) {
    return fail(`Cannot write review packet ${packetPath}: ${errorDetail(error)}`);
  }

  const nextState: LoomCodeState = {
    ...state,
    activeStory: story,
    reviewRound: {
      storyId: story.id,
      round,
      commit: headSha,
      configHash,
      packetFiles: [...packetFiles],
      openedAt: deps.clock.now(),
    },
  };
  const written = await writeState(fs, root, nextState);
  if (!written.ok) {
    return fail(written.message);
  }

  return {
    ok: true,
    root,
    storyId: story.id,
    storyTitle: story.title,
    storyType: story.type,
    round,
    commit: headSha,
    configHash,
    packetPath,
    diffPath,
    packetFiles,
    evidencePath: reviewEvidenceRelativePath(story.id, round),
  };
}

export async function recordReviewVerdict(
  deps: RecordReviewVerdictDeps,
  cwd: string,
  input: RecordReviewVerdictInput,
): Promise<RecordReviewVerdictResult> {
  const { fs, git } = deps;

  if (input.agentType !== REVIEWER_AGENT_TYPE) {
    return ignore(
      `SubagentStop agent_type '${input.agentType}' is not '${REVIEWER_AGENT_TYPE}'; ignoring verdict.`,
    );
  }
  if (
    typeof input.agentId !== "string" ||
    input.agentId.trim().length === 0 ||
    CONTROL_CHARACTER.test(input.agentId)
  ) {
    return ignore("SubagentStop agent_id is missing or invalid; ignoring verdict.");
  }
  const agentId = input.agentId.trim();

  const loaded = await loadRepositoryState(deps, cwd);
  if (!loaded.ok) return loaded;
  const { root, state } = loaded;
  const story = state.activeStory;
  const round = state.reviewRound;
  if (story === null || round === null || round.storyId !== story.id) {
    return ignore("No review round is open; ignoring verdict.");
  }

  const parsed = parseReviewerVerdict(input.message);
  if (!parsed.ok) {
    return ignore(`Invalid reviewer verdict: ${parsed.error}`);
  }

  let branch: string | null;
  try {
    branch = await git.getCurrentBranch(root);
  } catch (error) {
    return fail(`Cannot read current branch: ${errorDetail(error)}`);
  }
  if (branch === null) {
    return ignore("Repository is on a detached HEAD; ignoring verdict.");
  }
  if (branch !== story.branch) {
    return ignore(
      `Current branch '${branch}' is not the active story branch '${story.branch}'; ignoring verdict.`,
    );
  }

  let clean: boolean;
  try {
    clean = await git.isWorkingTreeClean(root);
  } catch (error) {
    return fail(`Cannot check working tree status: ${errorDetail(error)}`);
  }
  if (!clean) {
    return ignore("Working tree has uncommitted changes; ignoring verdict.");
  }

  let headSha: string | null;
  try {
    headSha = await git.resolveRef(root, "HEAD");
  } catch (error) {
    return fail(`Cannot resolve HEAD: ${errorDetail(error)}`);
  }
  if (headSha === null) {
    return ignore("Cannot resolve HEAD; ignoring verdict.");
  }
  if (headSha !== round.commit) {
    return ignore(
      `HEAD ${headSha} is no longer the reviewed commit ${round.commit}; ignoring verdict.`,
    );
  }

  const loadedConfig = await loadProjectConfig(fs, root, "Cannot record a review verdict");
  if (!loadedConfig.ok) {
    return fail(loadedConfig.message);
  }
  if (loadedConfig.hash !== round.configHash) {
    return ignore("Config hash changed since the review round was opened; ignoring verdict.");
  }

  const gate: EvidenceGate = {
    root,
    storyId: story.id,
    headSha: round.commit,
    configHash: round.configHash,
    config: loadedConfig.config,
    dirs: evidenceDirs(root, story.id),
  };
  const verification = await loadVerificationEvidence(deps, gate);
  if (!verification.ok) {
    return ignore(verification.message);
  }

  const relativePath = reviewEvidenceRelativePath(story.id, round.round);
  const storyEvidenceDir = `${EVIDENCE_DIR}/${story.id}`;
  const directories = await inspectDirectories(
    fs,
    root,
    [STATE_DIR, EVIDENCE_DIR, storyEvidenceDir],
    "evidence",
  );
  if (!directories.ok) return directories;
  let fileKind;
  try {
    fileKind = await fs.entryKind(`${root}/${relativePath}`);
  } catch (error) {
    return fail(`Cannot inspect review verdict evidence ${relativePath}: ${errorDetail(error)}`);
  }
  if (fileKind !== "missing" && fileKind !== "file") {
    return fail(
      `Invalid review verdict evidence ${relativePath}: expected a regular file but found ${fileKind}.`,
    );
  }

  if (state.releaseBranch === null) {
    return fail(
      "Cannot record a review verdict: no release branch is recorded in .loomcode/state.json.",
    );
  }
  const resolved = await resolveRepositoryRemote(git, root);
  if (!resolved.ok) {
    return resolved;
  }
  let pullRequest;
  try {
    pullRequest = await deps.github.findOpenPullRequest(root, {
      repository: resolved.repository,
      head: story.branch,
      base: state.releaseBranch,
    });
  } catch (error) {
    return fail(`Cannot find the story pull request: ${errorDetail(error)}`);
  }
  if (pullRequest === null) {
    return fail(
      `Cannot post the review comment: no open pull request found for ${story.branch} -> ${state.releaseBranch}.`,
    );
  }

  const recordedAt = deps.clock.now();
  const evidence: ReviewVerdictEvidence = {
    schemaVersion: 1,
    storyId: story.id,
    commit: round.commit,
    configHash: round.configHash,
    recordedAt,
    round: round.round,
    agentId,
    agentType: REVIEWER_AGENT_TYPE,
    verdict: parsed.verdict.verdict,
    findings: parsed.verdict.findings,
  };
  try {
    await deps.github.addPullRequestComment(root, {
      repository: resolved.repository,
      number: pullRequest.number,
      body: renderReviewComment(evidence),
    });
  } catch (error) {
    return fail(
      `Cannot post the review comment to pull request #${pullRequest.number}: ${errorDetail(error)}`,
    );
  }
  const created = await createDirectories(fs, root, directories.missing);
  if (!created.ok) return created;
  try {
    await fs.writeFile(`${root}/${relativePath}`, serializeReviewVerdictEvidence(evidence));
  } catch (error) {
    return fail(`Cannot write review verdict evidence ${relativePath}: ${errorDetail(error)}`);
  }

  let writtenRaw: string;
  try {
    writtenRaw = await fs.readFile(`${root}/${relativePath}`);
  } catch (error) {
    return fail(`Cannot read back review verdict evidence ${relativePath}: ${errorDetail(error)}`);
  }
  const writtenParsed = parseReviewVerdictEvidence(writtenRaw);
  const writtenValidated = writtenParsed.ok
    ? validateReviewVerdictEvidence(writtenParsed.evidence, {
        storyId: story.id,
        commit: round.commit,
        configHash: round.configHash,
      })
    : { ok: false as const };
  if (
    !writtenParsed.ok ||
    !writtenValidated.ok ||
    writtenParsed.evidence.round !== round.round ||
    writtenParsed.evidence.agentId !== agentId
  ) {
    return fail(
      `Written review verdict evidence ${relativePath} could not be validated; the review round remains open.`,
    );
  }

  const cleared = await writeState(fs, root, { ...state, reviewRound: null });
  if (!cleared.ok) {
    return fail(
      `Review verdict evidence was written but could not clear the open review round: ${cleared.message}`,
    );
  }

  return {
    ok: true,
    recorded: true,
    root,
    storyId: story.id,
    round: round.round,
    commit: round.commit,
    configHash: round.configHash,
    evidencePath: relativePath,
    verdict: parsed.verdict.verdict,
    findings: parsed.verdict.findings,
  };
}

export async function getReviewStatus(deps: ReviewDeps, cwd: string): Promise<ReviewStatusResult> {
  const { fs, git } = deps;

  const loaded = await loadRepositoryState(deps, cwd);
  if (!loaded.ok) return loaded;
  const { root, state } = loaded;
  if (state.activeStory === null) {
    return fail(
      "No active story is recorded in .loomcode/state.json; start a story with /loomcode:story first.",
    );
  }
  const story = state.activeStory;

  if (state.reviewRound !== null) {
    const round = state.reviewRound;
    return {
      ok: true,
      status: "pending",
      root,
      storyId: story.id,
      round: round.round,
      commit: round.commit,
      configHash: round.configHash,
      packetFiles: [...round.packetFiles],
      evidencePath: reviewEvidenceRelativePath(story.id, round.round),
    };
  }

  const baseDirs = [STATE_DIR, EVIDENCE_DIR, `${EVIDENCE_DIR}/${story.id}`];
  const inspected = await inspectDirectories(fs, root, baseDirs, "evidence");
  if (!inspected.ok) return inspected;

  const recorded = await readRecordedReviews(fs, root, story.id);
  if (!recorded.ok) return recorded;
  const latest = recorded.reviews.at(-1);
  if (latest === undefined) {
    return fail(
      `No review round has been opened for story ${story.id}; open one with loomcode review.`,
    );
  }

  let headSha: string | null;
  try {
    headSha = await git.resolveRef(root, "HEAD");
  } catch (error) {
    return fail(`Cannot resolve HEAD: ${errorDetail(error)}`);
  }
  if (headSha === null) {
    return fail("Cannot resolve HEAD commit.");
  }
  const loadedConfig = await loadProjectConfig(fs, root, "Cannot read review status");
  if (!loadedConfig.ok) {
    return fail(loadedConfig.message);
  }
  const validated = validateReviewVerdictEvidence(latest.evidence, {
    storyId: story.id,
    commit: headSha,
    configHash: loadedConfig.hash,
  });
  if (!validated.ok) {
    return fail(validated.message);
  }

  return {
    ok: true,
    status: "recorded",
    root,
    storyId: story.id,
    round: latest.evidence.round,
    commit: latest.evidence.commit,
    configHash: latest.evidence.configHash,
    agentId: latest.evidence.agentId,
    agentType: latest.evidence.agentType,
    verdict: latest.evidence.verdict,
    findings: latest.evidence.findings,
    evidencePath: latest.relativePath,
    recordedAt: latest.evidence.recordedAt,
  };
}
