---
name: plan
description: Clarify an idea into draft requirements, thin architecture, and a vertical backlog using the plugin document templates.
---

Turn the developer's idea into three draft planning documents under `docs/`: `docs/requirements.md`, `docs/architecture.md`, and `docs/backlog.md`. Planning is judgment work: inspect the repository, brainstorm and clarify with the developer, then write the drafts. It never approves its own output.

## 1. Ensure the LoomCode layout exists

- Work from the target repository root.
- If `loomcode.config.json` is missing, first run the same init flow as `/loomcode:init` by following the `loomcode:init` skill: inspect the repository for a toolchain, propose checks for developer confirmation when runnable code exists, and record them through `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" init ...`. This flow is idempotent; greenfield repositories keep `checks: []`.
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
3. Build the decision list: collect every open decision and sort it so prerequisite decisions come before the decisions that depend on them. Skip items the repository or earlier answers already settle.
4. Ask one open question at a time (or one small prerequisite group), starting with the most constraining prerequisite. Never batch unrelated questions into a wall of text.
5. For every open item, state your recommended answer with a short rationale, then let the developer accept, change, or reject it. Do not ask open-ended questions without a recommendation.
6. Push back on vagueness: when an answer is ambiguous or hand-wavy, ask a sharper follow-up until the decision is concrete and can be written as a requirement with observable acceptance criteria.
7. Every requirement included in the drafts must be explicitly confirmed by the developer. Record every rejected or deferred candidate as out of scope or deferred.
8. Continue until every included requirement has observable acceptance criteria and all prerequisite decisions are settled.

## 4. Draft the planning documents

Draft all three documents using the plugin's templates:

- `references/requirements-template.md`
- `references/architecture-template.md`
- `references/backlog-template.md`

Keep these rules:

- Requirements: stable requirement IDs, each with observable acceptance criteria; include confirmed functional and non-functional requirements and explicit out-of-scope/deferred entries.
- Architecture: a thin architecture fixing only hard-to-reverse global constraints—runtime and stack, layered design and breadth-level module skeleton (layer responsibilities, allowed dependency direction, top-level module names and boundaries, not their internals), system boundaries, state location, packaging/distribution, and security rules. Do not write a detailed design; module internals are designed just in time per story in `docs/design/<module>.md`.
- Backlog: derived directly from the requirements, ordered and vertical; the first story is always a Walking Skeleton; each story has one primary user scenario, observable acceptance criteria, requirement references, a story type (`behavior`, `refactor`, or `docs`), and fits one focused PR.
- Greenfield projects: when the repository has no runnable code or toolchain (no manifests, runners, or CI), the Walking Skeleton story must explicitly include scaffolding the minimal toolchain with developer confirmation and recording the confirmed check commands through the `/loomcode:init` CLI before its red-test step. Never fabricate check commands. For repositories with an existing toolchain, base the Walking Skeleton on that toolchain.

## 5. Approval and document status

- Planning never approves its own output. Never call or invoke the approve CLI subcommand or `/loomcode:approve`, never write or modify `loomcode.approvals.json`, and do not commit or push an approval.
- Planning documents carry no embedded status field (`Status:` or similar). Approval state is derived from content hashes in `loomcode.approvals.json` compared with current document contents: no record means draft, all recorded hashes match means approved, and any mismatch means stale/needs re-approval. When deterministic hash comparison is available, use that derived state; until then, conservatively treat the presence of an approval record as an approved baseline.
- Stop after writing or updating drafts: summarize the files, open questions, and in/out-of-scope decisions, and wait for developer review. Do not commit or push docs unless the developer asks.

## 6. Re-running plan

Re-running `/loomcode:plan` is safe and state-aware:

- Unapproved/draft documents: revise the existing drafts instead of starting over. Show the proposed changes to the developer and wait for confirmation; never silently overwrite developer edits. Preserve stable requirement IDs where the meaning is unchanged.
- Approved documents (requirements change): treat the run as a requirements change. Clarify the change and its impact across requirements, architecture, and backlog; present the impact and wait for confirmation; update only after confirmation. Do not modify `loomcode.approvals.json`; editing approved documents leaves their hashes mismatched so approval becomes stale automatically. Tell the developer that `/loomcode:approve` is required before starting new stories.
- If a story is in progress or the working tree is dirty, do not edit already-approved planning documents in place; stop and ask the developer to finish or abort the story or clean the working tree first.
- Never touch approval or evidence state owned by the deterministic core.
