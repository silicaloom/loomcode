# Bootstrap TDD Evidence: task-001

- Task: `task-001` (US-01 project baseline and verification entrypoint)
- Branch: `task/task-001-project-baseline`
- Release base: `release/v0.1.0` at `174998a586e92cb5d35859126e726a30b7ae23c0` (subject tree `a0ed98ebbe42d2f15f33edd0107ee16accbb47b5`)
- Bootstrap mode: unsigned manual evidence per design revision 9 §14
- Test commit: `58b1e91074ae20f79386d6b4e95fe28f5d73a9eb` (Git tree SHA `f5be9fa777166210ebd7925951789d8334d20b57`; subject tree excluding `.loom/evidence/**` `6f5586b036bb6f3ddfc6b96b4bebe21667f2f527`)
- Implementation commits: `27ca0936253991e7965c64a5e295ee03089a4abf` (full tree `55f411cd6c70ac38c8717863bf56c5e00fbe4439`, subject tree `66b11b725b239368078ff34c4c02db997d3fc47f`), final review fixup `b7683e66df59e666ea5da26c0140895762328679` (full tree `8198d5723f09042940c4e3450a63a375b77bc8a8`, subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`)

## Tests written first

Test-only commit `58b1e91` contains only test files (unit, e2e, shared helper, baseline smoke):

- `test/unit/config.test.ts`: config defaults, schema validation, forbidden fields, branch patterns, coverage floors, test paths, checks matrix, red-failure parsers, actionable ConfigError.
- `test/unit/changelog.test.ts`: semver parsing/ordering/tie-break, release-note inclusion/exclusion, deterministic rendering, drift detection, filesystem errors.
- `test/e2e/docs-discoverability.test.ts`: root files, MIT LICENSE, README, AGENTS.md links/topics, docs links to `.loom/`, topic coverage, no duplicated workflow content, derived CHANGELOG.
- `test/e2e/config-verify.test.ts`: package metadata/scripts, `.loom/config.json` matrix/argv/test paths, trust/sandbox/env/worktree rejection, branch/version naming, changelog check and baseline smoke execution.
- `test/e2e/changelog-cli.test.ts`: `scripts/changelog.mjs --write/--check`, drift detection, invalid argument usage.
- `test/smoke/baseline.test.ts`: baseline config load and changelog sync.
- `test/helpers/fixtures.ts`: shared fixture and core loader helper.

## Red phase

Command: `node --test test/unit test/e2e test/smoke/baseline.test.ts`

- Exit code: `1`
- Result: `tests 39`, `pass 0`, `fail 39`
- Failure nature: genuine assertion failures checking behavioral expectations. Representative failures:
  - `AssertionError [ERR_ASSERTION]: src/core/config.ts must exist`
  - `AssertionError [ERR_ASSERTION]: missing package.json` / missing root and docs files
  - CLI tests failed because `scripts/changelog.mjs` and `CHANGELOG.md` were not implemented yet

Red log captured locally at `/private/tmp/opencode/task-001-red.log` during bootstrap.

## Green phase

After implementation commits `27ca093` and `b7683e6` (including test assertion corrections found while running the suite):

Command: `npm run verify`

- Exit code: `0`
- Unit: `tests 21`, `pass 21`, `fail 0`
- E2E: `tests 18`, `pass 18`, `fail 0`
- Coverage run: `tests 39`, `pass 39`, `fail 0`
- Coverage: `src/core/changelog.ts` 100% lines / 100% branches / 100% functions; `src/core/config.ts` 100/100/100; `src/core/errors.ts` 100/100/100; all files 100% lines / 100% branches / 100% functions
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

## Evidence-only commits

Bootstrap evidence commits change only `.loom/evidence/**`: evidence commit `7c78cb4` preserved subject tree `66b11b725b239368078ff34c4c02db997d3fc47f`, while `b2a4ba3` and subsequent evidence commits preserve subject tree `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e` (recomputed from head excluding `.loom/evidence/**`). Independent review history is recorded in `.loom/evidence/reviews/pr-4-r1.md` through `.loom/evidence/reviews/pr-4-r3.md`; round 3 requested evidence-reference corrections resolved in this evidence-only commit.
