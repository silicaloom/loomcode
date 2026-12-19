# Bootstrap TDD Evidence: task-005

- Task: `task-005` (US-05 GitHub gateway, auth precedence, and idempotent external actions)
- Branch: `task/task-005-github-gateway`
- Release base: `release/v0.1.0` at `9e35ac7afa47adeff2570126b95f4b18e5fe08e2` (subject tree excluding `.loom/evidence/**` `0be3d45f676b98e830bd114a3f8871310dbb3185`)
- Bootstrap mode: unsigned manual evidence per design revision 10 §14
- Initial test-only commit: `7411b99` (full commit `7411b991e69b5d9317b2d86b816d370e1a1c123f`, tree `97a813e4d1767d1fb91b251b3279f930874de72a`, subject tree excluding `.loom/evidence/**` `4a1ca24163f59de2c30a73612605087ac53bd8dd`, message `test: add task-005 github gateway contract tests`)
- Test refinement commit: `401b4c1` (full commit `401b4c123282dcdc751575c8922e753946c8af8e`, tree `4baac0bb87b04ed53a1f95a359d8ff78155957da`, subject tree excluding `.loom/evidence/**` `8baa906b0a4ba72ac6768fc3d50b797bea695b64`, message `test: strengthen task-005 github gateway contract coverage`)
- Initial implementation commit: `de9bdcc` (full commit `de9bdcc8f4be3f91347aadee0811778536256efa`, tree `4086c54284a60203b4098f8efb0f3d6db9ea7401`, subject tree excluding `.loom/evidence/**` `e0a536c8905093ac85743e4adc7deb0ad66d8c6c`, message `feat: add github gateway and auth resolver`)
- Review round 1 regression test-only commit: `5ec9807` (full commit `5ec9807d910ba5501ea61d28656195037d6d4cfe`, tree `96f76d0263a67a7829d625a6b826f91eb06da6de`, subject tree excluding `.loom/evidence/**` `42d676554e29b86814efa6174ebd19820c8cac64`, message `test: add task-005 review round 1 regression tests`)
- Review round 1 fix implementation commit: `39510be` (full commit `39510be844459c346b3be71ade4e63a0ae377698`, tree `e5a367c3234f320e135b45428cf52e381e1ea6aa`, subject tree excluding `.loom/evidence/**` `2b6fef601d770bf0f61bc66489d09faf5eee4f88`, message `fix: address task-005 review round 1 findings`)

## Tests written first

All test-only commits (`7411b99`, `401b4c1`, `5ec9807`) contain only files under configured test paths (`test/unit/`, `test/e2e/`, `test/helpers/`), verified by `git show --stat` for each commit; none includes `src/` or `.loom/evidence/`.

- `test/helpers/github.ts`: shared module loaders and contract types, local fake GitHub HTTP server (`startFakeGitHubServer`) with branch protection, statuses, check runs, reviews/comments, pull requests, merge, lightweight/annotated tags, request injection, and default token set; executable `gh` shim (`createGhShim`, `ghEnvironment`) with argv/stdin logging and auth-failure/token overrides; `assertGitHubError`; Git SHA fixtures and SHA-256 helper.
- `test/helpers/fake-github.ts`: full in-memory `FakeGitHubGateway` implementing every `GitHubGateway` method with idempotent external actions, failure injection before/after effects, race injection, per-PR review serialization, reconciliation of partial posts, and authoritative record inspection helpers (`addReview`, `addComment`). Refinement commit `401b4c1` made `addReview`/`addComment` accept partial records for type-safe test setup and made invalid merge methods fail closed with `GITHUB_INVALID_REQUEST`.
- `test/unit/github-core.test.ts`: repository parsing, deterministic review/commit marker builders, review body construction and marker-injection rejection, SHA-256 body digest, marker/commit-SHA/body-digest reconciliation, duplicate-marker rejection, missing/mismatched review/comment ID rejection, explicit and built-in secret redaction, and `GitHubError` defaults.
- `test/unit/github-auth.test.ts`: auth precedence (`GITHUB_TOKEN` -> OpenCode integration oauth/key -> external/none/absent -> `gh` CLI), whitespace token handling, expired/malformed/invalid/throwing integration fail-closed cases, invalid configured token and read-only permission fail-closed cases, non-auth gateway error wrapping, and secret redaction.
- `test/e2e/github-gateway.test.ts`: full REST contract against a local HTTP server and full `gh` CLI contract against an executable shim; PR create/update/list/get, branch/repo/auth validation, reviews/comments, review posting and partial-failure retry without duplicates, duplicate/missing/mismatched reconciliation rejection, concurrent review posts, commit statuses/check runs, required checks/branch rules, mergeability/merge state, merge idempotency and concurrent merge race, closed-PR merge blocking, lightweight/annotated tag create/read/list idempotency/conflict handling, REST/gh error mapping (HTTP status codes, malformed response, timeout, network failure, missing binary, malformed CLI output), validation errors, and token redaction.
- `test/e2e/github-auth-scenario.test.ts`: end-to-end auth precedence and fail-closed scenarios against the local HTTP server and `gh` shim, including no fallback on invalid/read-only/expired/malformed/throwing credentials, `gh` auth/permission failures, and secret redaction.
- `test/e2e/github-fake.test.ts`: full fake gateway contract behavior, failure injection before/after effects, race injection, duplicate/missing ID rejection, invalid merge method rejection, and concurrent review/merge behavior.
- Review round 1 regression tests (`5ec9807`): local fake GitHub server now paginates pull requests/reviews/comments/statuses/check-runs with GitHub's default 30-item page size and ignores unqualified `head` filters to match real GitHub semantics; REST and `gh` multi-page contract tests cover 105-item PR list/review/comment/status/check-run reads, cross-page `postReview` marker reconciliation without duplicate writes, and plain `head` normalization to `${owner}:${branch}`; unit/e2e tests cover `.`/`..` repository path rejection, non-string `ghBinary` validation, auth resolver gateway-construction failure normalization/redaction, and merged legacy `contexts` plus newer `checks` branch-rule entries.

