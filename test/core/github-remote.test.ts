import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isGitHubRemoteUrl } from "../../src/core/github-remote.ts";

describe("core/github-remote", () => {
  it("accepts common GitHub remote forms", () => {
    const valid = [
      "https://github.com/acme/demo.git",
      "https://github.com/acme/demo",
      "https://github.com/acme/demo/",
      "http://github.com/acme/demo.git",
      "https://www.github.com/acme/demo.git",
      "https://token@github.com/acme/demo.git",
      "https://github.com:443/acme/demo.git",
      "http://github.com:80/acme/demo.git",
      "git@github.com:acme/demo.git",
      "git@github.com:acme/demo",
      "ssh://git@github.com/acme/demo.git",
      "ssh://git@github.com:22/acme/demo.git",
      "https://GITHUB.COM/acme/demo.git",
      "  https://github.com/acme/demo.git  ",
    ];
    for (const url of valid) {
      assert.equal(isGitHubRemoteUrl(url), true, `expected valid: ${url}`);
    }
  });

  it("rejects non-GitHub and malformed remotes", () => {
    const invalid = [
      "",
      "not-a-url",
      "https://gitlab.com/acme/demo.git",
      "git@gitlab.com:acme/demo.git",
      "https://github.com.evil.example/acme/demo.git",
      "https://mygithub.com/acme/demo.git",
      "https://github.com/acme",
      "https://github.com/acme/",
      "https://github.com//demo",
      "https://github.com/acme/demo/extra",
      "git@github.com:acme",
      "git://github.com/acme/demo.git",
      "git://github.com:9418/acme/demo.git",
      "file:///tmp/github.com/acme/demo.git",
    ];
    for (const url of invalid) {
      assert.equal(isGitHubRemoteUrl(url), false, `expected invalid: ${url}`);
    }
  });
});
