# LoomCode

Lean, Agile, gate-enforced AI software development workflow for solo developers, packaged as a Claude Code plugin.

LoomCode pairs AI judgment (skills and an independent read-only reviewer) with a small, deterministic, zero-runtime-dependency enforcement core (hooks, content-hash approvals, SHA-bound verification, pre-push secret scanning, and exact-SHA merge/release automation).

## Prerequisites

- [Node.js](https://nodejs.org/) >= 24 (runs TypeScript directly with native type stripping; no build step)
- [Claude Code](https://code.claude.com/)
- Git
- [GitHub CLI (`gh`)](https://cli.github.com/)

## Installation

### From the marketplace

This repository is both the `loomcode` plugin and its own marketplace:

```bash
/plugin marketplace add silicaloom/loomcode
/plugin install loomcode@loomcode
```

### Local development

Load a working copy directly without publishing:

```bash
claude --plugin-dir .
```

When self-hosting LoomCode (developing LoomCode with its own hooks active), point `--plugin-dir` at a separate stable checkout outside the development working copy so `${CLAUDE_PLUGIN_ROOT}` stays protected and live hooks remain stable during edits.

## Command Overview (v0.1.0 Roadmap)

| Command             | Purpose                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| `/loomcode:init`    | Initialize `loomcode.config.json`, `.loomcode/`, and stack-appropriate check commands                |
| `/loomcode:plan`    | Draft requirements, thin architecture, and a vertical backlog starting with a Walking Skeleton       |
| `/loomcode:approve` | Developer-only content-hash approval of planning docs and config                                     |
| `/loomcode:story`   | Run the next backlog story on a `task/*` branch with TDD, verification, review, and exact merge      |
| `/loomcode:release` | Developer-only release automation: changelog, version bump, merge to `main`, tag, and branch cleanup |

> **Status:** Story 1 (Walking Skeleton) provides the loadable plugin/marketplace manifests, repository docs, license, dev toolchain, layer boundary checks, and the fail-closed `PreToolUse` guard protecting `main`. Story 2 adds `/loomcode:init` (project config, `.loomcode/` layout, idempotent `.gitignore`) via `src/cli.ts`. Remaining commands are delivered in subsequent stories listed in `docs/backlog.md`.

## Development

```bash
npm install
npm run verify
```

## Documentation

- [Project Idea](docs/idea.md)
- [Requirements](docs/requirements.md)
- [Thin Architecture](docs/architecture.md)
- [v0.1.0 Backlog](docs/backlog.md)
- Module design notes live under `docs/design/` (see [docs/design/guard.md](docs/design/guard.md)).

## License

MIT — see [LICENSE](LICENSE).
