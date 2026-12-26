# CLAUDE.md

Guidance for AI agents working in the LoomCode repository.

## Overview

LoomCode is a Claude Code plugin and self-hosted marketplace written in TypeScript for Node.js >= 24 with **zero runtime dependencies** and **no build step** (native type stripping runs `.ts` files directly).

## Repository Layout

```
.claude/
  CLAUDE.md              agent instructions for working in this repository
.claude-plugin/
  plugin.json            plugin manifest
  marketplace.json       marketplace manifest (repository is the marketplace)
  icon.png               512x512 plugin directory icon
hooks/
  hooks.json             Claude Code hook registrations
commands/
  init.md                /loomcode:init command instructions
src/
  cli.ts                 single CLI entrypoint for agent-invoked commands
  core/                  pure domain rules (no I/O, no process reads)
  ports/                 narrow interfaces (core types only)
  adapters/              concrete implementations (git CLI, etc.)
  app/                   use cases orchestrating ports and core
  hooks/claude-code/     Claude Code hook entrypoint adapters
test/
  architecture/          AST-based layer & dependency boundary enforcement
  core/                  pure core unit tests
  app/                   use case tests with in-memory fakes
  hooks/                 hook adapter & spawned entrypoint integration tests
docs/
  idea.md                project vision and scope
  requirements.md        approved v0.1.0 requirements (approval-locked)
  architecture.md        approved thin architecture (approval-locked)
  backlog.md             approved vertical story backlog (approval-locked)
  design/<module>.md     per-module just-in-time design decisions
```

## Layered Architecture Rules

Dependencies point inward only (mechanically enforced by `test/architecture/layers.test.ts`):

- `src/core/`: imports only from `src/core/` and pure non-I/O Node built-ins (`node:crypto`). No `node:fs`, `node:child_process`, `node:process`, or global `process` reads.
- `src/ports/`: imports only types (`import type` / `export type`) from `src/core/` and `src/ports/`. No runtime imports or `node:*` imports.
- `src/adapters/`: may import `adapters`, `ports`, `core`, and `node:*`. No `app` or entrypoints.
- `src/app/`: may import `app`, `ports`, `core`, and pure non-I/O built-ins (`node:crypto`, `node:path`). No `adapters`, entrypoints, I/O built-ins, or global `process` reads.
- Entrypoints (`src/cli.ts`, `src/hooks/claude-code/`): may import `entrypoint`, `app`, `adapters`, `ports`, `core`, and `node:*`. Only entrypoints touch stdio, argv, env, and exit codes.
- Claude Code specifics (`PreToolUse`, `hookSpecificOutput`, `Bash`, `${CLAUDE_PLUGIN_ROOT}`) live only in `src/hooks/claude-code/`, `hooks/hooks.json`, `.claude-plugin/`, `commands/`, `skills/`, and `agents/`.

## Conventions

- **Runtime constraints:** Node.js >= 24, `erasableSyntaxOnly` (no enums, namespaces, parameter properties, or decorators), `verbatimModuleSyntax`, explicit `.ts` extensions on relative imports, and zero third-party runtime dependencies.
- **Documentation:** Two-level docs only (`docs/architecture.md` plus `docs/design/<module>.md`). Code, comments, and docs are in English.
- **Do not reformat or casually edit** approved planning docs (`docs/requirements.md`, `docs/architecture.md`, `docs/backlog.md`, `docs/idea.md`).
- **TDD workflow:** For `behavior` stories, write and run failing tests before implementation, implement the simplest passing solution (strict YAGNI), refactor while green, and run `npm run verify` before opening a PR.
- **Branches & self-hosting:** Stories run serially in the main working copy on `task/<id>-<slug>` branches targeting `release/vX.Y.Z` (requiring a clean working tree). When self-hosting LoomCode itself, load the live plugin from a separate stable checkout (`claude --plugin-dir <stable-copy>`) rather than `.` so `${CLAUDE_PLUGIN_ROOT}` stays protected and live hooks remain stable during edits.
- **Fail closed:** Hook errors, malformed inputs, and failed required Git queries must deny actions instead of silently allowing them.

## Verification Commands

- `npm run typecheck` — `tsc --noEmit`
- `npm run lint` — `eslint --max-warnings 0 .`
- `npm run format` — `prettier --check .`
- `npm run format:write` — `prettier --write .`
- `npm run test` — `node --test "test/**/*.test.ts"`
- `npm run coverage` — `node --test --experimental-test-coverage` with >= 90% line/function and >= 80% branch thresholds on `src/`
- `npm run validate:plugin` — `claude plugin validate --strict --profile directory .`
- `npm run verify` — runs all of the above in sequence
