# loomcode

`loom` is a harness-agnostic workflow plugin for coding agents that keeps the
human in charge of *what* gets built and makes automated tests the proof that
it was built. The human approves the requirements, the design, and the
delivery; agents draft the documents, write failing tests before code, and
implement each slice with an independent read-only review before merge. v1
ships the pi integration and reports what every step cost in tokens (input,
output, cache read, and cache write kept apart).

- What it must do: [docs/requirements.md](docs/requirements.md)
- How it is built: [docs/architecture.md](docs/architecture.md)
- The harness seam: [docs/protocol.md](docs/protocol.md)
- Decisions that are costly to reverse: [docs/adr/](docs/adr/)
- What is left to build: [docs/backlog.md](docs/backlog.md)

## Development

All checks run offline with zero model calls. The core uses only the Python
3 standard library; `pytest`, `pytest-cov`, and `ruff` are development-only
tooling, and the pi adapter tests run under `node --test`:

```sh
uv venv .venv
uv pip install --python .venv/bin/python -r requirements-dev.txt
make check
make e2e
```

## Self-hosting

This repository runs its own workflow. `.loom` holds the project settings and
`.pi/settings.json` loads the adapter from the working tree (`../adapters/pi`,
relative to `.pi/`) once pi trusts the project, so `/loom:status` and the
`input`/`tool_call` hooks are active here without reinstalling the package. Hooks
in any directory without a `.loom` marker return `allow` immediately, keeping
the package inert in repositories that have not adopted `loom`.

