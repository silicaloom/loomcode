import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { SKILL_ID, register } from "./host/opencode.js";

/**
 * Composition root (architecture SS3.1): the only module that wires adapters
 * and core services into the host adapter. US-01 wires the state-presence
 * probe and the design-principles skill content (read as data, rule 5);
 * full port adapters arrive with their stories (US-04+).
 */
export default Plugin.define({
  id: "loomcode",
  setup: async (ctx) => {
    const skillPath = fileURLToPath(
      new URL("../skills/design-principles/SKILL.md", import.meta.url),
    );
    const skillContent = await readFile(skillPath, "utf8");
    const statePath = join(
      ctx.location.directory,
      ".loomcode/state/state.json",
    );

    await register(ctx, {
      isInitialized: () => existsSync(statePath),
      skill: {
        id: SKILL_ID,
        name: "LoomCode Design Principles",
        description:
          "Shared author/reviewer rubric: boundaries, coupling/cohesion, overengineering test, deep modules, recorded exceptions (REQ-2.4).",
        path: skillPath,
        content: skillContent,
      },
    });
  },
});
