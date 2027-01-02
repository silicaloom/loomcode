# Design: verification evidence and `loomcode verify` (Stories 6–7)

This note records the non-obvious module-level decisions for running the
configured checks and recording SHA/config-hash-bound verification and red-test
evidence.

## `core/evidence`

- Evidence lives in `.loomcode/evidence/<story-id>/verification.json` and uses
  the canonical schema `{ schemaVersion: 1, storyId, commit, configHash,
recordedAt, checks: [{ name, kind, command, exitCode, stdoutDigest,
stderrDigest }] }`, serialized with two-space indentation and a trailing
  newline. It is strictly parsed: unknown or missing fields, uppercase or
  non-SHA-256 digests, malformed commit SHAs, non-UTC or impossible timestamps,
  invalid check kinds, exit codes outside `0..255` (or `null` for signal
  termination), check names containing control characters, duplicate check
  names, and empty `checks` all fail closed.
- `configHash` is `core/config`'s `hashConfig` (SHA-256 with CRLF normalization),
  so it is directly comparable with the config hash recorded in
  `loomcode.approvals.json` without reserialization.
- `isVerificationPassed` treats every check with a non-zero exit code and every
  signal-terminated check (`exitCode: null`) as failed.
- `validateVerificationEvidence` checks, in order: story ID match (`story-mismatch`),
  commit SHA match (`commit-mismatch`), config hash match (`config-mismatch`),
  exact check sequence match against the configured `(name, kind, command)` list
  (`checks-mismatch`), and zero failed checks (`failed-checks`). It returns a
  structured failure reason so later evidence consumers (`app/pr`, `app/merge`)
  can reuse the same rule.
- Red-test evidence lives in `.loomcode/evidence/<story-id>/red.json` and uses
  the canonical schema `{ schemaVersion: 1, storyId, commit, configHash,
recordedAt, failedChecks: [{ name, kind, command, exitCode, stdoutDigest,
stderrDigest }] }`, with the same strict parsing and canonical two-space JSON
  serialization as verification evidence. `failedChecks` must be non-empty, every
  recorded check must have `kind: "test"` and a non-zero exit code (`exitCode: 0`
  is rejected as a passing check), and duplicate check names fail closed.
- `validateRedTestEvidence` checks, in order: story ID match (`story-mismatch`),
  config hash match (`config-mismatch`), red commit ancestry (`red-not-ancestor`),
  and that every recorded failing check is still configured with the same
  `(name, kind, command)` (`checks-mismatch`), then that at least one recorded
  check has a non-zero exit code (`checks-mismatch`). It returns a structured
  failure reason so later evidence consumers (`app/pr`, `app/merge`) can reuse
  the same rule.
- Review verdict schemas are implemented here as of Story 11 and narrowed in
  Story 17. The reviewer output contract (`parseReviewerVerdict`) accepts a
  bare JSON object or one fenced `json` block and strictly validates
  `{ verdict, findings }` against the blocking and non-blocking R6.2 category
  lists and verdict consistency (`BLOCKING` iff at least one blocking finding).
  Extra top-level keys (including binding-like values such as `storyId`,
  `round`, or `commit`) are ignored; there is no reviewer-output binding
  validator because binding comes from the open round and observed repository
  state. Recorded verdict evidence lives in
  `.loomcode/evidence/<story-id>/review-<round>.json` and keeps the full
  envelope with `schemaVersion`, `storyId`, `commit`, `configHash`,
  `recordedAt`, `round`, `agentId`, `agentType`, `verdict`, and `findings`,
  where `agentType` must be
  `loomcode:reviewer`; parsing, canonical serialization, and
  story/commit/config-hash validation follow the same strict rules as
  verification and red-test evidence. See `docs/design/review.md`.

## Ports and adapters

- `ports/process` defines `ProcessPort.run(cwd, command)` returning `exitCode`
  (or `null` when the process did not exit normally) plus SHA-256 digests of the
  raw stdout and stderr bytes. `adapters/process-node` runs the command through
  `spawn` with `shell: true`, hashes output incrementally as chunks arrive, and
  never buffers or returns raw output. Raw check output is not stored in the
  evidence, which avoids leaking secrets and keeps records small.
