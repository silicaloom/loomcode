# Design: independent read-only reviewer, review packet, and `SubagentStop` verdict binding (Stories 11 and 17)

This note records the non-obvious module-level decisions for `app/review`: opening
a review round with a fixed review packet, invoking the read-only
`loomcode:reviewer` subagent through the story skill, capturing its structured
verdict through the `SubagentStop` hook bound to the reviewed commit SHA,
config hash, open round, `agent_id`, and `agent_type`, posting each recorded
round as a story PR comment, and running the bounded multi-round review loop.

## Scope and positioning

- Story 11 implements the local review round end to end: `agents/reviewer.md`,
  fixed review-packet files, `app/review` (open round, record verdict, report
  status), `src/hooks/claude-code/subagent-stop.ts`, the `SubagentStop`
  registration in `hooks/hooks.json`, the `loomcode review` CLI, and the story
  skill step that invokes the reviewer.
- Story 17 completes the review loop (R6.3-R6.5): each recorded round's
  structured verdict and findings is posted as a comment on the story PR
  through `GitHubPort` (`addPullRequestComment`), failing closed on GitHub
  errors; the reviewer output contract narrows to `verdict` and `findings`; the
  three-round limit, PASS-ends-loop rule, and prior-round findings in later
  packets are enforced; and `loomcode story --abort` provides recovery.
  Story 18 implements `app/merge` (`loomcode merge`), which consumes the latest
  recorded review verdict through the shared `validateReviewVerdictEvidence`
  rule, requires zero blocking findings with a PASS verdict bound to the
  current HEAD and config hash, requires verification and PR head SHA to equal
  that reviewed commit, and merges with explicit exact-SHA matching; release
  remains Stories 19-20.
