# AGENTS.md

Fresh-context entry point for agents working in this repository. Read the linked sources of truth before planning or changing code.

## Sources of truth

- [Product idea](docs/idea.md) is the vision source.
- [.loom/config.json](.loom/config.json) declares project checks, coverage gates, branch patterns, and test paths.
- [Requirements](.loom/requirements/requirements.md) and [architecture](.loom/architecture/architecture.md) are the approved workflow specification.
- [Detailed design](.loom/design/design.md), [release plan](.loom/releases/v0.1.0/plan.md), and [backlog](.loom/releases/v0.1.0/backlog.md) drive v0.1.0 delivery.
- [Development](docs/development.md), [setup](docs/setup.md), [workflow](docs/workflow.md), and [troubleshooting](docs/troubleshooting.md) guide local work.

## Verification

Run `npm run verify` before proposing changes. The configured checks are:

- `npm run format` for Prettier checks
- `npm run lint` for ESLint
- `npm run typecheck` for TypeScript
- `npm run unit` and `npm run e2e` for behavior tests
- `npm run coverage` for the 90 percent line and branch floors
- `npm run smoke` for the baseline smoke check
- `npm run changelog` for derived changelog consistency

## Conventions

- Workflow documents and evidence live in Git under `.loom/`; human docs link to them instead of copying them.
- Keep trust anchors, keys, and credential references out of repository files.
- Use argv arrays for subprocesses; never interpolate untrusted values into shell strings.
- Write code and comments in English, and record evidence before requesting review.
- Follow the serial task, TDD, independent review, and release flow in [docs/workflow.md](docs/workflow.md).
- Use the [LoomCode commands](docs/workflow.md) for requirements through release and resume work.
