import { describe, expect, it } from "vitest";
import plugin from "../../src/index.js";
import { makeFakeCtx } from "./fake-ctx.js";

describe("plugin entrypoint (composition root)", () => {
  it("defines plugin id loomcode", () => {
    expect(plugin.id).toBe("loomcode");
  });

  it("setup reads the shipped skill as data and registers it with the host", async () => {
    const fake = makeFakeCtx("/some/project");
    await plugin.setup(fake.ctx as never);

    expect(fake.skills).toHaveLength(1);
    expect(fake.skills[0]?.id).toBe("loomcode-design-principles");
    expect(fake.skills[0]?.path).toMatch(
      /skills\/design-principles\/SKILL\.md$/,
    );
    expect(fake.skills[0]?.content).toContain("0.1.0");
    expect(fake.tools.map((t) => t.name)).toContain("status");
  });
});
