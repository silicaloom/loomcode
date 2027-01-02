import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { evaluatePreToolUse } from "../../src/core/approval-guard.ts";
import { initGitRepo, makeTempDir, removeTempDir, runProcessWithInput } from "../helpers/temp.ts";

const repoRoot = resolve(import.meta.dirname, "../..");
const hookPath = join(repoRoot, "src/hooks/claude-code/pre-tool-use.ts");

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir));
});

function runHook(cwd: string, input: string, env?: NodeJS.ProcessEnv) {
  return runProcessWithInput(process.execPath, [hookPath], cwd, input, env);
}

describe("PreToolUse path guard", () => {
  it("denies writes to the approval file and .loomcode at the repository root", () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["Write", { file_path: "/repo/loomcode.approvals.json" }],
      ["Edit", { file_path: "/repo/.loomcode/state.json" }],
      ["MultiEdit", { file_path: "/repo/.loomcode/evidence/1/verification.json" }],
      ["NotebookEdit", { notebook_path: "/repo/.loomcode/notebook.ipynb" }],
      ["Write", { file_path: "/repo/sub/../.loomcode/state.json" }],
    ];
    for (const [tool, toolInput] of cases) {
      const decision = evaluatePreToolUse(tool, toolInput, "/repo");
      assert.notEqual(decision, null, `expected denial for ${tool}`);
      assert.equal(decision?.decision, "deny");
      assert.match(decision?.reason ?? "", /loomcode\.approvals\.json|\.loomcode/);
    }
  });

  it("allows ordinary files, nested lookalikes, non-write tools, and missing paths", () => {
    const allowed: Array<[string, unknown]> = [
      ["Write", { file_path: "/repo/docs/design/approval.md" }],
      ["Edit", { file_path: "/repo/loomcode.config.json" }],
      ["Write", { file_path: "/repo/.loomcode-notes/scratch.txt" }],
      ["Write", { file_path: "/repo/other/loomcode.approvals.json" }],
      ["Write", { file_path: "/repo/other/.loomcode/state.json" }],
      ["Write", { file_path: "/outside/.loomcode/state.json" }],
      ["Bash", { command: "echo hi > .loomcode/state.json" }],
      ["Read", { file_path: "/repo/loomcode.approvals.json" }],
      ["Write", {}],
      ["Write", null],
    ];
    for (const [tool, toolInput] of allowed) {
      assert.equal(
        evaluatePreToolUse(tool, toolInput, "/repo"),
        null,
        `expected allow for ${tool} ${JSON.stringify(toolInput)}`,
      );
    }
  });

  it("normalizes relative separators and path traversal", () => {
    assert.notEqual(
      evaluatePreToolUse("Write", { file_path: "sub\\..\\.loomcode\\x" }, "/repo"),
      null,
    );
    assert.equal(evaluatePreToolUse("Write", { file_path: "docs\\design.md" }, "/repo"), null);
  });

  it("denies case variants and includes every path field", () => {
    for (const filePath of [
      "/repo/.LOOMCODE/state.json",
      "/repo/LoomCode.Approvals.json",
      "/repo/.LoomCode/evidence/1/verification.json",
    ]) {
      assert.notEqual(
        evaluatePreToolUse("Write", { file_path: filePath }, "/repo"),
        null,
        filePath,
      );
    }
    assert.notEqual(
      evaluatePreToolUse(
        "Write",
        {
          file_path: "/repo/docs/design.md",
          notebook_path: "/repo/.loomcode/hidden.ipynb",
        },
        "/repo",
      ),
      null,
    );
  });

  it("denies writes to repository-root Claude settings files", () => {
    const denied: Array<[string, Record<string, unknown>]> = [
      ["Write", { file_path: "/repo/.claude/settings.json" }],
      ["Edit", { file_path: "/repo/.claude/settings.local.json" }],
      ["MultiEdit", { file_path: "/repo/.claude/settings.json" }],
      ["NotebookEdit", { notebook_path: "/repo/.claude/settings.local.json" }],
      ["Write", { file_path: "/repo/sub/../.claude/settings.json" }],
      ["Write", { file_path: "/repo/.CLAUDE/Settings.json" }],
      ["Write", { file_path: "/repo/.claude/SETTINGS.LOCAL.JSON" }],
    ];
    for (const [tool, toolInput] of denied) {
      const decision = evaluatePreToolUse(tool, toolInput, "/repo");
      assert.notEqual(decision, null, `expected denial for ${tool} ${JSON.stringify(toolInput)}`);
      assert.equal(decision?.decision, "deny");
      assert.match(decision?.reason ?? "", /\.claude\/settings\.json/);
      assert.match(decision?.reason ?? "", /\.claude\/settings\.local\.json/);
    }
    assert.notEqual(
      evaluatePreToolUse(
        "Write",
        { file_path: "../.claude/settings.json" },
        { cwd: "/repo/docs", repoRoot: "/repo" },
      ),
      null,
    );
    assert.equal(
      evaluatePreToolUse(
        "Write",
        { file_path: "C:\\Repo\\.claude\\settings.json" },
        { cwd: "C:\\Repo", repoRoot: "C:\\Repo" },
      )?.decision,
      "deny",
    );
  });

  it("still allows other Claude files and nested settings lookalikes", () => {
    const allowed: Array<Record<string, unknown>> = [
      { file_path: "/repo/.claude/CLAUDE.md" },
      { file_path: "/repo/.claude/other.json" },
      { file_path: "/repo/.claude/settings.json.bak" },
      { file_path: "/repo/sub/.claude/settings.json" },
      { file_path: "/repo/other/.claude/settings.local.json" },
      { file_path: "/outside/.claude/settings.json" },
    ];
    for (const toolInput of allowed) {
      assert.equal(
        evaluatePreToolUse("Write", toolInput, "/repo"),
        null,
        JSON.stringify(toolInput),
      );
    }
  });

  it("resolves relative paths against the payload cwd", () => {
    const context = { cwd: "/repo/docs", repoRoot: "/repo" };
    assert.notEqual(
      evaluatePreToolUse("Write", { file_path: "../loomcode.approvals.json" }, context),
      null,
    );
    assert.notEqual(
      evaluatePreToolUse("Write", { file_path: "../.loomcode/state.json" }, context),
      null,
    );
    assert.equal(evaluatePreToolUse("Write", { file_path: "../docs/design.md" }, context), null);
  });

  it("handles Windows drive, drive-relative, UNC, and long-path forms", () => {
    const windowsContext = { cwd: "C:\\Repo", repoRoot: "C:\\Repo" };
    for (const filePath of [
      "C:\\Repo\\.loomcode\\state.json",
      "C:/Repo/LoomCode.Approvals.json",
      "C:.loomcode\\x",
      "\\\\?\\C:\\Repo\\.loomcode\\x",
      "\\Repo\\.loomcode\\x",
      "C:\\Repo\\loomcode.approvals.json.",
      "C:\\Repo\\loomcode.approvals.json ",
      "C:\\Repo\\.loomcode.\\state.json",
      "C:\\Repo\\loomcode.approvals.json::$DATA",
    ]) {
      assert.equal(
        evaluatePreToolUse("Write", { file_path: filePath }, windowsContext)?.decision,
        "deny",
        filePath,
      );
    }
    assert.equal(
      evaluatePreToolUse(
        "Write",
        { file_path: "\\\\?\\UNC\\server\\share\\repo\\.loomcode\\x" },
        { cwd: "\\\\server\\share\\repo", repoRoot: "\\\\server\\share\\repo" },
      )?.decision,
      "deny",
    );
  });
});

