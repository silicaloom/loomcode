# Working in the LoomCode repository

LoomCode is a Claude Code plugin that is also its own plugin marketplace. The
plugin source is plain TypeScript under `src/`, run directly by Node.js >= 24
(native type stripping, no build step, no runtime dependencies).

## Layout

- `.claude-plugin/` — plugin and marketplace manifests plus the 512x512 icon.
- `commands/`, `skills/`, `agents/`, `hooks/` — Claude Code extension surfaces.
  Only the surfaces required by the current story exist.
- `src/core/` — pure domain rules (config model, URL/remote checks, hashes,
  approval, approval guard, versions, state derivation, evidence schemas,
  secret scan, PR body rendering, review packet rendering). No I/O and no
  `node:fs`, `node:child_process` or `process` access.
- `src/ports/` — narrow interfaces for external effects (filesystem, Git,
  GitHub, process, clock). Ports may only type-import `src/core/`.
- `src/adapters/` — concrete port implementations (`fs-node`, `git-cli`,
  `gh-cli`, `process-node`, `clock-system`).
- `src/app/` — use cases orchestrating ports and core; plain data in and out.
- `src/cli.ts` — the single CLI entrypoint for agent-invoked plugin commands:
  `node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" <command>`.
- `src/hosts/claude-code/` — Claude Code host-boundary support modules (such
  as idempotent `.claude/settings.json` scaffolding and merging). May depend on
  `ports`, `core`, and Node built-ins; importable only by entrypoints, never by
  `core`, `ports`, `adapters`, or `app`.
- `src/hooks/claude-code/` — Claude Code hook entrypoints invoked by
  `hooks/hooks.json` (the `PreToolUse` path guard and the `SubagentStop` review
  verdict recorder in `subagent-stop.ts`). Entrypoints may import adapters,
  hosts, core, Node built-ins and
  `process`, but not another entrypoint.
- `test/` — unit, integration, end-to-end and architecture tests run with
  `node:test` and `node:assert/strict`.
- `docs/` — planning docs (`requirements.md` and `architecture.md` are
  approval-locked; `backlog.md` is refined via `docs/*` PRs and guarded on
  `task/*` branches) and just-in-time per-module notes in
  `docs/design/<module>.md`.

## Conventions

- TypeScript uses erasable syntax only (`erasableSyntaxOnly`): no enums,
  namespaces, parameter properties or decorators. Relative imports use explicit
  `.ts` extensions.
- Keep production code free of runtime dependencies. Node I/O built-ins and
  `process` belong only to adapters and entrypoints; `src/core` may use only
  pure non-I/O built-ins such as `node:crypto`. Do not assume the target project
  uses Node.js or TypeScript.
- Respect the layer dependency rules in `docs/architecture.md` section 2.1;
  `test/architecture/layers.test.ts` enforces them mechanically.
- Follow YAGNI: add fields, ports and modules only when the current story needs
  them. Record non-obvious decisions in `docs/design/<module>.md`.
- Write code, comments and documentation in English. Update affected docs in
  the same change as the behavior they describe.
- Do not edit the approval-locked planning documents (`docs/requirements.md`,
  `docs/architecture.md`) or `docs/backlog.md` as part of a normal `task/*`
  story; refine `docs/backlog.md` through a `docs/*` PR.

## Verification

Run the full gate on a clean working tree before opening a PR:

```bash
npm run typecheck
npm run lint
npm run format
npm run test
npm run coverage
npm run validate
npm run verify   # runs all of the above
```

`npm run validate` runs `claude plugin validate --strict --profile directory .`.