- `ports/clock` defines `ClockPort.now()`; `adapters/clock-system` returns
  `new Date().toISOString()`.

## `app/verify`

- `verifyStory` requires an active story in `.loomcode/state.json`, the checked
  out branch to equal the active story branch, a clean working tree, a
  resolvable `HEAD` commit, and a valid config with a non-empty `checks` list
  before any check runs.
- For a `behavior` story, `verifyStory` also requires valid red-test evidence in
  `.loomcode/evidence/<story-id>/red.json` before running any check and
  revalidates the same evidence after the checks finish: the file
  must exist as a regular file, parse strictly, match the story ID and current
  config hash, name failing checks that are still configured, and have a red
  commit that is an ancestor of the verified commit (`git.isAncestor`, with
  equality short-circuited). Missing, corrupted, mismatched, or unreachable red
  evidence fails closed without running checks (or without writing verification
  evidence when detected after the checks). `refactor` and `docs` stories are
  exempt.
- `verifyRedStory` (`verify --red`) shares the same state/branch/clean-tree/HEAD/
  config gate as `verifyStory`, filters configured checks to `kind === "test"`
  (config validation already requires at least one `test` check whenever checks
  are configured, so this filter is never empty), runs only those test checks,
  rechecks the post-run integrity invariants, and records the failing checks in
  `red.json` bound to the current commit SHA and config hash. When every test
  check passes, it fails closed and writes no red-test evidence. It never writes
  `verification.json`.
- Existing evidence is inspected before running checks: a non-directory
  `.loomcode/evidence` path, a non-regular evidence file, or a corrupted
  existing evidence file fails closed; a valid prior record (even one bound to
  an older commit) is replaced by the new run. Missing evidence directories are
  created after the checks and the post-run integrity checks, only when a record
  is about to be written.
- Checks run serially in configured order. After they finish, the plugin
  re-checks `HEAD`, working-tree cleanliness, the current branch, the config
  hash, and the active story state including the active story `type`; any change
  fails closed without writing an accepted record.
- When checks fail, the failing evidence is still written and the CLI exits 1,
  so an earlier passing record cannot be mistaken for verification of the
  current commit. The response reports each check with its exit code or signal
  termination.
- After writing, the record is read back and validated with
  `validateVerificationEvidence` (a `failed-checks` result is expected for a
  failing run); read-back errors fail closed.
- Shared state/file helpers were extracted from `app/story` into
  `app/state-file.ts` so story start and verification use the same regular-file
  and state-schema rules. Red-test evidence validation and verification evidence
  loading were extracted into `app/evidence-gate.ts` so `app/pr` enforces the
  same gates as `app/verify` without duplicating them.
- Self-hosting bootstrap: Story 7 is the story that introduces `verify --red`,
  so its own red-test evidence was recorded at the red commit (`617da4b`, the
  commit containing the failing acceptance tests) by checking out that commit in
  a temporary worktree and running `src/cli.ts verify --red` from the task
  branch before the implementation commit. Later stories have `verify --red`
  in their base commit and run it directly on their task branch.

## CLI and verification tests

- `src/cli.ts verify` rejects unknown options (except `--red`) and duplicate
  `--red`, runs verification from the
  repository root, prints per-check `exit N` / `terminated by signal` lines,
  and on success prints the commit SHA, config hash, and evidence path.
  `src/cli.ts verify --red` runs red-test mode (`verifyRedStory`) and prints the
  recorded red-test evidence path, commit SHA, config hash, and failing checks
  with the same `exit N` / `terminated by signal` formatting.
- Tests cover `core/evidence` parsing and validation (including red-test records),
  the process adapter
  (exit codes, output digests, large output, signal termination, missing cwd),
  the clock adapter, `app/verify` gate and failure paths with in-memory ports,
  and CLI e2e runs against real temporary repositories.
