---
name: plan
description: Clarify an idea into draft requirements, thin architecture, and a vertical backlog using the plugin document templates.
---

Turn the developer's idea into three draft planning documents under `docs/`: `docs/requirements.md`, `docs/architecture.md`, and `docs/backlog.md`. Planning is judgment work: inspect the repository, brainstorm and clarify with the developer, then write the drafts. It never approves its own output.

## 1. Ensure the LoomCode layout exists

- Work from the target repository root.
- If `loomcode.config.json` is missing, first run the same init flow as `/loomcode:init` by reading `${CLAUDE_PLUGIN_ROOT}/skills/init/SKILL.md` directly with the Read tool (do not invoke the Skill tool; replace any `CLAUDE_PLUGIN_ROOT` plugin-root placeholder in the raw file with `${CLAUDE_PLUGIN_ROOT}`) and following it: inspect the repository for a toolchain, propose checks for developer confirmation when runnable code exists, and record them through `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" init ...`. This flow is idempotent; greenfield repositories keep `checks: []`.
- If the layout already exists, leave it untouched: preserve existing `loomcode.config.json`, checks, `.gitignore`, and `.loomcode/` evidence. Never overwrite or clear existing non-empty checks.
- If init fails (not a Git repository, no GitHub remote, invalid config or checks), show the error and stop.

## 2. Inspect before asking questions

Inspect the repository before asking anything: manifests, task runners, CI workflows, source layout, README, existing `docs/`, `loomcode.config.json`, and any existing planning documents or approval record. Use these facts to avoid asking questions already answered by the repository.

## 3. Brainstorm and grill the idea (grill-me method)

Apply the grill-me clarification method directly through this procedure:

1. Restate the idea in your own words: goal, users, primary workflow, and observable success.
2. Expect the idea to be incomplete. Brainstorm and expand it before locking requirements:
   - functional candidates: main path, edge cases, failure paths, data lifecycle, permissions, integrations, and other relevant capabilities;
   - non-functional candidates: performance, reliability, security and privacy, compatibility, operability, accessibility, and maintainability when relevant;
   - alternatives and tradeoffs, plus implicit assumptions and risks; challenge the idea where useful;
   - explicit in-scope and out-of-scope cuts. Favor the leanest scope that proves the idea; do not inflate features.
3. Map the open decisions as a design tree: every decision branches into the decisions that depend on it. The frontier is the set of decisions whose prerequisites are already settled—the questions that can be asked now without guessing at unanswered dependencies.
4. Work the tree in rounds:
   - In each round, ask the whole current frontier, numbered, with each question body (including concrete choices when useful) and one recommended answer with a short rationale. Word each question so that "yes" accepts the recommended answer.
   - Format each question clearly, for example:
     `❓ Q1 — <question title>: <question body and choices>`
     `➡️ <recommended answer>`
   - Wait for the developer's answers before the next round. A question whose answer depends on another question still open in this round belongs to a later round.
   - After the answers, recompute the frontier: settled decisions unblock the questions that depend on them. If the developer prefers one question at a time, honor that preference without breaking prerequisite order.
5. Finding facts is the AI's job, never the developer's: inspect the repository and tools (or dispatch a read-only sub-agent for facts) instead of asking the developer anything you could look up yourself. Decisions belong to the developer: put each one to them and wait.
6. The developer owns the scope and should actively push back on recommendations; invite disagreement and ask for sharper detail when an answer is vague. If the developer answers "I don't know", treat that as a real answer—do not silently invent a decision; propose a smaller experiment or prototype, defer it, or record it as open or out of scope. When a question cannot be answered by discussion (for example, how an interaction should feel), stop rephrasing it and name the smallest throwaway experiment or defer the decision.
7. Every requirement included in the drafts must be explicitly confirmed by the developer. Record every rejected or deferred candidate as out of scope or deferred.
8. Finish only when the frontier is empty: every branch of the design tree has been visited, every needed fact has been looked up, nothing is left silently assumed, and every included requirement has observable acceptance criteria. Ask the developer to confirm shared understanding before drafting; do not write the planning documents until they do.

