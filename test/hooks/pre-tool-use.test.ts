import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { handlePreToolUseRaw } from "../../src/hooks/claude-code/pre-tool-use.ts";
import type { GitPort } from "../../src/ports/git.ts";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const hookScript = path.join(repoRoot, "src/hooks/claude-code/pre-tool-use.ts");

const stubGit: GitPort = {
  async getCurrentBranch() {
    return "task/1-walking-skeleton";
  },
  async findRepositoryRoot() {
    return undefined;
  },
  async getRemoteUrls() {
    return undefined;
  },
};

function runHookProcess(stdin: string): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const res = spawnSync(process.execPath, [hookScript], {
    input: stdin,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: repoRoot },
    timeout: 8000,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function assertDenyOutput(stdout: string): void {
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput?: {
      hookEventName?: string;
      permissionDecision?: string;
      permissionDecisionReason?: string;
    };
  };
  assert.equal(parsed.hookSpecificOutput?.hookEventName, "PreToolUse");
  assert.equal(parsed.hookSpecificOutput?.permissionDecision, "deny");
  assert.equal(
    typeof parsed.hookSpecificOutput?.permissionDecisionReason,
    "string",
  );
  assert.ok(
    (parsed.hookSpecificOutput?.permissionDecisionReason ?? "").length > 0,
  );
}

describe("PreToolUse hook adapter", () => {
  it("denies direct push to main via spawned entrypoint", () => {
    const res = runHookProcess(
      JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: "git push origin main" },
      }),
    );
    assert.equal(res.status, 0);
    assertDenyOutput(res.stdout);
  });

  it("allows ordinary commands and non-main pushes via spawned entrypoint", () => {
    for (const command of [
      "echo hello",
      "git push origin task/1-walking-skeleton",
    ]) {
      const res = runHookProcess(
        JSON.stringify({
          tool_name: "Bash",
          tool_input: { command },
        }),
      );
      assert.equal(res.status, 0);
      assert.equal(res.stdout, "");
    }
  });

  it("allows valid non-Bash tool payloads", () => {
    const res = runHookProcess(
      JSON.stringify({
        tool_name: "Read",
        tool_input: { file_path: "README.md" },
      }),
    );
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "");
  });

  const malformedInputs: readonly { label: string; input: string }[] = [
    { label: "empty stdin", input: "" },
    { label: "invalid JSON", input: "{not json" },
    { label: "JSON primitive", input: '"hi"' },
    { label: "missing tool_name", input: JSON.stringify({ tool_input: {} }) },
    {
      label: "Bash missing tool_input",
      input: JSON.stringify({ tool_name: "Bash" }),
    },
    {
      label: "Bash non-string command",
      input: JSON.stringify({ tool_name: "Bash", tool_input: { command: 42 } }),
    },
  ];

  for (const { label, input } of malformedInputs) {
    it(`fails closed on ${label}`, async () => {
      const inProcess = await handlePreToolUseRaw(input, { git: stubGit });
      assertDenyOutput(inProcess);

      const spawned = runHookProcess(input);
      assert.equal(spawned.status, 0);
      assertDenyOutput(spawned.stdout);
    });
  }

  describe("real git repository integration", () => {
    let tempDir = "";

    before(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "loomcode-guard-test-"));
      execFileSync("git", ["init", "-b", "main"], { cwd: tempDir });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: tempDir });
      execFileSync("git", ["config", "user.email", "test@example.com"], {
        cwd: tempDir,
      });
      fs.writeFileSync(path.join(tempDir, "file.txt"), "hello\n");
      execFileSync("git", ["add", "file.txt"], { cwd: tempDir });
      execFileSync("git", ["commit", "-m", "initial"], { cwd: tempDir });
    });

    after(() => {
      if (tempDir) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("denies branch-dependent mutations on main and allows them on a task branch", () => {
      for (const command of ["git merge other", "git tag v0.1.0", "git push"]) {
        const onMain = runHookProcess(
          JSON.stringify({
            tool_name: "Bash",
            cwd: tempDir,
            tool_input: { command },
          }),
        );
        assert.equal(onMain.status, 0);
        assertDenyOutput(onMain.stdout);
      }

      execFileSync("git", ["checkout", "-b", "task/1-demo"], { cwd: tempDir });

      for (const command of ["git merge other", "git tag v0.1.0", "git push"]) {
        const onTask = runHookProcess(
          JSON.stringify({
            tool_name: "Bash",
            cwd: tempDir,
            tool_input: { command },
          }),
        );
        assert.equal(onTask.status, 0);
        assert.equal(onTask.stdout, "");
      }

      // Detached HEAD must fail closed for branch-dependent mutations.
      execFileSync("git", ["checkout", "--detach"], { cwd: tempDir });
      const onDetached = runHookProcess(
        JSON.stringify({
          tool_name: "Bash",
          cwd: tempDir,
          tool_input: { command: "git merge other" },
        }),
      );
      assert.equal(onDetached.status, 0);
      assertDenyOutput(onDetached.stdout);

      // Non-git directory must also fail closed for branch-dependent mutations.
      const nonGit = runHookProcess(
        JSON.stringify({
          tool_name: "Bash",
          cwd: os.tmpdir(),
          tool_input: { command: "git merge other" },
        }),
      );
      assert.equal(nonGit.status, 0);
      assertDenyOutput(nonGit.stdout);
    });
  });
});
