# <Project> Thin Architecture

This document fixes only hard-to-reverse global constraints: runtime and stack, layered design and breadth-level module skeleton, system boundaries, state location, packaging/distribution, and security rules. Module internals are designed just in time per story in `docs/design/<module>.md`; do not write detailed design or module internals here.

## Runtime and stack

- <Runtime, language, dependency policy, and build/run model.>
- <Constraints and why they are hard to reverse.>

## Layered design and module skeleton

<Layer responsibilities, allowed dependency direction, and top-level modules with their names and boundaries — not their internals.>

| Layer   | Path     | Responsibility   | May depend on          |
| ------- | -------- | ---------------- | ---------------------- |
| <layer> | `<path>` | <responsibility> | <allowed dependencies> |

Top-level modules:

- `<module>` — <responsibility and boundary.>

## System boundaries

- <External systems, integration boundaries, and what belongs to the project versus external tools.>

## State location and layout

- <Tracked state versus local/gitignored runtime state and evidence, including where each lives.>

## Packaging and distribution

- <How the product is built, packaged, installed, and run.>

## Security rules

- <Hard security boundaries, secret handling, and trust rules.>
