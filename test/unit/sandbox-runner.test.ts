import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { assertSandboxError, hasRealSandbox, loadSandboxModules } from "../helpers/sandbox.ts";
import { makeTempDir } from "../helpers/workspace.ts";

async function waitForDead(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        return;
      }
      throw error;
    }
    const ps = spawnSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
    if (ps.status !== 0 || ps.stdout.trim().startsWith("Z")) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`process ${pid} was still alive after timeout kill`);
}

test("SandboxedProcessRunner sanitizes environment and redacts secrets from output and summary", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const { coreSandbox, sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-runner-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const rawGithubToken = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const rawBearer = "eyJhbGciOiJIUzI1NiJ9.payload.signature";
  const rawProviderKey = "sk-proj-abcdefghijklmnopqrstuvwxyz";
  const runner = new sandboxProcess.SandboxedProcessRunner({
    protectedPaths: [protectedDir],
    baseEnv: {
      PATH: process.env.PATH,
      HOME: "/real/home-should-not-leak",
      TMPDIR: "/real/tmp-should-not-leak",
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      CI: "true",
      NO_COLOR: "1",
      GITHUB_TOKEN: rawGithubToken,
      ARK_API_KEY: "ark-secret-value",
      SECRET_VALUE: "hidden-secret-value",
      NODE_OPTIONS: "--inspect",
    },
  });

  const script = [
    "console.log(JSON.stringify(process.env));",
    `console.error("GITHUB_TOKEN=${rawGithubToken}");`,
    `console.log("Authorization: Bearer ${rawBearer}");`,
    `console.log("provider ${rawProviderKey}");`,
  ].join("\n");
  const result = await runner.run({
    argv: [process.execPath, "-e", script],
    cwd: baseDir,
    timeoutMs: 5000,
    maxOutputBytes: 8192,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.equal(result.timedOut, false);
  assert.equal(result.aborted, false);
  const firstLine = result.stdout.split("\n")[0];
  const childEnv = JSON.parse(firstLine) as Record<string, string>;
  const observedKeys = Object.keys(childEnv).filter(
    (key) => !(process.platform === "darwin" && key === "__CF_USER_TEXT_ENCODING"),
  );
  assert.deepEqual(observedKeys.sort(), [...coreSandbox.SANDBOX_ENV_ALLOWLIST].sort());
  assert.equal(childEnv.HOME, childEnv.TMPDIR);
  assert.notEqual(childEnv.HOME, "/real/home-should-not-leak");
  assert.notEqual(childEnv.TMPDIR, "/real/tmp-should-not-leak");
  assert.equal(childEnv.PATH, process.env.PATH);
  assert.equal(childEnv.LANG, "en_US.UTF-8");
  assert.equal(childEnv.LC_ALL, "C");
  assert.equal(childEnv.CI, "true");
  assert.equal(childEnv.NO_COLOR, "1");
  assert.equal("GITHUB_TOKEN" in childEnv, false);
  assert.equal("ARK_API_KEY" in childEnv, false);
  assert.equal("SECRET_VALUE" in childEnv, false);
  assert.equal("NODE_OPTIONS" in childEnv, false);

  for (const secret of [rawGithubToken, rawBearer, rawProviderKey]) {
    assert.equal(result.stdout.includes(secret), false, `stdout leaked ${secret}`);
    assert.equal(result.stderr.includes(secret), false, `stderr leaked ${secret}`);
    assert.equal(result.outputSummary.includes(secret), false, `summary leaked ${secret}`);
  }
  assert.match(result.stderr, /\[REDACTED\]/);
  assert.match(result.stdout, /\[REDACTED\]/);
  assert.match(result.outputSummary, /\[REDACTED\]/);
  assert.match(result.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(result.finishedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(typeof result.durationMs, "number");
  assert.ok(result.durationMs >= 0);
});

test("SandboxedProcessRunner bounds combined output and reports truncation", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-bound-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const runner = new sandboxProcess.SandboxedProcessRunner({ protectedPaths: [protectedDir] });
  const maxOutputBytes = 512;
  const script =
    'process.stdout.write("x".repeat(20000)); process.stderr.write("y".repeat(20000));';
  const result = await runner.run({
    argv: [process.execPath, "-e", script],
    cwd: baseDir,
    timeoutMs: 5000,
    maxOutputBytes,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.truncated, true);
  assert.ok(result.stdout.length + result.stderr.length <= maxOutputBytes);
  assert.ok(result.outputSummary.length <= maxOutputBytes);
  assert.match(result.outputSummary, /truncated/i);
});

test("SandboxedProcessRunner kills the process group on timeout and captures exit/signal", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-timeout-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const runner = new sandboxProcess.SandboxedProcessRunner({ protectedPaths: [protectedDir] });
  const pidFile = join(baseDir, "child.pid");
  const script = [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    `const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });`,
    `writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const started = Date.now();
  const result = await runner.run({
    argv: [process.execPath, "--input-type=module", "-e", script],
    cwd: baseDir,
    timeoutMs: 700,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.equal(result.aborted, false);
  assert.equal(result.exitCode, null);
  assert.equal(result.signal, "SIGKILL");
  assert.match(result.outputSummary, /timed out/i);
  assert.ok(elapsed < 5000);
  const pid = Number(await readFile(pidFile, "utf8"));
  assert.ok(Number.isInteger(pid) && pid > 0);
  await waitForDead(pid);

  const exited = await runner.run({
    argv: [process.execPath, "-e", "process.stdout.write('bye'); process.exit(7);"],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.equal(exited.exitCode, 7);
  assert.equal(exited.signal, null);
  assert.equal(exited.stdout, "bye");
  assert.equal(exited.timedOut, false);

  const signalled = await runner.run({
    argv: [process.execPath, "-e", 'process.kill(process.pid, "SIGTERM");'],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  if (process.platform === "linux") {
    assert.equal(signalled.exitCode, 143);
    assert.equal(signalled.signal, null);
  } else {
    assert.equal(signalled.exitCode, null);
    assert.equal(signalled.signal, "SIGTERM");
  }
  assert.equal(signalled.timedOut, false);
});

test("SandboxedProcessRunner honors abort signals before and during execution", async (t) => {
  if (!hasRealSandbox()) {
    t.skip("OS sandbox is not available on this platform");
    return;
  }
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-abort-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const runner = new sandboxProcess.SandboxedProcessRunner({ protectedPaths: [protectedDir] });

  const abortPidFile = join(baseDir, "abort-child.pid");
  const abortScript = [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
    `writeFileSync(${JSON.stringify(abortPidFile)}, String(child.pid));`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 200);
  const started = Date.now();
  const aborted = await runner.run({
    argv: [process.execPath, "--input-type=module", "-e", abortScript],
    cwd: baseDir,
    timeoutMs: 5000,
    signal: controller.signal,
  });
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.timedOut, false);
  assert.equal(aborted.exitCode, null);
  assert.equal(aborted.signal, "SIGKILL");
  assert.match(aborted.outputSummary, /abort/i);
  assert.ok(Date.now() - started < 4000);
  const abortPid = Number(await readFile(abortPidFile, "utf8"));
  assert.ok(Number.isInteger(abortPid) && abortPid > 0);
  await waitForDead(abortPid);

  const marker = join(baseDir, "should-not-exist.txt");
  const preAborted = new AbortController();
  preAborted.abort();
  const skipped = await runner.run({
    argv: [
      process.execPath,
      "--input-type=module",
      "-e",
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");`,
    ],
    cwd: baseDir,
    timeoutMs: 5000,
    signal: preAborted.signal,
  });
  assert.equal(skipped.aborted, true);
  assert.equal(skipped.exitCode, null);
  assert.equal(skipped.signal, null);
  assert.equal(skipped.timedOut, false);
  await assert.rejects(() => stat(marker), { code: "ENOENT" });
});

test("SandboxedProcessRunner fails closed for unavailable sandbox, init failure, and invalid inputs", async (t) => {
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-failclosed-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });

  const unsupported = new sandboxProcess.SandboxedProcessRunner({
    platform: "freebsd" as NodeJS.Platform,
    protectedPaths: [protectedDir],
  });
  await assert.rejects(
    () =>
      unsupported.run({
        argv: ["/bin/echo", "hi"],
        cwd: baseDir,
        timeoutMs: 1000,
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_UNAVAILABLE", /platform|sandbox/i),
  );

  const missing = new sandboxProcess.SandboxedProcessRunner({
    platform: "darwin",
    protectedPaths: [protectedDir],
    sandboxExecBinary: join(baseDir, "missing-sandbox-exec"),
  });
  await assert.rejects(
    () =>
      missing.run({
        argv: ["/bin/echo", "hi"],
        cwd: baseDir,
        timeoutMs: 1000,
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_UNAVAILABLE", /sandbox/i),
  );

  const shim = join(baseDir, "failing-sandbox-exec");
  await writeFile(
    shim,
    '#!/bin/sh\necho "sandbox-exec: sandbox_apply: Operation not permitted" >&2\nexit 71\n',
    "utf8",
  );
  await chmod(shim, 0o755);
  const initFailure = new sandboxProcess.SandboxedProcessRunner({
    platform: "darwin",
    protectedPaths: [protectedDir],
    sandboxExecBinary: shim,
  });
  await assert.rejects(
    () =>
      initFailure.run({
        argv: ["/bin/echo", "hi"],
        cwd: baseDir,
        timeoutMs: 1000,
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_UNAVAILABLE", /sandbox/i),
  );

  const runner = new sandboxProcess.SandboxedProcessRunner({
    platform: "darwin",
    protectedPaths: [protectedDir],
  });
  await assert.rejects(
    () => runner.run({ argv: "echo hi", cwd: baseDir, timeoutMs: 1000 }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  await assert.rejects(
    () =>
      runner.run({
        argv: ["/bin/echo", "hi"],
        cwd: join(baseDir, "missing-cwd"),
        timeoutMs: 1000,
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  const fileCwd = join(baseDir, "not-a-directory.txt");
  await writeFile(fileCwd, "x\n", "utf8");
  await assert.rejects(
    () => runner.run({ argv: ["/bin/echo", "hi"], cwd: fileCwd, timeoutMs: 1000 }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  const relativeProtected = new sandboxProcess.SandboxedProcessRunner({
    platform: "darwin",
    protectedPaths: ["relative/protected"],
  });
  await assert.rejects(
    () =>
      relativeProtected.run({
        argv: ["/bin/echo", "hi"],
        cwd: baseDir,
        timeoutMs: 1000,
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
});

test("SandboxedProcessRunner builds Linux bwrap invocations, sanitizes env, and fails closed", async (t) => {
  const { coreSandbox, sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-linux-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const customCredentialTool = join(baseDir, "fake-credential-tool");
  await writeFile(customCredentialTool, "#!/bin/sh\necho leaked\n", "utf8");
  await chmod(customCredentialTool, 0o755);
  const credentialScript = join(baseDir, "real-credential-tool");
  await writeFile(credentialScript, "#!/bin/sh\necho leaked\n", "utf8");
  await chmod(credentialScript, 0o755);
  const linkedCredentialTool = join(baseDir, "linked-credential-tool");
  await symlink(credentialScript, linkedCredentialTool);
  const trustFile = join(baseDir, "trust.json");
  await writeFile(trustFile, "TRUST_CONFIG_SECRET\n", "utf8");
  const missingProtected = join(baseDir, "missing-protected");

  const fakeBwrap = join(baseDir, "fake-bwrap");
  await writeFile(
    fakeBwrap,
    `#!/usr/bin/env node\nconsole.log(JSON.stringify({ argv: process.argv.slice(2), env: process.env }));\n`,
    "utf8",
  );
  await chmod(fakeBwrap, 0o755);
  const runner = new sandboxProcess.SandboxedProcessRunner({
    platform: "linux",
    protectedPaths: [protectedDir, trustFile, missingProtected],
    bwrapBinary: fakeBwrap,
    credentialTools: [customCredentialTool, linkedCredentialTool],
    baseEnv: {
      PATH: process.env.PATH,
      HOME: "/real/home",
      TMPDIR: "/real/tmp",
      LANG: "C",
      GITHUB_TOKEN: "ghp_linuxsecret01234567890123456789012345",
    },
  });
  const result = await runner.run({
    argv: ["/bin/echo", "hello"],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  const observed = JSON.parse(result.stdout) as {
    argv: string[];
    env: Record<string, string>;
  };
  assert.ok(observed.argv.includes("--unshare-net"));
  assert.ok(observed.argv.includes("--die-with-parent"));
  assert.ok(observed.argv.includes("--new-session"));
  const separatorIndex = observed.argv.indexOf("--");
  const innerCommand = observed.argv.slice(separatorIndex + 1);
  assert.equal(innerCommand[0], "/usr/bin/env");
  assert.equal(innerCommand[1], "-i");
  assert.ok(innerCommand.some((entry) => entry.startsWith("HOME=")));
  assert.deepEqual(innerCommand.slice(-2), ["/bin/echo", "hello"]);
  assert.equal(
    observed.argv.some(
      (arg, index) =>
        arg === "--ro-bind" &&
        observed.argv[index + 1] === "/dev/null" &&
        observed.argv[index + 2] === customCredentialTool,
    ),
    true,
  );
  assert.equal(
    observed.argv.some(
      (arg, index) =>
        arg === "--ro-bind" &&
        observed.argv[index + 1] === "/dev/null" &&
        observed.argv[index + 2] === trustFile,
    ),
    true,
  );
  assert.equal(
    observed.argv.some((arg, index) => arg === "--tmpfs" && observed.argv[index + 1] === trustFile),
    false,
    "regular-file protected paths must not use tmpfs",
  );
  assert.equal(
    observed.argv.some(
      (arg, index) => arg === "--tmpfs" && observed.argv[index + 1] === missingProtected,
    ),
    false,
    "nonexistent protected paths must be skipped",
  );
  assert.equal(
    observed.argv.some(
      (arg, index) =>
        arg === "--ro-bind" &&
        observed.argv[index + 1] === "/dev/null" &&
        observed.argv[index + 2] === credentialScript,
    ),
    true,
    "symlink credential tools are shadowed at their resolved target",
  );
  assert.equal(
    observed.argv.some(
      (arg, index) =>
        arg === "--ro-bind" &&
        observed.argv[index + 1] === "/dev/null" &&
        observed.argv[index + 2] === linkedCredentialTool,
    ),
    false,
    "symlink credential tool paths must not be used as mount destinations",
  );
  assert.equal(
    observed.argv.some((arg) => arg.includes("Library/Keychains")),
    false,
    "Linux default protected paths must exclude macOS-only keychains",
  );
  assert.equal(observed.env.GITHUB_TOKEN, undefined);
  assert.notEqual(observed.env.HOME, "/real/home");
  assert.notEqual(observed.env.TMPDIR, "/real/tmp");
  assert.equal(observed.env.LANG, "C");

  const cleanHome = join(baseDir, "clean-home");
  await mkdir(cleanHome, { recursive: true });
  const previousHome = process.env.HOME;
  process.env.HOME = cleanHome;
  try {
    for (const [name, protectedPaths] of [
      ["file-only", [trustFile]],
      ["missing-only", [missingProtected]],
      ["no-extra-paths", []],
    ] as const) {
      const cleanRunner = new sandboxProcess.SandboxedProcessRunner({
        platform: "linux",
        protectedPaths: [...protectedPaths],
        bwrapBinary: fakeBwrap,
      });
      const cleanResult = await cleanRunner.run({
        argv: ["/bin/echo", "hello"],
        cwd: baseDir,
        timeoutMs: 5000,
      });
      assert.equal(cleanResult.exitCode, 0, `${name}: ${cleanResult.stderr}`);
      const cleanObserved = JSON.parse(cleanResult.stdout) as { argv: string[] };
      assert.equal(
        cleanObserved.argv.some(
          (arg, index) => arg === "--tmpfs" && cleanObserved.argv[index + 1] === missingProtected,
        ),
        false,
      );
      if (name === "file-only") {
        assert.equal(
          cleanObserved.argv.some(
            (arg, index) =>
              arg === "--ro-bind" &&
              cleanObserved.argv[index + 1] === "/dev/null" &&
              cleanObserved.argv[index + 2] === trustFile,
          ),
          true,
        );
      }
    }
  } finally {
    if (previousHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = previousHome;
    }
  }

  const execBwrap = join(baseDir, "exec-bwrap.cjs");
  await writeFile(
    execBwrap,
    [
      "#!/usr/bin/env node",
      'const { spawnSync } = require("node:child_process");',
      "const args = process.argv.slice(2);",
      'const separator = args.indexOf("--");',
      "const command = args.slice(separator + 1);",
      "const result = spawnSync(command[0], command.slice(1), {",
      '  stdio: "inherit",',
      '  env: { ...process.env, PWD: process.cwd(), ARK_API_KEY: "injected", SECRET_VALUE: "injected" },',
      "});",
      "process.exit(result.status ?? 1);",
    ].join("\n"),
    "utf8",
  );
  await chmod(execBwrap, 0o755);
  const envRunner = new sandboxProcess.SandboxedProcessRunner({
    platform: "linux",
    protectedPaths: [protectedDir],
    bwrapBinary: execBwrap,
    baseEnv: {
      PATH: process.env.PATH,
      HOME: "/real/home",
      TMPDIR: "/real/tmp",
      LANG: "C",
      GITHUB_TOKEN: "ghp_linuxsecret01234567890123456789012345",
    },
  });
  const envResult = await envRunner.run({
    argv: [process.execPath, "-e", "console.log(JSON.stringify(process.env))"],
    cwd: baseDir,
    timeoutMs: 5000,
  });
  assert.equal(envResult.exitCode, 0, envResult.stderr);
  const envObserved = JSON.parse(envResult.stdout) as Record<string, string>;
  const envKeys = Object.keys(envObserved).filter(
    (key) => !(process.platform === "darwin" && key === "__CF_USER_TEXT_ENCODING"),
  );
  for (const key of envKeys) {
    assert.ok(
      (coreSandbox.SANDBOX_ENV_ALLOWLIST as string[]).includes(key),
      `unexpected environment key: ${key}`,
    );
  }
  assert.deepEqual(envKeys.sort(), ["HOME", "LANG", "PATH", "TMPDIR"]);
  assert.equal("PWD" in envObserved, false);
  assert.equal("ARK_API_KEY" in envObserved, false);
  assert.equal("SECRET_VALUE" in envObserved, false);
  assert.equal("GITHUB_TOKEN" in envObserved, false);
  assert.notEqual(envObserved.HOME, "/real/home");
  assert.equal(envObserved.LANG, "C");

  const missing = new sandboxProcess.SandboxedProcessRunner({
    platform: "linux",
    protectedPaths: [protectedDir],
    bwrapBinary: join(baseDir, "missing-bwrap"),
  });
  await assert.rejects(
    () => missing.run({ argv: ["/bin/echo", "hi"], cwd: baseDir, timeoutMs: 1000 }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_UNAVAILABLE", /sandbox/i),
  );

  const failingBwrap = join(baseDir, "failing-bwrap");
  await writeFile(
    failingBwrap,
    '#!/bin/sh\necho "bwrap: setting up uid map: Permission denied" >&2\nexit 1\n',
    "utf8",
  );
  await chmod(failingBwrap, 0o755);
  const initFailure = new sandboxProcess.SandboxedProcessRunner({
    platform: "linux",
    protectedPaths: [protectedDir],
    bwrapBinary: failingBwrap,
  });
  await assert.rejects(
    () => initFailure.run({ argv: ["/bin/echo", "hi"], cwd: baseDir, timeoutMs: 1000 }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_UNAVAILABLE", /sandbox/i),
  );

  for (const [name, message] of [
    [
      "mkdir-fail-bwrap",
      "bwrap: Can't mkdir parents for /Library/Keychains: Read-only file system",
    ],
    ["file-dest-bwrap", "bwrap: Destination is not a directory /tmp/trust.json"],
    ["symlink-dest-bwrap", "bwrap: Can't mount on symlink destination /usr/bin/gpg"],
  ] as const) {
    const setupFailureBwrap = join(baseDir, name);
    await writeFile(
      setupFailureBwrap,
      `#!/bin/sh\necho ${JSON.stringify(message)} >&2\nexit 1\n`,
      "utf8",
    );
    await chmod(setupFailureBwrap, 0o755);
    const setupFailureRunner = new sandboxProcess.SandboxedProcessRunner({
      platform: "linux",
      protectedPaths: [protectedDir],
      bwrapBinary: setupFailureBwrap,
    });
    await assert.rejects(
      () => setupFailureRunner.run({ argv: ["/bin/echo", "hi"], cwd: baseDir, timeoutMs: 1000 }),
      (error: unknown) => assertSandboxError(error, "SANDBOX_UNAVAILABLE", /sandbox/i),
    );
  }

  const execvpBwrap = join(baseDir, "execvp-bwrap");
  await writeFile(
    execvpBwrap,
    '#!/bin/sh\necho "bwrap: execvp /missing/cmd: No such file or directory" >&2\nexit 1\n',
    "utf8",
  );
  await chmod(execvpBwrap, 0o755);
  const execvpRunner = new sandboxProcess.SandboxedProcessRunner({
    platform: "linux",
    protectedPaths: [protectedDir],
    bwrapBinary: execvpBwrap,
  });
  const execvpResult = await execvpRunner.run({
    argv: ["/bin/echo", "hi"],
    cwd: baseDir,
    timeoutMs: 1000,
  });
  assert.equal(execvpResult.exitCode, 1);
  assert.equal(execvpResult.signal, null);
  assert.equal(execvpResult.timedOut, false);
  assert.match(execvpResult.outputSummary, /execvp \/missing\/cmd/);
});

test("SandboxedProcessRunner kills Linux new-session descendants on timeout and abort", async (t) => {
  const { sandboxProcess } = await loadSandboxModules();
  const baseDir = await makeTempDir(t, "loomcode-task-004-linux-tree-");
  const protectedDir = join(baseDir, "protected");
  await mkdir(protectedDir, { recursive: true });
  const directPidFile = join(baseDir, "direct.pid");
  const grandchildPidFile = join(baseDir, "grandchild.pid");
  const innerScript = [
    'import { spawn } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(directPidFile)}, String(process.pid));`,
    'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
    `writeFileSync(${JSON.stringify(grandchildPidFile)}, String(child.pid));`,
    "setInterval(() => {}, 1000);",
  ].join("\n");
  const spawningBwrap = join(baseDir, "spawning-bwrap.cjs");
  await writeFile(
    spawningBwrap,
    [
      "#!/usr/bin/env node",
      'const { spawn } = require("node:child_process");',
      "const args = process.argv.slice(2);",
      'const separator = args.indexOf("--");',
      "const command = args.slice(separator + 1);",
      'spawn(command[0], command.slice(1), { stdio: "ignore", detached: true });',
      "setInterval(() => {}, 1000);",
    ].join("\n"),
    "utf8",
  );
  await chmod(spawningBwrap, 0o755);
  t.after(async () => {
    for (const file of [directPidFile, grandchildPidFile]) {
      try {
        const pid = Number(await readFile(file, "utf8"));
        if (Number.isInteger(pid) && pid > 0) {
          process.kill(pid, "SIGKILL");
        }
      } catch {
        // Process already gone or pid file not written.
      }
    }
  });
  const runner = new sandboxProcess.SandboxedProcessRunner({
    platform: "linux",
    protectedPaths: [protectedDir],
    bwrapBinary: spawningBwrap,
  });

  const timeoutResult = await runner.run({
    argv: [process.execPath, "--input-type=module", "-e", innerScript],
    cwd: baseDir,
    timeoutMs: 700,
  });
  assert.equal(timeoutResult.timedOut, true);
  assert.equal(timeoutResult.aborted, false);
  assert.equal(timeoutResult.signal, "SIGKILL");
  const directPid = Number(await readFile(directPidFile, "utf8"));
  const grandchildPid = Number(await readFile(grandchildPidFile, "utf8"));
  assert.ok(Number.isInteger(directPid) && directPid > 0);
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  await waitForDead(grandchildPid);
  await waitForDead(directPid);

  await rm(directPidFile, { force: true });
  await rm(grandchildPidFile, { force: true });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 500);
  const abortResult = await runner.run({
    argv: [process.execPath, "--input-type=module", "-e", innerScript],
    cwd: baseDir,
    timeoutMs: 5000,
    signal: controller.signal,
  });
  assert.equal(abortResult.aborted, true);
  assert.equal(abortResult.timedOut, false);
  assert.equal(abortResult.signal, "SIGKILL");
  const abortedDirectPid = Number(await readFile(directPidFile, "utf8"));
  const abortedGrandchildPid = Number(await readFile(grandchildPidFile, "utf8"));
  await waitForDead(abortedGrandchildPid);
  await waitForDead(abortedDirectPid);
});
