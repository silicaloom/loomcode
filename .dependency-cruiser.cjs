/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "core-no-host-or-adapter",
      comment:
        "Architecture SS3.1 rule 1: core/** must not import @opencode/plugin or any adapter.",
      severity: "error",
      from: { path: "^src/core/" },
      to: { path: "(@opencode/plugin|src/(host|adapters)/)" },
    },
    {
      name: "core-no-node-core",
      comment:
        "Architecture SS3.1 rule 1: core/** must not import node:child_process (core imports no node core modules; it performs no IO itself).",
      severity: "error",
      from: { path: "^src/core/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "adapters-no-each-other",
      comment:
        "Architecture SS3.1 rule 2: adapters/** must not import each other; they may import ports/**.",
      severity: "error",
      from: { path: "^src/adapters/" },
      to: { path: "^src/adapters/" },
    },
    {
      name: "host-no-adapters",
      comment:
        "Architecture SS3.1 rule 3: host/** must not import adapters/** directly; composition is src/index.ts only.",
      severity: "error",
      from: { path: "^src/host/" },
      to: { path: "^src/adapters/" },
    },
    {
      name: "no-circular",
      comment: "Architecture SS3.1 rule 4: no circular dependencies anywhere.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-src-to-skills-imports",
      comment:
        "Architecture SS3.1 rule 5: skills/** is content only; no TypeScript imports from src/** into skills/** (the composition root reads skill files as data).",
      severity: "error",
      from: { path: "^src/" },
      to: { path: "^skills/" },
    },
    {
      name: "no-skills-to-src-imports",
      comment:
        "Architecture SS3.1 rule 5 (reverse direction): skills/** must not import src/** either.",
      severity: "error",
      from: { path: "^skills/" },
      to: { path: "^src/" },
    },
    {
      name: "core-lower-no-workflow",
      comment:
        "Architecture SS3.1 rule 6: core/review-loop, core/verify, and core/state must not import core/workflow.",
      severity: "error",
      from: { path: "^src/core/(review-loop|verify|state)" },
      to: { path: "^src/core/workflow" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // Include type-only dependencies in the graph so `import type` edges are
    // rule-checked too (SS3.1 bans the import, not just value edges).
    tsPreCompilationDeps: true,
  },
};
