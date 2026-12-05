# Automated Pre-Merge Slice Delivery

Design for `loom/deliver.py` and `loom deliver Snn` (S10, R20). This document
covers **slice delivery** only: the automated path from an approved slice
branch to `main`. The versioned `release` cut and its human-approved release
report are separate (R11/S11); `loom deliver` never tags, archives, or cuts a
release.

The command opens a pull request, waits for the required checks, squash-merges,
deletes the slice branch, and fast-forwards the local `main` checkout.

## Preconditions

`deliver_slice(project, slice_id)` refuses before touching the remote unless
all of these hold:

- the current branch is a feature branch, not `main`;
- the working tree is clean;
- the cached independent review at `.git/loom/review-Snn.md` is for `HEAD`
  and has `VERDICT: approved` with no unresolved blocking findings; a review
  of an ancestor commit is accepted only when every later commit touches
  `docs/backlog.md` alone (the build stage's Notes and `Done` bookkeeping);
- `make check` and `make e2e` pass at `HEAD`;
- the slice is `Done` in the backlog and its `Notes:` subsection exists.

Refusal names the failed precondition and exits non-zero. Slice delivery never
bypasses a failed precondition, force-pushes, or merges with unresolved
blocking findings.

## Sequence

1. Push the slice branch with upstream tracking (`git push -u origin HEAD`).
2. Reuse an open pull request for the branch, or create one with a title from
   the slice and a body that accounts for every blocking finding in the cached
   review.
3. Watch the pull request's required checks with
   `gh pr checks <number> --watch --fail-fast`.
4. Squash-merge the pull request and delete the remote branch with
   `gh pr merge <number> --squash --delete-branch`.
5. Fetch `origin/main`, switch to the local `main`, and fast-forward it with
   `git merge --ff-only origin/main`. `gh pr merge --delete-branch` normally
   removes the local slice branch too; `deliver` deletes it again only when it
   is still present, so the cleanup is idempotent.

Every step is reported to the human. A non-zero exit from any step stops
slice delivery immediately, leaves the pull request unmerged when the failure is
before the merge, and prints the failing command plus the tail of its output.
Checks that fail after merge are reported as a post-merge regression, not
hidden.

## Platform seam

The v1 project configuration uses GitHub Actions and GitHub pull requests
(`docs/architecture.md`). `loom/deliver.py` shells out to `git` and `gh`; it
does not import a network library, so the core stays standard-library-only
(R17, R19). The shell seam is isolated behind one command runner so tests
replace it with fake `git`/`gh` executables and make no network calls (R15).

## Failure and idempotency

- A failed required check or merge conflict leaves the branch and PR in place
  for a later retry; slice delivery never force-pushes or rewrites the branch.
- An unapproved or stale review stops before the push.
- A branch with no pull request is created once; an existing open PR is reused
  rather than duplicated.
- Slice delivery does not mark the slice `Done` or add `Notes:`; those remain
  the build stage's completion responsibilities before slice delivery is
  allowed. The build stage records them with the core `note` and `set-status`
  writers, commits the backlog bookkeeping, and then delivers, so the reviewed
  code commit stays the review's target while the bookkeeping commit follows it.

## Tests

Deterministic tests inject a fake command runner and assert:

- the exact ordered commands for the success path;
- refusal for a dirty tree, `main` branch, missing/stale/unapproved review,
  red checks, or a slice without `Notes:`;
- a review followed only by the backlog bookkeeping commit is accepted, while
  a review followed by any code change is refused;
- failed check, conflict, and merge-error paths stop with the right command
  and output tail, without a merge command;
- no command contains `--force` or bypasses the required-check watch;
- an end-to-end test runs the CLI against a temporary repository with fake
  `git`/`gh` executables and proves no network access is attempted.
