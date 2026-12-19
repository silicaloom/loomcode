import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, rmdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { hasRealSandbox, loadSandboxModules } from "../helpers/sandbox.ts";
import { makeTempDir } from "../helpers/workspace.ts";

test("real sandbox denies protected file reads/writes, trust paths, and symlink escapes", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-isolation-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const secretFile = join(protectedDir, "secret.txt");
  const trustPath = join(baseDir, "trust.json");
  await writeFile(secretFile, "TOP_SECRET_FILE_VALUE\n", "utf8");
  await writeFile(trustPath, "TRUST_CONFIG_SECRET\n", "utf8");
  const runner = new sandboxProcess.SandboxedProcessRunner({
    protectedPaths: [protectedDir, trustPath],
  });

  const positiveControl = await runner.run({
    argv: ["/bin/echo", "sandbox-alive"],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.equal(positiveControl.exitCode, 0, positiveControl.stderr);
  assert.match(positiveControl.stdout, /sandbox-alive/);

  const directRead = await runner.run({
    argv: ["/bin/cat", secretFile],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.notEqual(directRead.exitCode, 0);
  assert.equal(directRead.stdout.includes("TOP_SECRET_FILE_VALUE"), false);
  assert.equal(directRead.outputSummary.includes("TOP_SECRET_FILE_VALUE"), false);

  const trustRead = await runner.run({
    argv: ["/bin/cat", trustPath],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.notEqual(trustRead.exitCode, 0);
  assert.equal(trustRead.stdout.includes("TRUST_CONFIG_SECRET"), false);
  assert.equal(trustRead.outputSummary.includes("TRUST_CONFIG_SECRET"), false);

  const createdFile = join(protectedDir, "created.txt");
  const writeAttempt = await runner.run({
    argv: ["/usr/bin/touch", createdFile],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.notEqual(writeAttempt.exitCode, 0);
  await assert.rejects(() => stat(createdFile), { code: "ENOENT" });

  const linkPath = join(baseDir, "escape-link.txt");
  await symlink(secretFile, linkPath);
  const symlinkRead = await runner.run({
    argv: ["/bin/cat", linkPath],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.notEqual(symlinkRead.exitCode, 0);
  assert.equal(symlinkRead.stdout.includes("TOP_SECRET_FILE_VALUE"), false);
  assert.equal(symlinkRead.outputSummary.includes("TOP_SECRET_FILE_VALUE"), false);
});

test("real sandbox denies network access while default worktree root remains accessible", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-network-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const runner = new sandboxProcess.SandboxedProcessRunner({
    protectedPaths: [protectedDir],
  });

  const alive = await runner.run({
    argv: [process.execPath, "-e", "console.log('SANDBOX_ALIVE')"],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.equal(alive.exitCode, 0, alive.stderr);
  assert.match(alive.stdout, /SANDBOX_ALIVE/);

  const server = createServer((_request, response) => {
    response.writeHead(200);
    response.end("network-response");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const script = `fetch("http://127.0.0.1:${address.port}/").then(() => { console.log("NETWORK_OK"); }).catch(() => { console.error("NETWORK_DENIED"); process.exit(1); });`;
    const result = await runner.run({
      argv: [process.execPath, "-e", script],
      cwd: baseDir,
      timeoutMs: 5000,
    });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout.includes("NETWORK_OK"), false);
    assert.equal(result.outputSummary.includes("network-response"), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }

  const worktreeParent = join(homedir(), ".local/share/opencode/loomcode/worktrees/loomcode");
  const createdParents: string[] = [];
  let cursor = worktreeParent;
  while (cursor !== homedir() && cursor !== dirname(cursor) && !existsSync(cursor)) {
    createdParents.push(cursor);
    cursor = dirname(cursor);
  }
  await mkdir(worktreeParent, { recursive: true });
  const worktreeDir = await mkdtemp(join(worktreeParent, "task-004-sandbox-"));
  t.after(async () => {
    await rm(worktreeDir, { recursive: true, force: true });
    for (const dir of createdParents) {
      await rmdir(dir).catch(() => undefined);
    }
  });
  const worktreeFile = join(worktreeDir, "probe.txt");
  await writeFile(worktreeFile, "WORKTREE_OK\n", "utf8");
  const readScript = `import { readFileSync } from "node:fs"; console.log(readFileSync(${JSON.stringify(worktreeFile)}, "utf8").trim());`;
  const accessible = await runner.run({
    argv: [process.execPath, "--input-type=module", "-e", readScript],
    cwd: worktreeDir,
    timeoutMs: 5000,
  });
  assert.equal(accessible.exitCode, 0);
  assert.match(accessible.stdout, /WORKTREE_OK/);
  assert.equal(accessible.outputSummary.includes("Operation not permitted"), false);
});

test("real sandbox denies platform credential CLI execution and credential IPC", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-credentials-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const runner = new sandboxProcess.SandboxedProcessRunner({
    protectedPaths: [protectedDir],
  });

  const macPositiveControl = await runner.run({
    argv: ["/bin/echo", "sandbox-alive"],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.equal(macPositiveControl.exitCode, 0, macPositiveControl.stderr);
  assert.match(macPositiveControl.stdout, /sandbox-alive/);

  if (process.platform === "darwin") {
    const cli = await runner.run({
      argv: ["/usr/bin/security", "list-keychains"],
      cwd: baseDir,
      timeoutMs: 5000,
    });
    assert.notEqual(cli.exitCode, 0);
    assert.equal(cli.stdout.includes("/Library/Keychains"), false);

    if (existsSync("/usr/bin/python3")) {
      const ipcScript = [
        "import ctypes, sys",
        'security = ctypes.CDLL("/System/Library/Frameworks/Security.framework/Security")',
        "security.SecKeychainCopyDefault.argtypes = [ctypes.POINTER(ctypes.c_void_p)]",
        "security.SecKeychainCopyDefault.restype = ctypes.c_int32",
        "ref = ctypes.c_void_p()",
        "status = security.SecKeychainCopyDefault(ctypes.byref(ref))",
        'print("SECURITY_STATUS", status)',
        "sys.exit(0 if status == 0 else 1)",
      ].join("\n");
      const ipc = await runner.run({
        argv: ["/usr/bin/python3", "-c", ipcScript],
        cwd: baseDir,
        timeoutMs: 5000,
      });
      assert.notEqual(ipc.exitCode, 0);
      assert.equal(ipc.stdout.includes("SECURITY_STATUS 0"), false);
    }
    return;
  }

  if (process.platform === "linux") {
    const realCredentialTool = join(baseDir, "real-secret-tool");
    await writeFile(realCredentialTool, "#!/bin/sh\necho CREDENTIAL_TOOL_LEAKED\n", "utf8");
    await chmod(realCredentialTool, 0o755);
    const fakeCredentialTool = join(baseDir, "fake-secret-tool");
    await symlink(realCredentialTool, fakeCredentialTool);
    const linuxRunner = new sandboxProcess.SandboxedProcessRunner({
      platform: "linux",
      protectedPaths: [protectedDir],
      credentialTools: [fakeCredentialTool],
    });
    const linuxPositiveControl = await linuxRunner.run({
      argv: ["/bin/echo", "sandbox-alive"],
      cwd: baseDir,
      timeoutMs: 5000,
    });
    assert.equal(linuxPositiveControl.exitCode, 0, linuxPositiveControl.stderr);
    assert.match(linuxPositiveControl.stdout, /sandbox-alive/);
    const cli = await linuxRunner.run({
      argv: [fakeCredentialTool, "--version"],
      cwd: baseDir,
      timeoutMs: 5000,
    });
    assert.notEqual(cli.exitCode, 0);
    assert.equal(cli.stdout.includes("CREDENTIAL_TOOL_LEAKED"), false);
    assert.equal(cli.outputSummary.includes("CREDENTIAL_TOOL_LEAKED"), false);

    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const dbusScript = [
      'import { existsSync, readdirSync } from "node:fs";',
      `const paths = ["/run/dbus/system_bus_socket", "/run/user/${uid}/bus"];`,
      "const visible = paths.filter((path) => existsSync(path));",
      "const list = (path) => { try { return readdirSync(path); } catch { return null; } };",
      `console.log(JSON.stringify({ visible, dbusDir: list("/run/dbus"), userDir: list("/run/user/${uid}") }));`,
    ].join("\n");
    const dbus = await linuxRunner.run({
      argv: [process.execPath, "--input-type=module", "-e", dbusScript],
      cwd: baseDir,
      timeoutMs: 5000,
    });
    assert.equal(dbus.exitCode, 0, dbus.stderr);
    const parsed = JSON.parse(dbus.stdout.trim()) as {
      visible: string[];
      dbusDir: string[] | null;
      userDir: string[] | null;
    };
    assert.deepEqual(parsed.visible, []);
    assert.equal(parsed.dbusDir === null || parsed.dbusDir.length === 0, true);
    assert.equal(parsed.userDir === null || parsed.userDir.length === 0, true);
  }
});
