# Troubleshooting

Use this guide when a workflow step fails or is interrupted. Binding and recovery rules live in [.loom/architecture/architecture.md](../.loom/architecture/architecture.md) and [.loom/design/design.md](../.loom/design/design.md). Command overview is in [workflow](workflow.md).

## Resume after interruption

Run `/loom-resume` to reconcile `.loom/` evidence, local Git branches and worktrees, and GitHub pull request, review, check, merge, and tag state. Resume reports what was recovered, what remains blocked, and what action comes next. Cache deletion is safe because decisions and evidence are stored in Git.

## Stale locks

A crashed process releases the OS guard automatically. If a lock appears stale, verify the owner heartbeat and inactivity before takeover; only one recoverer wins and the fencing token advances. Stale owners cannot mutate state after takeover. Worktrees left by an interrupted run can be inspected and cleaned up after resume confirms no active task.

## Failed verification

Read the failing check name, exit code, and bounded output summary. Fix the implementation or test, rerun the configured checks, and refresh green and verification evidence. A failure blocks pull request creation or merge until the required check passes on the current subject or candidate tree.

## Failed review

Blocking findings must be fixed and re-reviewed in a fresh reviewer session. Evidence-only commits do not change the subject tree, but any code or artifact change requires a new review verdict and applicable verification. Missing or mismatched GitHub review records are rejected.

## Merge recovery

Before merging, confirm the base branch head still matches the recorded base commit and the pull request is mergeable. If the base advanced, update through a merge, rerun applicable checks, and refresh review where required. After a merge, verify merged state and subject tree; an unverifiable merge blocks release readiness and must be recovered or escalated.
