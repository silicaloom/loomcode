import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guardToolCall } from "../../src/app/guard/index.ts";
import type { GitPort } from "../../src/ports/git.ts";

function fakeGit(impl: (cwd: string) => Promise<string | undefined>): {
  git: GitPort;
  calls: string[];
} {
  const calls: string[] = [];
  return {
    calls,
    git: {
      async getCurrentBranch(cwd: string): Promise<string | undefined> {
        calls.push(cwd);
        return impl(cwd);
      },
      async findRepositoryRoot(): Promise<string | undefined> {
        return undefined;
      },
      async getRemoteUrls(): Promise<string[] | undefined> {
        return undefined;
      },
    },
  };
}

describe("guardToolCall", () => {
  it("does not query git for ordinary commands or explicit-target pushes", async () => {
    const { git, calls } = fakeGit(async () => "main");

    for (const command of [
      "ls -la",
      "git push origin main",
      "git push origin task/1-foo",
    ]) {
      const result = await guardToolCall(
        { kind: "shell", command, cwd: "/tmp/repo" },
        { git },
      );
      if (command.includes("main")) {
        assert.equal(result.decision, "deny");
      } else {
        assert.equal(result.decision, "allow");
      }
    }

    assert.equal(calls.length, 0);
  });

  it("queries git for branch-dependent commands and denies on main", async () => {
    const { git, calls } = fakeGit(async () => "main");

    for (const command of ["git merge feat", "git push", "git tag v0.1.0"]) {
      const result = await guardToolCall(
        { kind: "shell", command, cwd: "/tmp/repo" },
        { git },
      );
      assert.equal(result.decision, "deny");
      assert.ok(result.reason.length > 0);
    }

    assert.deepEqual(calls, ["/tmp/repo", "/tmp/repo", "/tmp/repo"]);
  });

  it("allows branch-dependent commands when git reports a non-main branch", async () => {
    const { git, calls } = fakeGit(async () => "task/1-walking-skeleton");

    for (const command of ["git merge feat", "git push", "git tag v0.1.0"]) {
      const result = await guardToolCall(
        { kind: "shell", command, cwd: "/tmp/repo" },
        { git },
      );
      assert.equal(result.decision, "allow");
    }

    assert.equal(calls.length, 3);
  });

  it("fails closed when cwd is missing, branch is undefined, or git throws", async () => {
    const noCwd = fakeGit(async () => "task/1-foo");
    const missingCwdRes = await guardToolCall(
      { kind: "shell", command: "git merge feat" },
      { git: noCwd.git },
    );
    assert.equal(missingCwdRes.decision, "deny");
    assert.equal(noCwd.calls.length, 0);

    const detached = fakeGit(async () => undefined);
    const detachedRes = await guardToolCall(
      { kind: "shell", command: "git push", cwd: "/tmp/repo" },
      { git: detached.git },
    );
    assert.equal(detachedRes.decision, "deny");

    const failing = fakeGit(async () => {
      throw new Error("git exited 128");
    });
    const failingRes = await guardToolCall(
      { kind: "shell", command: "git tag v0.1.0", cwd: "/tmp/repo" },
      { git: failing.git },
    );
    assert.equal(failingRes.decision, "deny");
    assert.ok(failingRes.reason.length > 0);
  });
});
