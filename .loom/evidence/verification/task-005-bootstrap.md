# Bootstrap Verification Evidence: task-005

- Task: `task-005` (US-05 GitHub gateway, auth precedence, and idempotent external actions)
- Branch: `task/task-005-github-gateway`
- Release base: `release/v0.1.0` at `9e35ac7afa47adeff2570126b95f4b18e5fe08e2` (subject tree excluding `.loom/evidence/**` `0be3d45f676b98e830bd114a3f8871310dbb3185`)
- Verified commit: `de9bdcc` (full commit `de9bdcc8f4be3f91347aadee0811778536256efa`, tree `4086c54284a60203b4098f8efb0f3d6db9ea7401`)
- Subject tree: `e0a536c8905093ac85743e4adc7deb0ad66d8c6c` (excluding `.loom/evidence/**`)
- Initial test-only commit: `7411b99` (full commit `7411b991e69b5d9317b2d86b816d370e1a1c123f`, tree `97a813e4d1767d1fb91b251b3279f930874de72a`, subject tree `4a1ca24163f59de2c30a73612605087ac53bd8dd`)
- Test refinement commit: `401b4c1` (full commit `401b4c123282dcdc751575c8922e753946c8af8e`, tree `4baac0bb87b04ed53a1f95a359d8ff78155957da`, subject tree `8baa906b0a4ba72ac6768fc3d50b797bea695b64`)
- Environment: Node v26.12.0, npm 11.20.0, macOS
- Mode: bootstrap manual verification per design revision 10 §14

## Full local verification

Command: `npm run verify` (run from task worktree at implementation commit `de9bdcc`)

- Exit code: `0`
- Log captured locally at `/private/tmp/opencode/task-005-verify.log`

| Check | Command | Exit code | Result summary |
| --- | --- | --- | --- |
| format | `npx prettier --check .` | 0 | All matched files use Prettier code style |
| lint | `npx eslint .` | 0 | No errors or warnings |
| typecheck | `npx tsc --noEmit` | 0 | No TypeScript errors |
| unit | `node --test test/unit` | 0 | 104 tests passed, 0 failed |
| e2e | `node --test test/e2e` | 0 | 48 tests passed, 0 failed |
| coverage | `node --test --experimental-test-coverage --test-coverage-lines=90 --test-coverage-branches=90 --test-coverage-include='src/core/**' --test-coverage-include='src/app/**' test/unit test/e2e` | 0 | 152 tests passed, 0 failed; 100% lines, 99.89% branches, 100% functions |
| smoke | `node --test test/smoke/baseline.test.ts` | 0 | 1 test passed, 0 failed |
| changelog | `node scripts/changelog.mjs --check` | 0 | `CHANGELOG.md is up to date` |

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
- Independent review records for this task are recorded under `.loom/evidence/reviews/` as evidence-only commits preserving final subject tree `e0a536c8905093ac85743e4adc7deb0ad66d8c6c`.
