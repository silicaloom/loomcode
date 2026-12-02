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

1. Confirm every slice for this version is `Done`.
2. Update `CHANGELOG.md` with the user-visible changes and the version.
3. Archive completed slices to `docs/backlog/vX.Y.Z.md` (the `archive` command,
   once available), preserving the backlog header, status, and each slice's
   `Notes:` subsection.
4. Generate `docs/releases/vX.Y.Z.md` as `Draft` mapping every requirement to
   its result, proving tests, known limits, and release token totals.
5. Tag and release according to `.loom` settings. If deployment fails, advance
   to the next patch version; never move an existing tag.
6. Run `python3 {{PACKAGE_ROOT}}/scripts/loom.py trace` and
   `python3 {{PACKAGE_ROOT}}/scripts/loom.py usage`; include both results in
   the release report.
7. Stop at the acceptance gate until the human replies `approve`. Only the
   human closes the release.

After approval, `loom status` reports the gap between releases and points to
the `spec` stage for the next version.
