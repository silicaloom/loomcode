# Design: `/loomcode:plan` (Story 3)

This note records the non-obvious decisions for planning. Planning is
judgment work, so Story 3 adds no `src/` modules, ports or CLI subcommands;
deterministic changes still belong to the stories that introduce them.

## Surfaces and shared init procedure

- `commands/plan.md` is a thin human-facing command: it tells the agent to
  read `skills/plan/SKILL.md` directly with the Read tool (not via the Skill
  tool, see `docs/design/init.md`), applies the `loomcode:plan` procedure to
  the developer's idea, and stops after drafts for developer review.
- `skills/plan/SKILL.md` holds the brainstorming, clarification, drafting and
  re-run procedure; `skills/plan/references/` holds the requirements, thin
  architecture and vertical backlog templates.
- The existing init procedure moved from `commands/init.md` into
  `skills/init/SKILL.md` so `/loomcode:init` and `/loomcode:plan` share one
  check-inspection and confirmation procedure instead of duplicating it.
  `commands/init.md` is now a thin wrapper referencing that skill file
  directly. The packaging tests read the skill for the detailed init behavior.
- `/loomcode:init` stays a standalone command. `/loomcode:plan` runs the same
  idempotent init flow only when `loomcode.config.json` is missing; an
  existing layout, checks and evidence are preserved untouched and the CLI
  remains the only writer of config/layout.

## Brainstorming and clarification

- The `plan` skill writes out the grill-me method directly, aligned with the
  upstream `grilling` procedure (fetched from `mattpocock/skills` as a design
  reference): brainstorm functional/non-functional candidates with
  alternatives, tradeoffs and scope cuts; map decisions as a design tree; ask
  the current frontier in numbered rounds, each question carrying a recommended
  answer and worded so "yes" accepts it; wait for answers and recompute the
  frontier; look up facts yourself while leaving decisions to the developer;
  handle "I don't know" and ungrillable questions with experiments, deferral or
  scope cuts; and finish only when the frontier is empty and the developer
  confirms shared understanding. Included requirements require developer
  confirmation and the recommendation favors the leanest scope that proves the
  idea.
- No external skill or dependency is referenced; the behavior lives wholly in
  the plugin's own skill.

## Status and approval

- Planning templates carry no status field. Approval state is derived from
  `loomcode.approvals.json` hashes versus current contents (no record = draft,
  match = approved, mismatch = stale), so approval never edits a document.
- The plan skill reads the deterministic derived state through the read-only
  `loomcode approval-status` CLI subcommand and reports draft, approved, stale,
  or drifted files. It never calls the developer-only `approve` subcommand or
  writes approval state.
- LoomCode's own approval-locked planning docs also carry no embedded status
  field; the legacy `Status: Approved` lines were removed in a docs-only
  cleanup matching this rule.
- Planning never calls the approve CLI or writes approval/evidence state.

## Re-running plan

- Unapproved drafts are revised after showing proposed changes and developer
  confirmation, never silently overwriting developer edits.
- Approved documents enter a requirements-change flow: clarify impact, update
  only after confirmation, leave approval stale and require
  `/loomcode:approve` before new stories. Approved docs are not edited in place
  while a story is in progress or the working tree is dirty.
- The backlog template includes the `# | Story | Type | Requirements` table
  and per-story `Scenario` / `Acceptance criteria` sections so later
  deterministic backlog parsing has a stable shape; story type supports the
  R5.3 TDD exemptions.

## Verification

- `test/plugin/plan.test.ts` checks the plugin surfaces, templates and required
  guidance/structure text, including the absence of status fields and approve
  CLI invocations. These structural checks are the automated limit because the
  skill's judgment quality cannot be run by `node:test`; a walkthrough against
  an existing fixture and a greenfield directory is the manual scenario check.
- `test/plugin/packaging.test.ts` now verifies init behavior through the shared
  `skills/init/SKILL.md` while still checking the thin `commands/init.md`
  wrapper.
- The template-path assertion in `test/plugin/plan.test.ts` was added during
  the green/refactor step; the recorded red-test commit already contains the
  Story 3 acceptance tests and remains the red evidence.
