---
name: story
description: Start the next uncompleted backlog story on a task branch from the active release branch, with approval and clean-tree gates.
---

Start the next uncompleted backlog story in the repository working copy. The deterministic core owns gates, backlog parsing, Git-derived completion, branch creation, and `.loomcode/state.json` writes; this skill only gathers the one developer decision the CLI requires, invokes the CLI, and reports its result.

## 1. Prepare

- Work from the target repository root. LoomCode resolves the repository root through Git and reads `loomcode.config.json`, `loomcode.approvals.json`, `docs/backlog.md`, and `.loomcode/` there.
- Do not edit `docs/backlog.md`, planning documents, `loomcode.approvals.json`, `loomcode.config.json`, `.loomcode/state.json`, or Git branches yourself.
- Never call or invoke the developer-only approve or release CLI subcommands. If approval is missing or stale, tell the developer to run `/loomcode:approve` and stop.
- Never reuse local `.loomcode/` state to decide which story is next; story completion is derived by the CLI from `LoomCode-Story: <id>` trailers on merged story PR merge commits in Git history.

## 2. Request the next release version only when needed

The CLI decides whether a version is required and fails closed with instructions when it is missing:

- When no release branch exists and no remote `vX.Y.Z` tag exists yet (first release cycle), omit `--version`; the CLI uses the configured `initialVersion`.
- When no release branch exists but at least one remote `vX.Y.Z` tag exists (later release cycle), the developer must choose the next version. If the developer did not supply `--version vX.Y.Z` as an argument, ask the developer for it and wait for their answer. Pass it as `--version <vX.Y.Z>`; it must be a valid `vX.Y.Z` strictly greater than the highest-semver existing remote `vX.Y.Z` tag. Never invent or reuse a version yourself.
- When a `release/vX.Y.Z` branch already exists, omit `--version`. If the developer supplied one, it must match the active release branch.

## 3. Run the story CLI

Run the CLI from the repository root:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" story
```

Add `--version <vX.Y.Z>` only when the developer supplied or chose the next version for a later release cycle, for example:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" story --version v0.2.0
```

The CLI enforces every gate; do not bypass or pre-empt them:

- approval must be approved (content hashes match current files);
- the working tree must be clean and on a named branch (not detached HEAD);
- no story may already be in progress and no incomplete release run may be recorded;
- `docs/backlog.md` must match the expected story table;
- exactly one GitHub remote must exist and be fetchable;
- at most one `release/vX.Y.Z` branch may exist;
- the next `task/<id>-<slug>` branch must not already exist locally or on the remote;
- at least one remote version tag must be reachable from the release branch when remote version tags exist at all.

Only one story runs at a time. The CLI creates or fast-forwards the active release branch from synced `main`/remote, creates and switches to the task branch, and writes `.loomcode/state.json`.

## 4. Report and stop

- If the CLI exits non-zero, show the exact error and stop. Explain the remedy only when it is a developer action (for example re-run `/loomcode:approve` after stale approval, commit or stash changes for a dirty tree, clean up an existing task branch, or ask the developer to resolve an incomplete release run or unparseable backlog). Do not edit locked files or Git state to force the command through.
- If the CLI reports a started story, show the story ID and title, the task branch, the release base branch (and whether it was created from synced `main` or synced from the remote), the selected Git remote, and whether a completed release-run record was cleared. Then stop; a story PR for this task branch is a separate step.
- If the CLI reports that all backlog stories are complete on the release branch, show that result; release is developer-triggered and is not part of this skill.
