# Backlog as the progress record

Design for `loom/backlog.py` and the `next` / `set-status` commands (S05,
R18). The backlog stays plain text: one `## Snn:` section per slice, one
`Status:` line, and a `Notes:` subsection recording either guidance for the
next slice or problems encountered.

## Section shape

```markdown
## S05: Backlog as the progress record

Status: Todo

Acceptance criteria:
- ...

Notes:
- Completed on branch `slice/S05`; ...
- Next (S06): ...
```

Parsing stops a section at the next top-level `## ` heading. Duplicate slice
ids, missing or multiple `Status:` lines, and statuses outside `Todo`,
`In progress`, and `Done` are errors that name the slice. A missing backlog
and an empty backlog are different: `next` reports `No slices planned.` for an
empty backlog, while a missing document is an error.

`problems(project)` returns the same messages in document order. The
vendored `scripts/check-docs.py` keeps its standalone copy; the parity test
combines `Project.document_problems()` with `backlog.problems(project)` so
the core and the vendored checker still report identically.

## Next slice and notes

`next_slice(project)` is the first slice whose status is not `Done`, so an
`In progress` slice is next until it is finished. `next` prints that slice,
then the `Notes:` of the most recently completed slice, then earlier completed
notes that name the next slice by id (for example `S05`). This lets a fresh
session resume from the backlog alone without re-discovering prior decisions.

## Status updates

`set_status(project, id, status)` is the only writer. It preserves every other
line and rewrites just the matching `Status:` line. It refuses to:

- mark a slice `Done` unless it has a non-empty `Notes:` subsection, naming
  the slice;
- mark a second slice `In progress`, naming the slice already in progress.

Status spellings are normalized (`done`, `in-progress`, `In Progress`). An
unknown slice or invalid status fails loudly.

`status` prints the stage, every gate, and the next slice. The `next` command
prints the resumed work plus completed-slice notes; neither writes anything.

## Release archive

`archive(project, version)` is the release cut's only backlog writer. It
refuses unless every slice is `Done` and the version looks like `vX.Y.Z`, then
copies every done slice section verbatim into `docs/backlog/vX.Y.Z.md`. The
current `docs/backlog.md` keeps its header, changes its status to `Draft`, and
loses every slice, so the next version starts from an empty `Draft` backlog.
The command never rewrites requirements or architecture.

`archived_slices(project)` reads every `docs/backlog/*.md` file in filename
order. `trace` combines those slices with the current backlog, so a
requirement served only by an archived slice still counts as served and
proved. `next_slice` and the other resume commands read only the current
backlog, so an archive never becomes next work. Archived-section problems
name the archive path, not `docs/backlog.md`.

## Pinning the finished step

Marking a slice `Done` writes `.git/loom/active-step`, an ephemeral local
marker ignored by git. `usage.active_step` still prefers any `In progress`
slice, then the pinned slice while it remains `Done`, then the first `Todo`
slice. A final `turn_end` that arrives after the status change therefore
reports the slice that just finished, not the next one. The marker is safe to
delete and is replaced when the next slice starts.
