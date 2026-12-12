# LoomCode Design Principles

Version: 0.1.0

This skill is the rubric shared by LoomCode authors and reviewers (REQ-2.4,
REQ-2.7). Apply it when proposing an architecture, implementing a task, or
reviewing a change. A finding that cites this skill must name the applied
skill version (the version above) and the checklist item it rests on.

## (a) Boundaries, interfaces, and dependency direction

- Every module has one responsibility, named by its boundary (for example
  host adapter, workflow core, a port, an adapter). A module that serves two
  responsibilities is two modules.
- Dependencies point one way: host adapter → workflow core → ports. Concrete
  adapters implement ports from outside the core; the core imports nothing
  host-, Git-, GitHub-, or filesystem-specific.
- Interfaces are narrow and owned by the consumer side (core owns its ports).
  Flag interfaces that leak implementation details (CLI flags, host types,
  file layouts) across a boundary.
- Check dependency direction in the import graph, not in prose: an import
  from core to a host or adapter module is a blocking finding regardless of
  how small it is.
- New boundaries must be justified by a genuine system edge (host, `git`,
  `gh`, filesystem). Inventing a layer inside one responsibility is
  overengineering (see (d)), not a boundary.

## (b) Coupling

- Prefer low coupling: modules interact through small interfaces and stable
  data, never through shared mutable state, globals, or call-order secrets.
- Flag temporal coupling (must call A before B), hidden coupling (both sides
  silently assuming the same undocumented format or ordering), and
  fan-out/fan-in hotspots where one module changes for every consumer reason.
- A change that forces edits in many modules for one reason is evidence of
  high coupling; name the shared assumption and propose moving it behind one
  interface.

## (c) Cohesion

- Prefer high cohesion: everything inside a module serves its one
  responsibility; everything that changes for the same reason lives together.
- Flag modules that are grab-bags of unrelated operations, and operations
  split across modules that only make sense together.
- Utility junk-drawers (`utils`, `helpers`, `common`) with no boundary are a
  cohesion smell: distribute by responsibility or record an exception (e).

## (d) Overengineering test

- Every abstraction must cite the requirement or story that justifies it.
  "Might need it later" is not a justification.
- Before adding a layer, interface, configuration knob, or generic mechanism,
  ask: what concrete present requirement fails without it? If none, delete it
  or record why it stays.
- Prefer the smallest deep module (see (e)) over several shallow pass-through
  wrappers. A wrapper that only forwards calls adds coupling without hiding
  complexity.
- Reject speculative generality: unused options, extension points with one
  implementation, and parameterized behavior no caller exercises.

## (e) Deep modules and recorded exceptions

Deep-module decomposition checklist:

- The module hides a substantial decision or complexity behind a small
  interface (the gate matrix behind one `decide`, CLI invocation behind two
  or three port operations).
- Callers depend on the interface's contract, not on the module's internals;
  internals can change without caller edits.
- The interface is easier to use correctly than incorrectly: refusals are
  typed errors, defaults are safe, and misuse is hard to express.
- Depth is real: removing the module would spread its complexity across
  callers. If callers would not notice its absence, it is shallow — merge it.

Exception recording (REQ-2.4e): when a principle above is deliberately not
followed, record the exception in the architecture or PR evidence with all
of:

1. the principle and checklist item being excepted;
2. the reason this case cannot follow it;
3. why the case is a boundary adapter (the only accepted category) or what
   requirement forces it;
4. the blast radius if the exception turns out wrong.

Unexplained exceptions are findings, not style choices.

## Using this rubric

- Authors: run (a)–(e) over your own change before opening the PR and note
  the result in the PR evidence.
- Reviewers: every design finding cites the checklist item and this skill's
  version. Gate-checked items (import/dependency rules) fail verification
  automatically; judgment items (coupling, cohesion, depth) are decided here,
  in review — never waived silently.
