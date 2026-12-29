import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ClockSystem } from "../../src/adapters/clock-system.ts";

describe("adapters/clock-system", () => {
  it("returns a parseable ISO-8601 UTC timestamp close to now", () => {
    const before = Date.now();
    const value = new ClockSystem().now();
    const after = Date.now();
    assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const parsed = Date.parse(value);
    assert.equal(Number.isNaN(parsed), false);
    assert.ok(parsed >= before && parsed <= after);
  });
});
