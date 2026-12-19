# Bootstrap Verification Evidence: task-005

- Task: `task-005` (US-05 GitHub gateway, auth precedence, and idempotent external actions)
- Branch: `task/task-005-github-gateway`
- Release base: `release/v0.1.0` at `9e35ac7afa47adeff2570126b95f4b18e5fe08e2` (subject tree excluding `.loom/evidence/**` `0be3d45f676b98e830bd114a3f8871310dbb3185`)
- Verified commit: `39510be` (full commit `39510be844459c346b3be71ade4e63a0ae377698`, tree `e5a367c3234f320e135b45428cf52e381e1ea6aa`)
- Subject tree: `2b6fef601d770bf0f61bc66489d09faf5eee4f88` (excluding `.loom/evidence/**`)
- Initial test-only commit: `7411b99` (full commit `7411b991e69b5d9317b2d86b816d370e1a1c123f`, tree `97a813e4d1767d1fb91b251b3279f930874de72a`, subject tree `4a1ca24163f59de2c30a73612605087ac53bd8dd`)
- Test refinement commit: `401b4c1` (full commit `401b4c123282dcdc751575c8922e753946c8af8e`, tree `4baac0bb87b04ed53a1f95a359d8ff78155957da`, subject tree `8baa906b0a4ba72ac6768fc3d50b797bea695b64`)
- Initial implementation commit: `de9bdcc` (full commit `de9bdcc8f4be3f91347aadee0811778536256efa`, tree `4086c54284a60203b4098f8efb0f3d6db9ea7401`, subject tree `e0a536c8905093ac85743e4adc7deb0ad66d8c6c`)
- Review round 1 regression test-only commit: `5ec9807` (full commit `5ec9807d910ba5501ea61d28656195037d6d4cfe`, tree `96f76d0263a67a7829d625a6b826f91eb06da6de`, subject tree `42d676554e29b86814efa6174ebd19820c8cac64`)
- Review round 1 evidence-only commit: `7d933ba` (full commit `7d933ba73060cd39029be015ace10bc595d7117e`, tree `83a3d4bc369c7a9dc6624dd8a9337ff8285457e4`, subject tree `42d676554e29b86814efa6174ebd19820c8cac64`)
- Review round 1 fix implementation commit: `39510be` (full commit `39510be844459c346b3be71ade4e63a0ae377698`, tree `e5a367c3234f320e135b45428cf52e381e1ea6aa`, subject tree `2b6fef601d770bf0f61bc66489d09faf5eee4f88`)
- Environment: Node v26.12.0, npm 11.20.0, macOS
- Mode: bootstrap manual verification per design revision 10 §14

## Full local verification

Command: `npm run verify` (run from task worktree at implementation commit `39510be`, after review round 1 fixes)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-005-review1-verify.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 105 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 49 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include='src/core/**' --test-coverage-include='src/app/**' test/unit test/e2e` | 0 | 154 tests passed, 0 failed; 100% lines, 99.89% branches, 100% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

Initial bootstrap verification at implementation commit `de9bdcc` also passed `npm run verify` (exit `0`; unit 104/104, e2e 48/48, coverage 152/152 with 100% lines / 99.89% branches / 100% functions); log `/private/tmp/opencode/task-005-verify.log`. Review round 1 red run at test-only commit `5ec9807` failed genuinely (unit 103/105, e2e 46/49) with logs `/private/tmp/opencode/task-005-review1-red-unit.log` and `/private/tmp/opencode/task-005-review1-red-e2e.log`.

## Coverage detail

- `src/core/github.ts`: 100% lines, 100% branches, 100% functions
- `src/core/errors.ts`: 100% lines, 100% branches, 100% functions
- `src/app/verification-producer.ts`: 100% lines, 100% branches, 100% functions
- `src/core/sandbox.ts`: 100% lines, 99.47% branches, 100% functions
- `src/core/artifacts.ts`, `src/core/binding.ts`, `src/core/changelog.ts`, `src/core/config.ts`, `src/core/evidence.ts`, `src/core/verification.ts`: 100% lines, 100% branches, 100% functions
- All included files: 100% lines, 99.89% branches, 100% functions; residual uncovered branch is the platform-only `process.getuid` fallback in `src/core/sandbox.ts`

Ports under `src/ports/` and adapters under `src/adapters/` are outside the configured core/app coverage include but are exercised behaviorally by the unit and e2e suites: full REST gateway contract against a local HTTP server, full `gh` CLI gateway contract against a local executable shim, auth resolver precedence/fail-closed/redaction unit and e2e scenarios, normalized HTTP/network/timeout/malformed-response/validation/redaction errors, partial review-post retry reconciliation without duplicates, duplicate/missing/mismatched record rejection, concurrent review/merge behavior, and full fake gateway contract with failure/race injection. No test contacts real GitHub.

## Notes

- `DefaultGitHubAuthResolver` resolves credentials in deterministic order: trimmed `GITHUB_TOKEN` -> active OpenCode GitHub integration credential (`oauth` with unexpired epoch-millisecond `expires`, or `key`; `external` or absent routes to CLI) -> authenticated `gh` CLI. Invalid/expired/malformed/throwing configured credentials fail closed with no fallback; resolved gateways validate identity, configured repository match, and write permission before use; all errors/messages redact explicit and built-in token patterns.
- `postReview` builds deterministic marker and review-commit marker lines plus SHA-256 body digest, posts the review then the comment under a per-PR lock, re-fetches authoritative review/comment records after writes, reconciles partial retries without duplicate posts, and rejects duplicate markers or missing/mismatched IDs, commit SHAs, or body digests with `GITHUB_RECONCILIATION_CONFLICT` (status 409).
- `mergePullRequest` treats an already-merged PR as success and reconciles HTTP 405 merge races by re-reading PR merge state; closed/unmerged or unconfirmed merges fail with `GITHUB_MERGE_BLOCKED` (status 405). `createTag` returns existing tags idempotently when the commit matches and fails with `GITHUB_TAG_CONFLICT` (status 409) when a tag exists on a different commit, handling creation-conflict races by re-reading the tag.
- Review round 1 fixes: `listPullRequests`, `getPullRequestReviews`, `getPullRequestComments`, `getCommitStatuses`, and `getCheckRuns` now paginate with `per_page=100` and bounded page iteration for both REST and `gh` adapters, verified by multi-page local-server/shim contract tests and cross-page `postReview` reconciliation without duplicate writes; plain `head` filters are normalized to `${owner}:${head}` to match GitHub's qualified `user:ref-name` semantics; `.`/`..` repository segments are rejected; non-string `ghBinary` and auth-resolver gateway-construction failures are normalized and redacted; `getBranchRules` merges legacy `contexts` and newer `checks`.
- Independent review records for this task are recorded under `.loom/evidence/reviews/` as evidence-only commits preserving final subject tree `2b6fef601d770bf0f61bc66489d09faf5eee4f88`. Round 1 (`CHANGES_REQUESTED`) is recorded in `.loom/evidence/reviews/pr-9-r1.md`; round 2 (`APPROVED`) is recorded in `.loom/evidence/reviews/pr-9-r2.md` and independently verified `npm run verify` at head `fcccd78` (unit 105/105, e2e 49/49, coverage 154/154) plus the red run at `5ec9807`.
