import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isReleaseVersion } from "../../src/core/version/index.ts";

describe("isReleaseVersion", () => {
  const validVersions = ["v0.1.0", "v1.2.3", "v10.20.30"];

  for (const version of validVersions) {
    it(`accepts release version ${version}`, () => {
      assert.equal(isReleaseVersion(version), true);
    });
  }

  const invalidVersions = [
    "",
    "0.1.0",
    "v1.2",
    "v1.2.3.4",
    "v01.2.3",
    "v1.2.3-rc.1",
    "V1.2.3",
  ];

  for (const version of invalidVersions) {
    it(`rejects ${JSON.stringify(version)}`, () => {
      assert.equal(isReleaseVersion(version), false);
    });
  }
});