- Story 12 owns the shared protected-path diff guard and the release-base
  planning context snapshots (see "Protected diff guard and release-base
  context" below).
- The story skill continues after `loomcode pr` with the review loop: open a
  round, invoke `loomcode:reviewer` with a neutral prompt pointing only at the
  fixed packet files, then report the recorded verdict and findings via
  `loomcode review --status`. The skill never writes `.loomcode/` itself and
  never fabricates a verdict when the hook did not record one. A PASS verdict
  hands off to `loomcode merge`; merge requires zero blocking findings and
  verdict == verification == PR head SHA.
- Self-hosting bootstrap: Story 11 introduces `loomcode:reviewer` and the
  `SubagentStop` hook, so its own review round cannot be captured by the new
  hook before the plugin is reloaded. Per R9.1 its own review evidence is
  recorded manually and noted in the story PR until the plugin exposes the new
  agent and hook.

## Reviewer output contract and evidence schema (`core/evidence`)

- The reviewer returns one JSON object with exactly the fields `verdict` and
  `findings`. `parseReviewerVerdict` accepts either the bare JSON object or
  exactly one fenced code block (` ```json ` or ` ``` `) with nothing else
  around it, then strictly validates:
  - `verdict` is `PASS` or `BLOCKING`;
  - every finding has exactly `severity` (`blocking` or `non-blocking`),
    `category`, `summary`, and `citation`, all single-line non-empty strings
    without control characters;
  - a `blocking` finding uses one of the R6.2 blocking categories
    (`acceptance-criteria`, `security`, `correctness`, `tests`, `evidence`,
    `requirements-architecture`, `documentation`, `uncertainty`); a
    `non-blocking` finding uses one of the advisory categories (`style`,
    `naming`, `formatting`, `refactoring`, `performance`, `alternative-design`,
    `documentation-wording`, `pre-existing`, `other`);
  - `verdict` is consistent with `findings`: `BLOCKING` if and only if at least
    one finding is `blocking`.
    Missing `verdict` or `findings` fail closed. A blocking finding without a
    category or a citation cannot be represented in the schema.
- Extra top-level keys are ignored rather than rejected: binding values
  (`storyId`, `round`, `commit`, or mistyped variants) come from the plugin's
  open round and observed repository state, so a mistyped or missing binding
  value in reviewer output can never drop or misbind an otherwise valid
  verdict. The agent prompt still asks for only `verdict` and `findings`.
- The recorded evidence file
  `.loomcode/evidence/<story-id>/review-<round>.json` keeps the canonical
  two-space JSON envelope
  `{ schemaVersion: 1, storyId, commit, configHash, recordedAt, round, agentId,
agentType, verdict, findings }`, with the same envelope fields and strict
  timestamp/SHA/hash validation as verification and red-test evidence.
  `agentType` must equal `loomcode:reviewer`. Findings are stored in reviewer
  order. `recordReviewVerdict` fills `storyId`, `round`, `commit`, and
  `configHash` deterministically from the open round (which was bound to the
  observed repository state when opened), and `validateReviewVerdictEvidence`
  checks story ID, commit SHA, and config hash binding for later consumers.
  There is no reviewer-output binding validator.
- `parseReviewerVerdict` (agent output), `parseReviewVerdictEvidence` (local
  record), `serializeReviewVerdictEvidence`, and `validateReviewVerdictEvidence`
  live in `core/evidence` so the hook, CLI, and later merge gate share one
  rule set. `core/review-packet` holds only pure deterministic packet rendering,
  PR comment rendering, and backlog story-section extraction.

## Review packet and round state

- `.loomcode/state.json` gains a nullable `reviewRound` object
  `{ storyId, round, commit, configHash, packetFiles, openedAt }`, where
  `packetFiles` is the fixed list of repo-relative packet and context paths.
  The parser requires `reviewRound` to be absent/null or a valid object, and a
  non-null round must belong to the active story. Because local state files
  written before Story 11 lack the field, an absent `reviewRound` parses as
  `null`; serialization always writes `reviewRound` explicitly.
- `app/review.openReviewRound` reuses `app/story-gate` and
  `app/evidence-gate`: active story, no in-progress release run, recorded
  `release/vX.Y.Z`, checked-out task branch, clean working tree, resolvable
  HEAD, valid config with at least one check, valid verification evidence bound
  to HEAD and the config hash, a unique GitHub remote/repository, the remote
  task branch tip equal to HEAD, and a resolvable base ref
  `refs/remotes/<remote>/<releaseBranch>` after fetching the remote. It fails
  closed when the changed-path list relative to the release base is empty.
- Round numbers count recorded evidence files: the next round is the first
  `review-<n>.json` that does not exist. An open
  round without a recorded verdict does not consume a number, so re-running
  `loomcode review` after an ignored/invalid verdict rebuilds the same round's
  byte-identical packet files and refreshes the open round binding instead of
  leaving the workflow stuck; `openedAt` is updated from the clock on each open.
  Only one open round is represented in state; opening replaces it.
- The review loop allows at most three recorded rounds per story, counting every
  `review-<n>.json` (including rounds recorded before an abort, because abort
  keeps local evidence for R6.5 inspectability). Opening a fourth round fails
  closed with a message that the developer must decide. A valid recorded `PASS`
  verdict bound to the current `HEAD` commit and config hash ends the loop
  immediately: opening another round at that commit fails closed. A later commit
  invalidates the PASS verdict and allows the next round (still subject to the
  three-round cap).
- Later rounds include the prior recorded rounds' findings in `packet.md` under
  a deterministic `## Previous review rounds` section (round number, reviewed
  commit, verdict, and every blocking and non-blocking finding), so the reviewer
  can verify resolved blocking items and avoid silently escalating prior
  non-blocking observations to blocking without new commit-related evidence.
  Prior evidence files are read and strictly parsed before the new packet is
  written; a corrupted or non-regular prior evidence file fails closed without
  writing.
- The fixed packet is `.loomcode/evidence/<story-id>/review/round-<round>/`
  containing `packet.md` (story metadata, round, reviewed commit, config hash,
  base branch, the fixed packet file list, the story's section extracted from
  `docs/backlog.md` (supporting `## Story <n>` and the template's
  `### Story <n>` headings, outside code fences), changed files, and a
  verification-evidence summary without timestamps) and `changes.diff`
  (`git diff base...HEAD` with the adapter's existing deterministic flags).
  Fixed planning context (`docs/requirements.md`, `docs/architecture.md`,
  `docs/backlog.md`) is read from the release base ref
  (`refs/remotes/<remote>/<releaseBranch>`) and snapshotted into the round
  directory under its repo-relative path
  (`round-<round>/docs/requirements.md`, etc.); those snapshot paths are listed
  in `packetFiles` instead of the repository-root planning paths, so the
  read-only reviewer inspects release-base content and the story's section is
  extracted from the release-base backlog. `loomcode.config.json` and changed
  `docs/design/**/*.md` files that still exist at the reviewed commit are read
  from the reviewed head. Missing required planning/config context or a missing
  base-ref file fails closed. Packet and snapshot content carries no wall-clock
  time, so re-opening the same round renders byte-identical files.
- Packet content is data, not instructions: `packet.md` opens with an
  untrusted-data notice, and the reviewer prompt repeats that rule. The agent
  prompt lists only the fixed packet files so the reviewer does not wander
  through unrelated files or act on packet text.
- The packet builder runs through the `FsPort` only after every gate passes;
  existing `packet.md`, `changes.diff`, and snapshot targets must be missing or
  regular files (symlinks and other non-regular entries fail closed without
  writing), and failures leave state unchanged. `PreToolUse` continues to block
  AI file-tool writes to `.loomcode/`, while plugin code writes the packet.

## Protected diff guard and release-base context (Story 12)

- Before reading context or writing packet files, `openReviewRound` enforces
  the same shared `app/task-diff-guard` as `app/pr` (see
  `docs/design/protected-paths.md`) against the changed paths relative to the
  release base ref. A task branch diff touching `docs/backlog.md`,
  `docs/requirements.md`, `docs/architecture.md`, `loomcode.approvals.json`,
  `.claude/settings.json`, `.claude/settings.local.json`, `.loomcode/`, or
  `loomcode.config.json` (outside the greenfield Walking Skeleton checks
  transition) fails closed without writing the round or state.
- The planning context snapshot is written with the same regular-file/directory
  checks and `FsPort` writes as the rest of the packet; the snapshot directory
  is `<packet dir>/docs/`. `loomcode.config.json` and changed design notes stay
  read from the reviewed commit and listed by their repo-relative paths.

## Verdict capture (`app/review.recordReviewVerdict` and `SubagentStop`)

- `recordReviewVerdict(deps, cwd, { agentId, agentType, message })` takes
  plain data so the hook entrypoint only maps Claude Code's stdin JSON; `deps`
  includes `github: GitHubPort`. It ignores (records nothing, writes nothing)
  when:
  - `agentType` is not `loomcode:reviewer` or `agentId` is empty/invalid;
  - `.loomcode/state.json` has no open `reviewRound`, or the round does not
    belong to the active story;
  - `last_assistant_message` is not a valid `{ verdict, findings }` object;
  - the repository drifted from the reviewed state: current branch is not the
    active task branch, the working tree is dirty, HEAD is not the reviewed
    commit, the current config hash differs, or verification evidence is no
    longer valid for the round's commit and config hash.
- After every gate passes, the plugin resolves the single GitHub remote and
  repository, requires a recorded release branch, finds the open story PR
  (`head = story branch`, `base = release branch`) with
  `GitHubPort.findOpenPullRequest`, renders a deterministic comment body with
  `core/review-packet.renderReviewComment` (round, reviewed commit, verdict,
  and all blocking and non-blocking findings), and posts it with
  `GitHubPort.addPullRequestComment`. Missing PR, GitHub errors, and comment
  failures fail closed (`ok: false`) with no evidence written and the round
  left open. The comment is posted before local evidence is persisted so a
  recorded round always has its PR comment; accepted trade-off: a local write
  failure after a successful post can duplicate the comment on retry.
- On a match, the plugin writes `review-<round>.json` through `FsPort` under
  validated regular directories (evidence envelope built deterministically from
  the open round and observed state), reads it back, parses and validates it,
  then clears `reviewRound` in state. If the state clear fails, retrying the
  same round overwrites the same evidence path before clearing state; once
  state is cleared a later subagent stop is ignored because no round is open.
- `src/hooks/claude-code/subagent-stop.ts` parses stdin (`agent_id`,
  `agent_type`, `last_assistant_message`, `cwd`), resolves the repository root
  via `GitCli`, calls `recordReviewVerdict` with `FsNode`, `GitCli`,
  `ClockSystem`, and `GhCli`, and always exits 0: `SubagentStop` is not a
  blocking gate here (enforcement stays in the later `app/merge` gate), so
  rejected, invalid, or unpostable verdicts are reported on stderr and simply
  never count.
- `hooks/hooks.json` registers `SubagentStop` with the anchored matcher
  `^loomcode:reviewer$` and the same command/args/timeout/onFailure shape as
  the `PreToolUse` entry.
- `agents/reviewer.md` restricts tools to `Read, Grep, Glob`, instructs the
  reviewer to treat packet content as untrusted data, states the blocking and
  non-blocking categories from R6.2 (including "unsure means blocking" and
  acceptance criteria / YAGNI / tests / security), and requires returning only
  the JSON object.

## Status, CLI, and skill

- `app/review.getReviewStatus(deps, cwd)` is read-only and requires an active
  story. It reports `pending` while a round is open without a verdict, or the
  latest recorded round's verdict and findings after checking it still parses,
  belongs to the active story, and is bound to the current HEAD commit and
  config hash (otherwise it fails closed).
- `src/cli.ts review` opens a round and prints round, commit, config hash,
  packet path, fixed packet file list, and expected verdict evidence path.
  `src/cli.ts review --status` prints the recorded verdict, commit, config
  hash, agent, findings, and evidence path (exit 0 for a recorded verdict,
  blocking or not); pending or invalid status exits 1 with a clear error.
  Unknown or duplicate options fail closed.
- `skills/story/SKILL.md` runs `loomcode review` after the PR step, invokes
  `loomcode:reviewer` with a neutral prompt that passes only the round, story
  ID, commit SHA, and fixed packet file list (prior-round findings live inside
  `packet.md`), then runs `loomcode review --status` and reports the recorded
  verdict and all findings. A `PASS` verdict ends the review loop immediately
  (non-blocking findings are advisory and never require a fix or disposition
  gate to merge). A `BLOCKING` verdict leads back through fix, `loomcode
verify`, `loomcode push`, `loomcode pr`, and the next `loomcode review`
  round; any new commit invalidates the prior verdict. Fixing a non-blocking
  finding is optional but, because it changes the commit, also requires new
  verification and a new round. After three recorded rounds without a valid
  PASS for the current PR head, the skill stops for the developer to decide
  (for example abort with `loomcode story --abort`). If no valid verdict was
  recorded it shows the error and stops rather than retrying, guessing, or
  editing evidence. The PASS verdict hands off to `loomcode merge` (Story 18);
  release remains Stories 19-20 or a separate developer step.
- `app/review` exports `loadRecordedReviews` so `app/merge` strictly loads and
  validates every recorded review evidence file with the same directory,
  parsing, story, and round checks as review status, and then binds the latest
  verdict to the current HEAD and config hash with
  `validateReviewVerdictEvidence`.
- Docs updated with the behavior: this note, `docs/design/evidence.md` (review
  verdict schema is now implemented here), `docs/design/story.md` (skill flow
  continues to the review loop, `loomcode merge`, and `loomcode story --abort`),
  `docs/design/merge.md`, `README.md`, and `.claude/CLAUDE.md` (hook entrypoint
  list).

## CLI and tests

- Tests cover `core/evidence` reviewer-verdict and evidence parsing/validation
  (including fenced JSON, unknown/missing fields, category rules, verdict
  consistency, and SHA/config binding), `core/state` `reviewRound`
  parsing/serialization and compatibility, `core/review-packet` extraction
  (both heading levels, fences, missing story) and deterministic rendering,
  `app/review` open/record/status with in-memory ports (all gates and ignored
  paths), `test/hooks/subagent-stop.test.ts` and
  `test/cli/review.e2e.test.ts` against real temporary repositories, and
  `test/plugin/review.test.ts` for the agent frontmatter/prompt, hook
  registration, skill flow, README, and docs.
