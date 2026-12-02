---
stage: fix
description: Triage reported issues and add prioritized fix slices
requires: docs/requirements.md, docs/architecture.md, docs/backlog.md
disable-model-invocation: true
---

# Fix stage

Classify each reported issue before changing the backlog.

Context efficiency: batch independent tool calls in one response; locate
before reading with `grep` and `find`, never shell globbing; read with a line
or byte bound; route open-ended discovery through
`python3 {{PACKAGE_ROOT}}/scripts/loom.py explore -- "<question>"`.

1. Read the issue and the approved requirements.
2. Classify it as one of:
   - a defect against an approved requirement;
   - a request for new or changed requirements;
   - a non-issue.
   Ask the human only when the approved requirements leave the answer unclear.
3. Confirmed defects become prioritized fix slices placed before the first
   `Todo` slice. Add `Fixes: #<issue>` so merging closes the issue, and give
   every acceptance criterion its `(R<n>)` marker.
4. Requirement changes are not backlog slices: direct them to the `spec`
   stage instead.
5. Non-issues are answered in the issue, not added to the backlog.

Useful commands:

```sh
python3 {{PACKAGE_ROOT}}/scripts/loom.py next
python3 {{PACKAGE_ROOT}}/scripts/loom.py trace
```
