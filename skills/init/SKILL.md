---
name: init
description: Initialize the LoomCode layout in a target repository and record developer-confirmed project checks when a toolchain exists.
---

Shared initialization procedure used by `/loomcode:init` and reused by `/loomcode:plan` when the LoomCode layout is missing.

Work from the target project. LoomCode resolves the repository root through Git.

1. Inspect the repository before proposing checks: manifests (`Cargo.toml`, `Package.swift`, `pyproject.toml`, `go.mod`, `package.json`, etc.), task runners, CI workflows, and source layout. Never assume Node.js, TypeScript, or any particular framework (there is no built-in language recipe table); derive commands from the repository itself.
2. If the repository contains runnable code or an existing toolchain, propose concrete check commands for developer confirmation:
   - at minimum one `test` check, plus matching `lint`, `format`, and `typecheck` checks, and `coverage` when appropriate using the configured `coverageTarget` (default 90);
   - give one recommendation per check and wait for explicit developer confirmation before recording anything;
   - only propose commands that are real for this repository (present in manifests, task runners, or CI); never invent or guess non-working commands; each command must exit non-zero on failure.
3. If the repository is empty or greenfield (for example only an idea or planning docs, with no manifests or runnable code), do not fabricate or record commands; run the CLI without `--check` so `loomcode.config.json` keeps `checks: []`.
4. Record only developer-confirmed checks through the CLI:

```bash
node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" init \
  --check "test:test=cargo test" \
  --check "lint:clippy=cargo clippy --all-targets -- -D warnings"
```

- `--check` is repeatable and uses the format `<kind>:<name>=<shell command>`.
- Kinds are `test`, `lint`, `format`, `typecheck`, and `coverage`; names must be unique and at least one `test` check is required whenever checks are recorded.
- Quote each value so spaces and shell syntax in the command stay intact; the command is recorded verbatim.
- When re-running init on an existing config whose `checks` is already non-empty, do not pass `--check`; the CLI refuses to replace existing checks. When `checks` is empty and the repository has a toolchain, propose checks for confirmation and re-run with `--check` to populate them; other settings and evidence are preserved.
- Init is idempotent: preserve existing `loomcode.config.json`, checks, `.gitignore`, and `.loomcode/` evidence rather than overwriting them. `/loomcode:init` remains available as a standalone command; `/loomcode:plan` runs this same procedure only when `loomcode.config.json` is missing.
- Init also idempotently creates or merges a tracked `.claude/settings.json` with four default `permissions.ask` rules: `Bash(node *src/cli.ts*approve*)`, `Bash(node *src/cli.ts*release*)`, `Bash(git push*)`, and `Bash(gh pr merge*)`. Re-running preserves existing fields and rules and appends only missing `permissions.ask` entries (deduplicated); invalid JSON or schema shapes, symlinked or non-regular settings files, and symlinked or non-directory `.claude/` entries fail closed without overwriting it.
- When `--check` runs during an active story on a `task/*` branch (greenfield Walking Skeleton check provisioning), the CLI skips modifying `.claude/settings.json` so it does not trigger the `task/*` protected-path diff guard.
- If the command exits non-zero, show the error and stop.
- Do not edit or write `loomcode.config.json`, `.gitignore`, `.loomcode/`, or `.claude/settings.json` yourself; the CLI owns the layout, including the default-on `secretScan` setting and Claude settings scaffolding.
- Report the created/updated/preserved status for `.claude/settings.json`, the created/preserved/updated layout, and recorded checks from the command output to the developer.
