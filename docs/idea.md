# Project Idea: AI-Driven Software Development

## Vision and Scope

Build LoomCode, an OpenCode plugin that helps solo developers turn ideas into verified software releases. The goal is a software factory that delivers predictable, verified results: the software should meet the approved requirements even when the AI models used to build it differ in capability.

The first version supports OpenCode V2 and uses GitHub for pull requests (PRs). It runs implementation tasks serially within each project. Team workflows and parallel execution are out of scope for the first version. The system should eventually support Claude Code and Codex as well.

AI handles brainstorming and decisions that require judgment. The plugin handles deterministic steps and enforces workflow gates. The developer approves the requirements and architecture before implementation, then accepts the completed work and initiates the release. See [requirements.md](requirements.md) for the full requirements and acceptance criteria.

## Development Workflow

### 1. Define and approve the requirements

The developer starts with an idea and may draft requirements in any language. AI asks follow-up questions and offers suggestions until it can write functional and nonfunctional requirements with observable acceptance criteria.

For requirements gathering, AI can draw on [grill-me](https://www.skills.sh/mattpocock/skills/grill-me): check existing project context before asking, clarify prerequisite decisions before dependent questions, and offer a recommendation for each open decision.

Architecture design begins once the developer has approved the requirements revision and its PR has merged into the target release branch.

### 2. Design the system and plan the releases

AI proposes the architecture, including system boundaries and major technical tradeoffs, for the developer to approve. The design should use clear layer and module boundaries, favor low coupling and high cohesion, and avoid overengineering. When decomposing into modules, prefer deep modules — a simple interface hiding substantial functionality — over shallow modules whose interface is nearly as complex as what they implement, such as pass-through wrappers. Where a design principle cannot be checked reliably as a mechanical gate, guide agents with a skill instead of dropping the principle; see [requirements.md](requirements.md).

Within the approved requirements and architecture, AI owns the detailed design, release plan, and backlog. AI breaks each release backlog into user stories that deliver end-user scenarios that can be tested end to end. These documents go through independently reviewed pull requests without a separate developer approval.

### 3. Implement and verify each task

Each agent works on one task at a time without requiring the developer's involvement. For new or changed behavior, the agent follows test-driven development (TDD): it writes and runs end-to-end and unit tests before implementing the behavior, and records both the expected failures and the passing results after implementation.

Implement each user story as one task with a dedicated Git worktree and task branch. Start the next task after the current task's PR merges into the release branch. Decide whether to delegate implementation to a subagent with a fresh context based on how useful the existing context is for the task.

Run the project's full local verification checks before opening the task PR.

### 4. Review and merge each task

AI records the relevant notes and opens a GitHub PR from the task branch into the release branch.

Every code or documentation PR that does not require developer approval is reviewed by an independent agent with a fresh context. The reviewer reports findings; the author fixes blocking issues. The plugin automatically merges only after the latest commit has passed independent review and any applicable verification, and GitHub permits the merge.

### 5. Run acceptance testing and release

Once all task PRs in a release have merged, the developer performs acceptance testing and initiates the release. AI records the release notes and opens a PR to merge the release branch into `main`. The plugin creates a release tag after GitHub confirms the merge.

### 6. Handle requirements changes and bug fixes

The developer can request a change or report a bug. AI analyzes the request and updates the relevant documentation through PRs. Changes to approved requirements or architecture return to the corresponding developer approval step; fixes within both go through the normal task workflow.

### 7. Resume interrupted work

The plugin preserves workflow progress across restarts. Before continuing, it checks saved approvals, reviews, and verification evidence against local Git and GitHub so it can resume without repeating completed actions or relying on stale results.

## Project-Wide Practices

These practices apply to every project managed by LoomCode, including LoomCode itself. The workflow enforces the [quality gates](requirements.md#quality-gates-for-managed-projects) through approvals, independent reviews, and recorded test and verification results.

### Documentation and code

- Keep a single source of truth for each piece of information. If the code is the right place for it, avoid duplicating it in documentation or comments.
- Organize documentation by purpose and level of detail. Keep the set small enough to maintain: some documents keep the developer informed, while others give AI agents the context they need. An agent starting with a fresh context must be able to find everything it needs in the project documentation.
- Write code and comments in English. Add comments only when they are useful.

### Verification and Git

- Set up formatting, linting, syntax checks, unit tests, and end-to-end tests in each project. The full set of checks must run locally so a task can be verified without relying on CI. The developer can choose whether to run verification in CI as well.
- Set meaningful test coverage targets using software engineering best practices. Unit and end-to-end tests should collectively cover all business logic. AI may increase coverage during implementation; reaching 100% is no reason to add redundant tests or tests that verify nothing meaningful.
- Use the same GitHub PR path for code and documents: `task/*` into `release/*`, then `release/*` into `main` after release acceptance.

## Adopting the Workflow in This Project

Use the same workflow and quality gates to build LoomCode. Until a step is automated, carry it out using the available tools and record its evidence. Adopt each automated step as soon as it is ready.

The project can install [Superpowers](https://github.com/obra/superpowers) and reuse or combine its skills where useful.
