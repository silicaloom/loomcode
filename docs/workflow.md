# Workflow

LoomCode runs a developer-approved workflow over GitHub pull requests. The authoritative rules are in [.loom/requirements/requirements.md](../.loom/requirements/requirements.md), [.loom/architecture/architecture.md](../.loom/architecture/architecture.md), and [.loom/design/design.md](../.loom/design/design.md). Release scope comes from the [v0.1.0 plan](../.loom/releases/v0.1.0/plan.md) and [backlog](../.loom/releases/v0.1.0/backlog.md), and project settings come from [.loom/config.json](../.loom/config.json).

## Command and artifact map

- `/loom-init`: initializes [.loom/config.json](../.loom/config.json).
- `/loom-requirements`: drafts `.loom/requirements/requirements.md`.
- `/loom-architecture`: drafts `.loom/architecture/architecture.md`.
- `/loom-plan`: drafts design, release plans, and backlogs under `.loom/`.
- `/loom-task`: runs the next serial task with tests first in a worktree.
- `/loom-review`: starts a fresh read-only independent reviewer session.
- `/loom-release`: prepares release notes and changelog, verifies the candidate, and releases.
- `/loom-sync`: syncs a release branch with updates from `main`.
- `/loom-change`: classifies and routes change requests.
- `/loom-bug`: classifies and routes bug reports.
- `/loom-status`: reports workflow state and next actions.
- `/loom-resume`: reconciles local state with Git and GitHub after interruption.
- `/loom-approve`: records explicit developer approval after confirmation.
- `/loom-accept`: records explicit developer release acceptance after confirmation.

## Status and resume

Status output uses the categories completed, pending, blocked, stale, and failed, and reports the artifact revision, commit, or pull request involved. Resume reconstructs state from Git and GitHub, reconciles locks and worktrees, refreshes stale evidence where required, and avoids repeating completed pull request, review, merge, or tag actions. Workflow documents and evidence remain in `.loom/`; plugin cache is rebuildable.
