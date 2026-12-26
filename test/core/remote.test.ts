import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isGitHubRemoteUrl } from "../../src/core/remote/index.ts";

describe("isGitHubRemoteUrl", () => {
  const githubUrls = [
    "https://github.com/owner/repo.git",
    "https://github.com/owner/repo",
    "http://github.com/owner/repo.git",
    "git@github.com:owner/repo.git",
    "git@www.github.com:owner/repo.git",
    "git@github.com:/owner/repo.git",
    "git@github.com:owner/repo/",
    "ssh://git@github.com/owner/repo.git",
    "ssh://git@github.com:22/owner/repo.git",
    "ssh://git@ssh.github.com:443/owner/repo.git",
    "git://github.com/owner/repo.git",
    "https://www.github.com/owner/repo.git",
    "https://GitHub.com/owner/repo.git",
    "  https://github.com/owner/repo.git  ",
  ];

  for (const url of githubUrls) {
    it(`recognizes GitHub remote ${url.trim()}`, () => {
      assert.equal(isGitHubRemoteUrl(url), true);
    });
  }

  const nonGithubUrls = [
    "https://gitlab.com/owner/repo.git",
    "git@gitlab.com:owner/repo.git",
    "https://github.example.com/owner/repo.git",
    "https://notgithub.com/owner/repo.git",
    "https://github.com.evil.example/owner/repo.git",
    "https://ssh.github.com/owner/repo.git",
    "https://[invalid",
    "https://github.com\\owner/repo",
    "https://github.com/owner/repo with space",
    "https://github.com/owner/..",
    "git@github.com:",
    "git@github.com::owner/repo",
    "git@github.com:owner/..",
    "git@github.com:owner/repo/extra",
    "https://github.com/",
    "/tmp/local-repo",
    "file:///tmp/local-repo",
    "github.com:owner/repo.git",
    "",
  ];

  for (const url of nonGithubUrls) {
    it(`rejects non-GitHub remote ${JSON.stringify(url)}`, () => {
      assert.equal(isGitHubRemoteUrl(url), false);
    });
  }
});
