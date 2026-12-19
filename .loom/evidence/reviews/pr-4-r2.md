# Independent Review: PR #4, Round 2

- Pull request: #4 (`task/task-001-project-baseline` -> `release/v0.1.0`)
- Reviewed head: `b2a4ba3` (`b7683e66df59e666ea5da26c0140895762328679` subject change + evidence commit)
- Reviewed subject tree: `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`
- Reviewer session: `ses_d7262a636ffe2XoM3duNMI0yO3` (fresh context)
- Verdict: `CHANGES_REQUESTED`

## Blocking findings

1. Medium: Bootstrap evidence records mislabeled full Git commit trees as subject trees. Correct subject trees excluding `.loom/evidence/**`:
   - base `174998a`: `a0ed98ebbe42d2f15f33edd0107ee16accbb47b5`
   - test commit `58b1e91`: `6f5586b036bb6f3ddfc6b96b4bebe21667f2f527` (Git tree `f5be9fa777166210ebd7925951789d8334d20b57`)
   - `27ca093` / `7c78cb4`: `66b11b725b239368078ff34c4c02db997d3fc47f`
   - `b7683e6` / `b2a4ba3`: `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`
   Required fix: recompute subject trees with temporary index excluding `.loom/evidence/**` and update TDD/verification/review records; fix remains evidence-only.

## Non-blocking suggestions

1. Point verification log reference at post-fixup run log.
2. Label test commit Git tree SHA and pre-implementation subject tree explicitly.
3. Optional hardening of base branch ref validation for remaining `git check-ref-format` rules (deferred; existing acceptance cases covered).

## Author resolution

All blocking findings and non-blocking suggestions 1-2 addressed in evidence-only commit:
- Recomputed subject trees via temporary index (`git ls-tree -r <commit>` filtered to exclude `.loom/evidence/**`, `git update-index --add --index-info`, `git write-tree`) and updated TDD/verification evidence and round-1 review record with correct subject tree SHAs while labeling full Git trees separately.
- Verification evidence now cites `/private/tmp/opencode/task-001-verify-r2.log` for the post-fixup run and notes the equivalent pre-fixup log.
- TDD evidence labels test commit Git tree SHA `f5be9fa7...` and subject tree `6f5586b0...`, and records base subject tree `a0ed98eb...`.
- Subject tree remains `d12cb581b147068e6a2e2f9c4179a9f5363f8b2e`; correction is evidence-only.

Re-review requested on corrected evidence.
