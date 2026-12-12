import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const SKILL_PATH = new URL(
  "../../skills/design-principles/SKILL.md",
  import.meta.url,
);

describe("design-principles skill content (architecture SS7, DEC-11)", () => {
  it("embeds the initial version 0.1.0 in its content", async () => {
    const content = await readFile(SKILL_PATH, "utf8");
    expect(content).toContain("0.1.0");
  });

  it("covers REQ-2.4 (a): boundary, interface, and dependency-direction checks", async () => {
    const content = await readFile(SKILL_PATH, "utf8");
    expect(content).toMatch(/boundar/i);
    expect(content).toMatch(/interface/i);
    expect(content).toMatch(/dependenc/i);
  });

  it("covers REQ-2.4 (b): coupling judgment", async () => {
    const content = await readFile(SKILL_PATH, "utf8");
    expect(content).toMatch(/coupling/i);
  });

  it("covers REQ-2.4 (c): cohesion judgment", async () => {
    const content = await readFile(SKILL_PATH, "utf8");
    expect(content).toMatch(/cohesion/i);
  });

  it("covers REQ-2.4 (d): overengineering test citing the justifying requirement", async () => {
    const content = await readFile(SKILL_PATH, "utf8");
    expect(content).toMatch(/overengineering/i);
    expect(content).toMatch(/requirement/i);
  });

  it("covers REQ-2.4 (e): deep-module decomposition checklist", async () => {
    const content = await readFile(SKILL_PATH, "utf8");
    expect(content).toMatch(/deep module/i);
  });

  it("covers REQ-2.4 (e): exception recording limited to boundary adapters", async () => {
    const content = await readFile(SKILL_PATH, "utf8");
    expect(content).toMatch(/exception/i);
    expect(content).toMatch(/boundary adapter/i);
  });
});
