---
stage: release
description: Prepare a versioned release and its human-approved release report
requires: docs/requirements.md, docs/architecture.md, docs/backlog.md
disable-model-invocation: true
---

# Release stage

Prepare one versioned release for human acceptance. The human, never an
agent, approves the release report.

Context efficiency: batch independent tool calls in one response; locate
before reading with `grep` and `find`, never shell globbing; read with a line
or byte bound; route open-ended discovery through
`python3 {{PACKAGE_ROOT}}/scripts/loom.py explore -- "<question>"`.

1. Confirm every slice for this version is `Done`; return to `build` or `fix`
   if any slice is still `Todo` or `In progress`.
2. Update `CHANGELOG.md` with the user-visible changes and the version.
3. Archive completed slices:

   ```sh
   python3 {{PACKAGE_ROOT}}/scripts/loom.py archive vX.Y.Z
   ```

   The command refuses while any slice is not `Done` and leaves
   `docs/backlog.md` as an empty `Draft` backlog for the next version.
4. Generate `docs/releases/vX.Y.Z.md` as `Draft` mapping every requirement to
   its result, proving tests, known limits, release token totals, and the
   version in which it was released.
5. Commit the changelog, archive, and release report as the release commit,
   then create an annotated `vX.Y.Z` tag on that commit. If deployment fails,
   advance to the next patch version; never move an existing tag.
6. Run `python3 {{PACKAGE_ROOT}}/scripts/loom.py trace` and
   `python3 {{PACKAGE_ROOT}}/scripts/loom.py usage`; include both results in
   the release report.
7. Stop at the acceptance gate until the human replies `approve`. Only the
   human closes the release. Accepting the report does not reopen or rewrite
   requirements or architecture; they stay `Approved`. The new backlog stays
   `Draft`, so `loom status` reports `design` and `loom next` reports no
   slices planned.
