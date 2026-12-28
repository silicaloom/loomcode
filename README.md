# LoomCode

LoomCode is a Claude Code plugin for solo developers that turns ideas into
verified software releases. It pairs AI judgment (planning, just-in-time design,
TDD, independent review) with a small deterministic core: content-hash approval,
SHA-bound verification evidence, pre-push secret scanning, and exact-SHA merge
and release automation. It works with any target project language because the
target repository's own check commands are recorded as opaque shell commands.

## Requirements

- Node.js >= 24 (LoomCode runs TypeScript source directly with native type
  stripping; there is no build step and no runtime dependency install).
- Git and the GitHub CLI (`gh`) for target-project workflows.
- Claude Code >= 2.1.305 for `claude plugin validate --strict --profile directory`.

## Installation

Install from the LoomCode marketplace:

```bash
/plugin marketplace add silicaloom/loomcode
/plugin install loomcode@loomcode
```

For local development, load this working copy directly:

```bash
claude --plugin-dir .
```

## Commands

| Command             | Status             | Purpose                                                                                                                                                                                |
| ------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/loomcode:init`    | Available          | Create `loomcode.config.json` and `.loomcode/`, update `.gitignore` idempotently, and record developer-confirmed project checks (greenfield repositories keep `checks: []`).           |
| `/loomcode:plan`    | Available          | Brainstorm and clarify an idea, ensure the layout is initialized idempotently, and draft `docs/requirements.md`, `docs/architecture.md`, and `docs/backlog.md` without approving them. |
| `/loomcode:approve` | Planned for v0.1.0 | Developer-only: record content-hash approval of the planning docs and config.                                                                                                          |
| `/loomcode:story`   | Planned for v0.1.0 | Start the next backlog story on a `task/*` branch and run the story loop.                                                                                                              |
| `/loomcode:release` | Planned for v0.1.0 | Developer-only: verify all stories merged and release `vX.Y.Z`.                                                                                                                        |

## Development

```bash
npm install
npm run verify
```

`npm run verify` runs type checking, linting, formatting check, unit and
end-to-end tests, coverage, and plugin validation
(`claude plugin validate --strict --profile directory .`). See
`.claude/CLAUDE.md` for repository layout and conventions.

## License

[MIT](LICENSE)
