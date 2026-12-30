# Design: verification evidence and `loomcode verify` (Story 6)

This note records the non-obvious module-level decisions for running the
configured checks and recording SHA/config-hash-bound verification evidence.

## `core/evidence`

- Evidence lives in `.loomcode/evidence/<story-id>/verification.json` and uses
  the canonical schema `{ schemaVersion: 1, storyId, commit, configHash,
recordedAt, checks: [{ name, kind, command, exitCode, stdoutDigest,
stderrDigest }] }`, serialized with two-space indentation and a trailing
  newline. It is strictly parsed: unknown or missing fields, uppercase or
  non-SHA-256 digests, malformed commit SHAs, non-UTC or impossible timestamps,
  invalid check kinds, exit codes outside `0..255` (or `null` for signal
  termination), duplicate check names, and empty `checks` all fail closed.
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
- Only verification evidence records are implemented here; red-test and review
  verdict schemas belong to Stories 7 and 11.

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
- Existing evidence is inspected before running checks: a non-directory
  `.loomcode/evidence` path, a non-regular evidence file, or a corrupted
  existing evidence file fails closed; a valid prior record (even one bound to
  an older commit) is replaced by the new run. Missing evidence directories are
  created after the checks and the post-run integrity checks, only when a record
  is about to be written.
- Checks run serially in configured order. After they finish, the plugin
  re-checks `HEAD`, working-tree cleanliness, the current branch, the config
  hash, and the active story state; any change fails closed without writing an
  accepted record.
- When checks fail, the failing evidence is still written and the CLI exits 1,
  so an earlier passing record cannot be mistaken for verification of the
  current commit. The response reports each check with its exit code or signal
  termination.
- After writing, the record is read back and validated with
  `validateVerificationEvidence` (a `failed-checks` result is expected for a
  failing run); read-back errors fail closed.
- Shared state/file helpers were extracted from `app/story` into
  `app/state-file.ts` so story start and verification use the same regular-file
  and state-schema rules.

## CLI and verification tests

- `src/cli.ts verify` rejects unknown options, runs verification from the
  repository root, prints per-check `exit N` / `terminated by signal` lines,
  and on success prints the commit SHA, config hash, and evidence path.
- Tests cover `core/evidence` parsing and validation, the process adapter
  (exit codes, output digests, large output, signal termination, missing cwd),
  the clock adapter, `app/verify` gate and failure paths with in-memory ports,
  and CLI e2e runs against real temporary repositories.
