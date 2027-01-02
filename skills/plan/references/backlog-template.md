# <Project> v<X.Y.Z> Backlog

Stories are ordered, vertical, and each delivers one observable result the developer can verify right after its PR merges. Every story is derived directly from `docs/requirements.md`, names one primary user scenario, lists acceptance criteria and requirement references, and fits one focused PR cycle.

| #   | Story                    | Type     | Requirements      |
| --- | ------------------------ | -------- | ----------------- |
| 1   | <Walking Skeleton title> | behavior | <requirement IDs> |

## Story rules

- The first story is always a Walking Skeleton: the smallest working end-to-end slice.
- Story type is `behavior`, `refactor`, or `docs`. `behavior` stories require red-test evidence before implementation; `refactor` stories and planned `docs` backlog stories are exempt.
- Prefer smaller slices: start with the happy path and split hardening or follow-on hooks into separate vertical stories.
- Each story has one primary scenario, observable acceptance criteria, requirement references, and fits one focused PR.
- For a greenfield project (no manifests, runners, or runnable toolchain), the Walking Skeleton story explicitly includes scaffolding the minimal toolchain with developer confirmation and recording the confirmed check commands through the LoomCode CLI `init` command before its red-test step (R2.2). Never invent check commands.
- For a project with an existing toolchain, build the Walking Skeleton on that toolchain.
- Do not add approval status fields to this document; approval state is recorded separately in `loomcode.approvals.json`. `docs/backlog.md` is not approval-locked and can be refined or split through a developer-merged `docs/*` PR without invalidating approval.

## Story template

### Story <n> — <title>

**Scenario:** <One sentence describing the developer's primary scenario and the observable result.>

**Acceptance criteria:**

- <Observable, verifiable criterion.>

<Requirement references, for example: Requirements: R1.1, R1.2.>