## 4. Draft the planning documents

Draft all three documents using the plugin's templates:

- `${CLAUDE_PLUGIN_ROOT}/skills/plan/references/requirements-template.md`
- `${CLAUDE_PLUGIN_ROOT}/skills/plan/references/architecture-template.md`
- `${CLAUDE_PLUGIN_ROOT}/skills/plan/references/backlog-template.md`

Keep these rules:

- Requirements: stable requirement IDs, each with observable acceptance criteria; include confirmed functional and non-functional requirements and explicit out-of-scope/deferred entries.
- Architecture: a thin architecture fixing only hard-to-reverse global constraints—runtime and stack, layered design and breadth-level module skeleton (layer responsibilities, allowed dependency direction, top-level module names and boundaries, not their internals), system boundaries, state location, packaging/distribution, and security rules. Do not write a detailed design; module internals are designed just in time per story in `docs/design/<module>.md`.
- Backlog: derived directly from the requirements, ordered and vertical; the first story is always a Walking Skeleton; each story has one primary user scenario, observable acceptance criteria, requirement references, a story type (`behavior`, `refactor`, or `docs`), and fits one focused PR.
- Greenfield projects: when the repository has no runnable code or toolchain (no manifests, runners, or CI), the Walking Skeleton story must explicitly include scaffolding the minimal toolchain with developer confirmation and recording the confirmed check commands through the LoomCode CLI (`node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" init`) before its red-test step. Never fabricate check commands. For repositories with an existing toolchain, base the Walking Skeleton on that toolchain.

## 5. Approval and document status

- Planning never approves its own output. Never call or invoke the approve CLI subcommand or `/loomcode:approve`, never write or modify `loomcode.approvals.json`, and do not commit or push an approval.
- Planning documents carry no embedded status field (`Status:` or similar). Derive approval state deterministically from `loomcode.approvals.json` hashes versus current document contents by running the read-only check from the repository root:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" approval-status
```

The command exits 1 for `draft` or `stale` (0 only for `approved`); read stdout and treat that exit code as normal state reporting rather than a command failure. Non-state errors (such as an uncommitted or invalid approval record, not being in a Git repository, or a Git failure) also exit 1, but print an `Error:` message on stderr with empty stdout; treat those as failures rather than normal state.

- `Approval state: draft` (or no record) means the documents are unapproved drafts;
- `Approval state: approved` means all recorded hashes match current contents;
- `Approval state: stale` means at least one approval-locked file changed or is missing; list the drifted files and follow the requirements-change flow below.
  This read-only command never edits approval state; never call the developer-only `approve` CLI subcommand.
- Approval hashes cover only the three locked files (`docs/requirements.md`, `docs/architecture.md`, and `loomcode.config.json`). `docs/backlog.md` is not approval-locked: editing or splitting stories there does not make approval stale and does not require `/loomcode:approve`.
- Stop after writing or updating drafts: summarize the files, open questions, and in/out-of-scope decisions, and wait for developer review. Do not commit or push docs unless the developer asks.

## 6. Re-running plan

Re-running `/loomcode:plan` is safe and state-aware:

- Unapproved/draft documents: revise the existing drafts instead of starting over. Show the proposed changes to the developer and wait for confirmation; never silently overwrite developer edits. Preserve stable requirement IDs where the meaning is unchanged.
- Approved documents (requirements change): treat the run as a requirements change. Clarify the change and its impact across requirements, architecture, and backlog; present the impact and wait for confirmation; update only after confirmation. Do not modify `loomcode.approvals.json`; editing `docs/requirements.md`, `docs/architecture.md`, or `loomcode.config.json` leaves their hashes mismatched so approval becomes stale automatically, and `/loomcode:approve` is required before starting new stories. Editing only `docs/backlog.md` does not invalidate approval and can be done through a developer-merged `docs/*` PR (`loomcode pr --docs`) without re-approval.
- If a story is in progress or the working tree is dirty, do not edit already-approved planning documents in place; stop and ask the developer to finish or abort the story or clean the working tree first.
- Never touch approval or evidence state owned by the deterministic core.