describe("PreToolUse hook entrypoint", () => {
  it("denies a protected Write with structured JSON and exit 0", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const target = join(dir, ".loomcode", "state.json");
    const payload = {
      hook_event_name: "PreToolUse",
      cwd: dir,
      tool_name: "Write",
      tool_input: { file_path: target, content: "{}" },
    };
    const result = await runHook(dir, JSON.stringify(payload));
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    const output = JSON.parse(result.stdout) as {
      hookSpecificOutput: {
        hookEventName: string;
        permissionDecision: string;
        permissionDecisionReason: string;
      };
    };
    assert.equal(output.hookSpecificOutput.hookEventName, "PreToolUse");
    assert.equal(output.hookSpecificOutput.permissionDecision, "deny");
    assert.match(output.hookSpecificOutput.permissionDecisionReason, /LoomCode protects/);
  });

  it("resolves the repository root from a nested payload cwd", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const nested = join(dir, "packages", "app");
    await mkdir(nested, { recursive: true });
    const payload = {
      cwd: nested,
      tool_name: "Edit",
      tool_input: { file_path: join(dir, "loomcode.approvals.json") },
    };
    const result = await runHook(dir, JSON.stringify(payload));
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"permissionDecision":"deny"/);
  });

  it("denies case variants and nested relative paths in the hook", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const nested = join(dir, "docs");
    await mkdir(nested, { recursive: true });
    for (const payload of [
      {
        cwd: dir,
        tool_name: "Write",
        tool_input: { file_path: join(dir, ".LoOmCoDe", "state.json") },
      },
      {
        cwd: dir,
        tool_name: "Write",
        tool_input: { file_path: join(dir, "LOOMCODE.APPROVALS.JSON") },
      },
      {
        cwd: nested,
        tool_name: "Write",
        tool_input: { file_path: "../loomcode.approvals.json" },
      },
    ]) {
      const result = await runHook(dir, JSON.stringify(payload));
      assert.equal(result.code, 0);
      assert.match(result.stdout, /"permissionDecision":"deny"/, JSON.stringify(payload));
    }
  });

  it("denies writes to Claude settings files through the hook", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    await mkdir(join(dir, ".claude"));
    for (const relative of [".claude/settings.json", ".claude/settings.local.json"]) {
      const result = await runHook(
        dir,
        JSON.stringify({
          cwd: dir,
          tool_name: "Write",
          tool_input: { file_path: join(dir, relative), content: "{}" },
        }),
      );
      assert.equal(result.code, 0);
      assert.match(result.stdout, /"permissionDecision":"deny"/, relative);
    }
  });

  it(
    "denies writes through symlink aliases of Claude settings files",
    { skip: process.platform === "win32" },
    async () => {
      const dir = await makeTempDir();
      dirs.push(dir);
      await initGitRepo(dir);
      await mkdir(join(dir, ".claude"));
      await writeFile(join(dir, ".claude", "settings.json"), "{}\n");
      const alias = join(dir, "settings-alias.json");
      await symlink(join(dir, ".claude", "settings.json"), alias);
      const result = await runHook(
        dir,
        JSON.stringify({
          cwd: dir,
          tool_name: "Edit",
          tool_input: { file_path: alias },
        }),
      );
      assert.equal(result.code, 0);
      assert.match(result.stdout, /"permissionDecision":"deny"/);
    },
  );

  it(
    "denies writes through symlinked workspace and repository directory aliases",
    { skip: process.platform === "win32" },
    async () => {
      const parent = await makeTempDir();
      dirs.push(parent);
      const repo = join(parent, "repo");
      await mkdir(repo);
      await initGitRepo(repo);
      const alias = join(parent, "alias");
      await symlink(repo, alias);
      const viaAlias = await runHook(
        alias,
        JSON.stringify({
          cwd: alias,
          tool_name: "Write",
          tool_input: { file_path: join(alias, ".loomcode", "state.json") },
        }),
      );
      assert.equal(viaAlias.code, 0);
      assert.match(viaAlias.stdout, /"permissionDecision":"deny"/);

      await mkdir(join(repo, ".loomcode"));
      const innerAlias = join(repo, "alias-to-state");
      await symlink(join(repo, ".loomcode"), innerAlias);
      const viaInner = await runHook(
        repo,
        JSON.stringify({
          cwd: repo,
          tool_name: "Write",
          tool_input: { file_path: join(innerAlias, "state.json") },
        }),
      );
      assert.equal(viaInner.code, 0);
      assert.match(viaInner.stdout, /"permissionDecision":"deny"/);

      await writeFile(join(repo, "loomcode.approvals.json"), "{}\n");
      const fileAlias = join(repo, "approval-link.json");
      await symlink(join(repo, "loomcode.approvals.json"), fileAlias);
      const viaFileAlias = await runHook(
        repo,
        JSON.stringify({
          cwd: repo,
          tool_name: "Edit",
          tool_input: { file_path: fileAlias },
        }),
      );
      assert.equal(viaFileAlias.code, 0);
      assert.match(viaFileAlias.stdout, /"permissionDecision":"deny"/);
    },
  );

  it(
    "denies writes through dangling final-component symlinks",
    { skip: process.platform === "win32" },
    async () => {
      const dir = await makeTempDir();
      dirs.push(dir);
      await initGitRepo(dir);
      await mkdir(join(dir, ".loomcode"));
      const stateLink = join(dir, "state-link.json");
      await symlink(join(dir, ".loomcode", "state.json"), stateLink);
      const approvalLink = join(dir, "approval-link.json");
      await symlink(join(dir, "loomcode.approvals.json"), approvalLink);
      for (const filePath of [stateLink, approvalLink]) {
        const result = await runHook(
          dir,
          JSON.stringify({
            cwd: dir,
            tool_name: "Write",
            tool_input: { file_path: filePath, content: "{}" },
          }),
        );
        assert.equal(result.code, 0);
        assert.match(result.stdout, /"permissionDecision":"deny"/, filePath);
      }
    },
  );

  it(
    "expands dangling intermediate directory symlinks and fails closed on symlink cycles",
    { skip: process.platform === "win32" },
    async () => {
      const dir = await makeTempDir();
      dirs.push(dir);
      await initGitRepo(dir);
      const protectedLink = join(dir, "link-protected");
      await symlink(join(dir, ".loomcode", "nonexistent"), protectedLink);
      const denied = await runHook(
        dir,
        JSON.stringify({
          cwd: dir,
          tool_name: "Write",
          tool_input: { file_path: join(protectedLink, "evidence.json"), content: "{}" },
        }),
      );
      assert.equal(denied.code, 0);
      assert.match(denied.stdout, /"permissionDecision":"deny"/);

      const safeLink = join(dir, "link-docs");
      await symlink(join(dir, "docs", "nonexistent"), safeLink);
      const allowed = await runHook(
        dir,
        JSON.stringify({
          cwd: dir,
          tool_name: "Write",
          tool_input: { file_path: join(safeLink, "note.md"), content: "# ok" },
        }),
      );
      assert.equal(allowed.code, 0);
      assert.equal(allowed.stdout, "");

      const loopA = join(dir, "loop-a");
      const loopB = join(dir, "loop-b");
      await symlink(loopB, loopA);
      await symlink(loopA, loopB);
      for (const filePath of [join(loopA, "file.txt"), loopA]) {
        const cycled = await runHook(
          dir,
          JSON.stringify({
            cwd: dir,
            tool_name: "Write",
            tool_input: { file_path: filePath, content: "{}" },
          }),
        );
        assert.equal(cycled.code, 0);
        assert.match(cycled.stdout, /"permissionDecision":"deny"/, filePath);
      }
    },
  );

  it("protects nested repositories when the payload cwd is inside another Git repository", async () => {
    const outer = await makeTempDir();
    dirs.push(outer);
    await initGitRepo(outer);
    const inner = join(outer, "inner");
    await mkdir(inner);
    await initGitRepo(inner);
    const payload = {
      cwd: outer,
      tool_name: "Write",
      tool_input: { file_path: join(inner, "loomcode.approvals.json"), content: "{}" },
    };
    const result = await runHook(outer, JSON.stringify(payload));
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"permissionDecision":"deny"/);
  });

  it("emits no decision for allowed writes, non-write tools, and malformed input", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const allowed = JSON.stringify({
      cwd: dir,
      tool_name: "Write",
      tool_input: { file_path: join(dir, "docs", "design.md") },
    });
    for (const input of [
      allowed,
      JSON.stringify({ cwd: dir, tool_name: "Bash", tool_input: { command: "ls" } }),
      "not json",
      "null",
      "[]",
      JSON.stringify({ tool_name: "Write", tool_input: {} }),
    ]) {
      const result = await runHook(dir, input);
      assert.equal(result.code, 0, `stderr: ${result.stderr}`);
      assert.equal(result.stdout, "");
    }
  });

  it("falls back to the payload cwd when the directory is not a Git repository", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    const payload = {
      cwd: dir,
      tool_name: "Write",
      tool_input: { file_path: join(dir, "loomcode.approvals.json") },
    };
    const result = await runHook(dir, JSON.stringify(payload));
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"permissionDecision":"deny"/);
  });

  it("uses process cwd when the payload has no cwd and handles a missing tool name", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const denied = await runHook(
      dir,
      JSON.stringify({
        tool_name: "Write",
        tool_input: { file_path: join(dir, ".loomcode", "x") },
      }),
    );
    assert.match(denied.stdout, /"permissionDecision":"deny"/);
    const noTool = await runHook(dir, JSON.stringify({ cwd: dir, tool_input: {} }));
    assert.equal(noTool.code, 0);
    assert.equal(noTool.stdout, "");
  });

  it("protects nested repositories when the session cwd is not a Git repository", async () => {
    const workspace = await makeTempDir();
    dirs.push(workspace);
    const repo = join(workspace, "app");
    await mkdir(repo);
    await initGitRepo(repo);
    const payload = {
      cwd: workspace,
      tool_name: "Write",
      tool_input: { file_path: join(repo, "loomcode.approvals.json") },
    };
    const result = await runHook(workspace, JSON.stringify(payload));
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"permissionDecision":"deny"/);
  });

  it("fails closed when Git root lookup errors", async () => {
    const dir = await makeTempDir();
    dirs.push(dir);
    await initGitRepo(dir);
    const payload = {
      cwd: dir,
      tool_name: "Write",
      tool_input: { file_path: join(dir, ".loomcode", "state.json") },
    };
    const result = await runHook(dir, JSON.stringify(payload), { PATH: "" });
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"permissionDecision":"deny"/);
  });

  it("fails closed when repository metadata is broken", async () => {
    const parent = await makeTempDir();
    dirs.push(parent);
    const repo = join(parent, "repo");
    const sub = join(repo, "sub");
    await mkdir(sub, { recursive: true });
    await writeFile(join(repo, ".git"), "gitdir: /nonexistent/gitdir\n");
    const result = await runHook(
      sub,
      JSON.stringify({
        cwd: sub,
        tool_name: "Write",
        tool_input: { file_path: join(repo, "loomcode.approvals.json"), content: "{}" },
      }),
    );
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"permissionDecision":"deny"/);
  });
});