## Red phase

Red run executed from clean test-only commit `7411b99` with implementation files absent:

Commands:

- `npm run unit` (`node --test test/unit`)
  - Exit code: `1`
  - Result: `tests 104`, `pass 92`, `fail 12`
- `npm run e2e` (`node --test test/e2e`)
  - Exit code: `1`
  - Result: `tests 48`, `pass 36`, `fail 12`

Failure nature: genuine missing-module/contract failures for task-005 implementation (`src/core/github.ts must exist`, missing REST/gh/auth-resolver adapters, and missing `GitHubError`). The 92 passing unit tests and 36 passing e2e tests are the task-001 through task-004 baseline.

Red logs captured locally during bootstrap:

- `/private/tmp/opencode/task-005-red-unit.log`
- `/private/tmp/opencode/task-005-red-e2e.log`

Refinement red run executed from clean test-only commit `401b4c1` (typecheck passed at this commit; implementation files absent):

Commands:

- `npm run typecheck` (`npx tsc --noEmit`)
  - Exit code: `0`
- `npm run unit`
  - Exit code: `1`
  - Result: `tests 104`, `pass 92`, `fail 12`
- `npm run e2e`
  - Exit code: `1`
  - Result: `tests 48`, `pass 36`, `fail 12`

Refinement red logs captured locally:

- `/private/tmp/opencode/task-005-test-refine-typecheck.log`
- `/private/tmp/opencode/task-005-red-unit-refined.log`
- `/private/tmp/opencode/task-005-red-e2e-refined.log`

Failure nature matches the initial red phase: missing task-005 modules and error class; baseline suites remain green.

Review round 1 fix red run executed from clean test-only commit `5ec9807` (typecheck, Prettier, and ESLint passed on the test-only commit; implementation not yet updated):

Commands:

- `npm run unit`
  - Exit code: `1`
  - Result: `tests 105`, `pass 103`, `fail 2`
- `npm run e2e`
  - Exit code: `1`
  - Result: `tests 49`, `pass 46`, `fail 3`

Failure nature: genuine regressions for the two blocking findings and review suggestions — `listPullRequests` returned 30 items instead of 105 on the paginated local server; repository parsing accepted `.`/`..` segments; non-string `ghBinary` threw a raw `TypeError` instead of a normalized `GitHubError`; auth resolver did not normalize factory construction failures; `getBranchRules` ignored newer `checks` when legacy `contexts` was present. The combined pagination/head e2e regression fails first at the 30-vs-105 PR count before reaching the head-query assertion; the green run covers both fixes for REST and `gh`. Baseline tests remained green.

Review round 1 red logs captured locally:

- `/private/tmp/opencode/task-005-review1-red-unit.log`
- `/private/tmp/opencode/task-005-review1-red-e2e.log`

## Green phase

After implementation commit `de9bdcc`:

Command: `npm run verify`

- Exit code: `0`
- Format: Prettier check passed
- Lint: ESLint passed with no errors/warnings
- Typecheck: passed
- Unit: `tests 104`, `pass 104`, `fail 0`
- E2E: `tests 48`, `pass 48`, `fail 0`
- Coverage run: `tests 152`, `pass 152`, `fail 0`
- Coverage: all included core/app files 100% lines / 99.89% branches / 100% functions (`src/core/github.ts` 100% lines / 100% branches / 100% functions, `src/core/errors.ts` 100/100/100, `src/app/verification-producer.ts` 100/100/100, `src/core/sandbox.ts` 100/99.47/100, other existing core files 100/100/100); residual uncovered branch is the platform-only `process.getuid` fallback in `src/core/sandbox.ts`
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Green verification log captured locally:

- `/private/tmp/opencode/task-005-verify.log`

After review round 1 fixes at implementation commit `39510be`:

Command: `npm run verify`

- Exit code: `0`
- Format: Prettier check passed
- Lint: ESLint passed with no errors/warnings
- Typecheck: passed
- Unit: `tests 105`, `pass 105`, `fail 0`
- E2E: `tests 49`, `pass 49`, `fail 0`
- Coverage run: `tests 154`, `pass 154`, `fail 0`
- Coverage: all included core/app files 100% lines / 99.89% branches / 100% functions (`src/core/github.ts` 100% lines / 100% branches / 100% functions, `src/core/errors.ts` 100/100/100, `src/app/verification-producer.ts` 100/100/100, `src/core/sandbox.ts` 100/99.47/100, other existing core files 100/100/100); residual uncovered branch is the platform-only `process.getuid` fallback in `src/core/sandbox.ts`
- Smoke: `tests 1`, `pass 1`, `fail 0`
- Changelog check: `CHANGELOG.md is up to date` (exit 0)

Review round 1 fix verification log captured locally:

- `/private/tmp/opencode/task-005-review1-verify.log`

## Evidence-only commits

Bootstrap and review evidence commits change only `.loom/evidence/**`, preserving final implementation subject tree `2b6fef601d770bf0f61bc66489d09faf5eee4f88` (excluding `.loom/evidence/**`). Independent review history is recorded under `.loom/evidence/reviews/` with concrete PR and round numbers; round 1 (`CHANGES_REQUESTED`) is recorded in `.loom/evidence/reviews/pr-9-r1.md` and round 2 (`APPROVED`) is recorded in `.loom/evidence/reviews/pr-9-r2.md`.
