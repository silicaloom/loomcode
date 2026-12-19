# Development

This guide covers local development for LoomCode. Workflow policy lives in [.loom/architecture/architecture.md](../.loom/architecture/architecture.md), [.loom/design/design.md](../.loom/design/design.md), and the [v0.1.0 plan](../.loom/releases/v0.1.0/plan.md).

## Local setup

Install Node.js 26 and npm 11 or newer, then install dependencies:

```sh
npm install
```

Project configuration is validated from [.loom/config.json](../.loom/config.json). Trust anchors and keys are configured locally as described in [setup](setup.md).

## Verification commands

Run the full local suite with `npm run verify`. Individual checks are available as:

- `npm run format`: Prettier check across the repository.
- `npm run lint`: ESLint over source, scripts, and tests.
- `npm run typecheck`: TypeScript check with `tsc --noEmit`.
- `npm run unit`: Node test runner over unit tests.
- `npm run e2e`: Node test runner over end-to-end tests.
- `npm run coverage`: unit and e2e tests with 90 percent line and branch floors.
- `npm run smoke`: baseline smoke check until the plugin smoke is activated.
- `npm run changelog`: verifies `CHANGELOG.md` matches release notes.

## Testing strategy

Core workflow modules are tested with unit tests and in-memory fakes. End-to-end tests use temporary Git repositories, fake GitHub gateways, and deterministic session fixtures. Every behavioral task writes tests first on a test-only commit, captures genuine red failures, implements the behavior, and records green and full verification results.

## Contribution workflow

Follow the serial task workflow in [workflow](workflow.md). Use `/loom-task` for task work and `/loom-review` for fresh independent review. Work in an isolated worktree, keep commits focused, run the verification suite, record task evidence, and request review before merge. Do not edit generated `CHANGELOG.md` by hand; update release notes and regenerate it with `node scripts/changelog.mjs --write`. Use `npm run changelog` to check for drift.
