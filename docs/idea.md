# Project Idea: AI-Driven Software Development

## Vision and Scope

Build LoomCode, an OpenCode plugin that helps solo developers turn ideas into verified software releases. The goal is a software factory that delivers predictable, verified results: the software must meet the approved requirements no matter which AI models do the building, or how their capabilities differ. LoomCode builds on OpenCode's public interfaces, such as hook-like extension points, so that it keeps working across future OpenCode upgrades.

The first version targets OpenCode V2 and uses GitHub pull requests (PRs). It runs implementation tasks serially within each project. Team workflows and parallel execution are out of scope for the first version; the system should eventually support Claude Code and Codex as well.

AI handles brainstorming and the decisions that require judgment; the plugin handles the deterministic steps and enforces the workflow gates. The developer approves the requirements and the architecture before implementation, then accepts the finished work and initiates the release.

## Development Workflow

### 1. Define and approve the requirements

The developer starts with an idea and can draft requirements in any language. AI asks follow-up questions and offers suggestions until it can write functional and nonfunctional requirements with observable acceptance criteria.

For requirements gathering, AI can draw on [grill-me](https://www.skills.sh/mattpocock/skills/grill-me): it checks the existing project context before asking questions, clarifies prerequisite decisions before dependent ones, and offers a recommendation for every open decision.

### 2. Design the system and plan the releases

Architecture design begins once the developer has approved the requirements revision and its PR has merged into the target release branch. AI then proposes an architecture, including the system boundaries and the major technical tradeoffs, for the developer to approve.

The design should use clear layer and module boundaries, favor low coupling and high cohesion, and avoid overengineering. When decomposing the system, prefer deep modules, a simple interface hiding substantial functionality, over shallow ones whose interface is nearly as complex as the implementation behind it, such as pass-through wrappers. Where a design principle cannot be checked reliably as a mechanical gate, guide agents with a skill instead of dropping the principle.

Within the approved requirements and architecture, AI owns the detailed design, the release plan, and the backlog. It breaks each release backlog into user stories, each delivering an end-user scenario that can be tested end to end. These documents go through independently reviewed pull requests and do not require separate developer approval.

### 3. Implement and verify each task

Each agent works on one task at a time, with no developer involvement required. For new or changed behavior, the agent follows test-driven development (TDD): it writes and runs end-to-end and unit tests before implementing the behavior, recording both the expected failures and the passing results that follow.

Implement each user story as a single task in a dedicated Git worktree on its own task branch. Start the next task only after the current task's PR has merged into the release branch. Whether to delegate a task to a subagent with a fresh context depends on how useful the existing context is.

Run the project's full set of local verification checks before opening the task PR.

### 4. Review and merge each task

AI records implementation notes and opens a GitHub PR from the task branch into the release branch.

Every code or documentation PR that does not require developer approval is reviewed by an independent agent with a fresh context. The reviewer reports findings; the author fixes blocking issues. The plugin merges automatically only after the latest commit has passed independent review and any applicable verification, and GitHub itself permits the merge.

### 5. Run acceptance testing and release

Once all task PRs in a release have merged, the developer performs acceptance testing and initiates the release. AI records the release notes and opens a PR to merge the release branch into `main`. The plugin creates the release tag after GitHub confirms the merge.

The workflow must also support continuous work on the next release and hotfixes. Release versions follow the `v0.1.0` format: new features increment the minor version, bug fixes increment the patch version, and the major version is reserved for breaking changes.

### 6. Handle requirements changes and bug fixes

The developer can request a change or report a bug. AI analyzes it and updates the relevant documentation through PRs. Changes to approved requirements or architecture go back to the corresponding developer approval step; fixes that stay within both proceed through the normal task workflow.

### 7. Resume interrupted work

The plugin preserves workflow progress across restarts. Before continuing, it reconciles saved approvals, reviews, and verification evidence against local Git and GitHub, so it can resume without repeating completed actions or relying on stale results.

## Project-Wide Practices

These practices apply to every project managed by LoomCode, including LoomCode itself. The workflow enforces quality gates through approvals, independent reviews, and recorded test and verification results.

### Documentation and code

- Keep a single source of truth for each piece of information. If the code is the right place for it, do not duplicate it in documentation or comments.
- Organize documentation by purpose and level of detail, and keep the set small enough to maintain. Some documents keep the developer informed; others give AI agents the context they need. An agent starting with a fresh context must be able to find everything it needs in the project documentation.
- Write code and comments in English. Add comments only where they add real value.

### Verification and Git

- Set up formatting, linting, syntax checks, unit tests, and end-to-end tests in each project. The full set of checks must run locally, so a task can be verified without relying on CI. The developer can choose whether to run verification in CI as well.
- Set meaningful test coverage targets in line with software engineering best practices. Unit and end-to-end tests should together cover all business logic. AI may raise coverage during implementation, but there is no reason to add redundant tests, or tests that verify nothing meaningful, just to reach 100%.
- Use the same GitHub PR path for code and documentation: `task/*` into `release/*`, then `release/*` into `main` after release acceptance.

## Adopting the Workflow in This Project

Build LoomCode using the same workflow and quality gates. Until a step is automated, carry it out with the available tools and record its evidence. Adopt each automated step as soon as it is ready.

The project can install [Superpowers](https://github.com/obra/superpowers) and reuse or combine its skills where useful.