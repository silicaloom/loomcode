# LoomCode

LoomCode is an OpenCode V2 plugin for a developer-approved, AI-orchestrated software factory workflow built around GitHub pull requests, isolated Git worktrees, test-driven tasks, independent review, and signed evidence.

This repository is developed with the same workflow it implements. The workflow source of truth lives under [.loom/](.loom/config.json), while human-facing entry points live in [docs/](docs/workflow.md).

## Quick start

Requires Node.js 26 and npm 11 or newer.

```sh
npm install
npm run verify
```

`npm run verify` runs formatting, linting, type checking, unit tests, end-to-end tests, coverage enforcement, the baseline smoke test, and the changelog consistency check.

## Documentation

- [Product idea](docs/idea.md)
- [Development guide](docs/development.md)
- [Local setup and trust](docs/setup.md)
- [Workflow and commands](docs/workflow.md)
- [Troubleshooting](docs/troubleshooting.md)

## Workflow sources

- [Project configuration](.loom/config.json)
- [Requirements](.loom/requirements/requirements.md)
- [Architecture](.loom/architecture/architecture.md)
- [Detailed design](.loom/design/design.md)
- [Release plan](.loom/releases/v0.1.0/plan.md)
- [Backlog](.loom/releases/v0.1.0/backlog.md)

Derived release history is in [CHANGELOG.md](CHANGELOG.md). Each release's notes under `.loom/releases/<version>/release-notes.md` remain the source of truth.

## License

MIT. See [LICENSE](LICENSE).
