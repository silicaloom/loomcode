# Design: protected `task/*` diff guard (Stories 12 and 18)

This note records the non-obvious module-level decisions for guarding `task/*`
story branch diffs against protected paths and for the shared enforcement used
by `app/pr`, `app/review`, and `app/merge` (R5.8, R6.1, R6.4).

## Module split

- `core/protected-paths` holds pure rule evaluation: path normalization, the
  protected path set, and the narrowly scoped greenfield
  `loomcode.config.json` exception. It has no I/O and only uses the pure config
  parser from `core/config` (and the path rules themselves).
- `app/task-diff-guard` orchestrates Git reads and calls `core/protected-paths`:
  `app/pr`, `app/review`, and `app/merge` call one shared function with the
  already resolved remote release base ref
  (`refs/remotes/<remote>/<releaseBranch>`) and reviewed head SHA. It reads
  `loomcode.config.json` at the base ref and the head only when a changed path
  touches the config path; any Git read error, missing base ref, or unreadable
  config fails closed. `app/merge` runs the guard before any GitHub PR query or
  merge mutation.
- No port or adapter changes are needed: `GitPort.fetchRemote`, `resolveRef`,
  `getChangedPaths`, and `readFileAtRef` already cover the guard.

## Path rules

- Protected paths are `docs/backlog.md`, `docs/requirements.md`,
  `docs/architecture.md`, `loomcode.approvals.json`, `.claude/settings.json`,
  `.claude/settings.local.json`, everything under `.loomcode/` (including the
  `.loomcode` path itself), and `loomcode.config.json` (with the greenfield
  exception below).
- Matching normalizes separators and case: backslashes become `/`, repeated
  slashes collapse, leading `./` and `/` segments are dropped, and the result is
  lowercased. Paths containing `..` segments fail closed. Matching is
  case-insensitive so `Docs/Backlog.md`, `.CLAUDE\Settings.Local.json`, and
  `.LOOMCODE/state.json` are all treated as protected.
- Changed paths come from the merge-base diff
  (`git.getChangedPaths(root, baseRef, headSha)`), with renames disabled by the
  adapter, so a rename into or out of a protected path is visible on both sides.
- Failures name the offending protected paths; all checks run before the caller
  performs any GitHub call, packet write, or state write.

## Greenfield `loomcode.config.json` exception

- The exception applies only to a change that is exactly the R4.2/R5.8
  greenfield Walking Skeleton check provisioning:
  - the base ref's `loomcode.config.json` must exist and parse as valid config
    with `checks: []`;
  - the head's `loomcode.config.json` must exist and parse as valid config
    with a non-empty valid check list (the parser already requires at least one
    `test` check when checks are recorded);
  - `coverageTarget`, `secretScan`, `versionFiles`, and `initialVersion` must be
    unchanged from the base config (semantic comparison after parsing, so
    formatting-only changes do not grant extra flexibility because the head
    checks must still transition from `[]` to non-empty).
- Any other modification of `loomcode.config.json` fails closed: base already
  has checks, missing/invalid config on either ref, empty head checks, changed
  non-check fields, or invalid check entries. Case variants of the path are
  protected matches and cannot use the exception because they do not name the
  exact `loomcode.config.json` file; canonical separator and leading `./` or
  `/` variants still resolve to `loomcode.config.json` and remain eligible when
  the content satisfies the transition.
- If any other protected path is changed alongside the config, the guard fails
  on that protected path before evaluating the exception.
