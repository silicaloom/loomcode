import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compareVersionTags,
  findActiveReleaseBranch,
  highestVersionTag,
  isVersionTag,
  parseReleaseBranch,
  parseVersionTag,
  releaseBranchFor,
  validateNextVersion,
} from "../../src/core/version.ts";

describe("core/version", () => {
  it("parses strict vX.Y.Z tags", () => {
    assert.deepEqual(parseVersionTag("v1.2.3"), { major: 1, minor: 2, patch: 3 });
    assert.deepEqual(parseVersionTag("v0.0.0"), { major: 0, minor: 0, patch: 0 });
    for (const invalid of [
      "1.2.3",
      "v1.2",
      "v1.2.3-beta",
      "v1.2.3.4",
      "V1.2.3",
      "v01.2.3",
      "v1.02.3",
      "v1.2.03",
      "v-1.2.3",
      "v1.x.3",
      "v9007199254740992.0.0",
      "",
    ]) {
      assert.equal(parseVersionTag(invalid), null, invalid);
      assert.equal(isVersionTag(invalid), false, invalid);
    }
    assert.equal(isVersionTag("v1.2.3"), true);
  });

  it("compares versions numerically and rejects invalid inputs", () => {
    assert.equal(compareVersionTags("v1.2.3", "v1.2.3"), 0);
    assert.equal(compareVersionTags("v0.10.0", "v0.2.0"), 1);
    assert.equal(compareVersionTags("v1.2.3", "v1.10.0"), -1);
    assert.equal(compareVersionTags("v2.0.0", "v1.99.99"), 1);
    assert.throws(() => compareVersionTags("v1.2", "v1.2.3"), /invalid version tag/i);
  });

  it("selects the highest semver tag and ignores other tags", () => {
    assert.equal(highestVersionTag([]), null);
    assert.equal(highestVersionTag(["latest", "v1.2.3"]), "v1.2.3");
    assert.equal(
      highestVersionTag(["v0.2.0", "v0.10.0", "v0.9.9", "release-candidate"]),
      "v0.10.0",
    );
  });

  it("derives and parses release branches", () => {
    assert.equal(releaseBranchFor("v0.1.0"), "release/v0.1.0");
    assert.throws(() => releaseBranchFor("0.1.0"), /invalid version tag/i);
    assert.equal(parseReleaseBranch("release/v0.1.0"), "v0.1.0");
    assert.equal(parseReleaseBranch("release/v10.20.30"), "v10.20.30");
    assert.equal(parseReleaseBranch("main"), null);
    assert.equal(parseReleaseBranch("task/5-story"), null);
    assert.equal(parseReleaseBranch("release/v0.1"), null);
    assert.equal(parseReleaseBranch("release/v0.1.0-extra"), null);
  });

  it("validates next versions against existing tags", () => {
    assert.deepEqual(validateNextVersion("v0.2.0", []), { ok: true, version: "v0.2.0" });
    assert.deepEqual(validateNextVersion("v0.3.0", ["v0.1.0", "v0.2.0"]), {
      ok: true,
      version: "v0.3.0",
    });
    const invalidFormat = validateNextVersion("0.3.0", ["v0.1.0"]);
    assert.equal(invalidFormat.ok, false);
    assert.match(invalidFormat.ok ? "" : invalidFormat.error, /expected vX\.Y\.Z/i);

    const notGreater = validateNextVersion("v0.2.0", ["v0.1.0", "v0.2.0"]);
    assert.equal(notGreater.ok, false);
    assert.match(notGreater.ok ? "" : notGreater.error, /greater than.*v0\.2\.0/i);

    const lower = validateNextVersion("v0.1.5", ["v0.2.0"]);
    assert.equal(lower.ok, false);
  });

  it("finds a unique active release branch and reports conflicts deterministically", () => {
    assert.deepEqual(findActiveReleaseBranch([]), { ok: true, branch: null });
    assert.deepEqual(findActiveReleaseBranch(["main", "task/1-init", "release/v0.1"]), {
      ok: true,
      branch: null,
    });
    assert.deepEqual(
      findActiveReleaseBranch(["main", "release/v0.1.0", "release/v0.1.0", "task/2-next"]),
      { ok: true, branch: "release/v0.1.0" },
    );
    assert.deepEqual(findActiveReleaseBranch(["release/v0.2.0", "main", "release/v0.1.0"]), {
      ok: false,
      branches: ["release/v0.1.0", "release/v0.2.0"],
      error:
        "Multiple release branches exist (release/v0.1.0, release/v0.2.0); cannot determine the active release branch.",
    });
    assert.deepEqual(
      findActiveReleaseBranch(["release/v0.2.0", "release/v0.1.0"], "active base branch"),
      {
        ok: false,
        branches: ["release/v0.1.0", "release/v0.2.0"],
        error:
          "Multiple release branches exist (release/v0.1.0, release/v0.2.0); cannot determine the active base branch.",
      },
    );
  });
});
