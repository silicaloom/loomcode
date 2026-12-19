import assert from "node:assert/strict";
import { test } from "node:test";

import { loadCoreModule } from "../helpers/fixtures.ts";
import { assertSandboxError, loadSandboxModules } from "../helpers/sandbox.ts";

const GIT_A = "1".repeat(40);
const GIT_B = "2".repeat(40);
const GIT_C = "3".repeat(40);
const GIT_D = "4".repeat(40);

function hasPair(args: string[], first: string, second: string): boolean {
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === first && args[index + 1] === second) {
      return true;
    }
  }
  return false;
}

function pairIndex(args: string[], first: string, second: string): number {
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === first && args[index + 1] === second) {
      return index;
    }
  }
  return -1;
}

function tripleIndex(args: string[], first: string, second: string, third: string): number {
  for (let index = 0; index < args.length - 2; index += 1) {
    if (args[index] === first && args[index + 1] === second && args[index + 2] === third) {
      return index;
    }
  }
  return -1;
}

test("redactSecrets redacts built-in token, authorization, and secret assignment patterns", async () => {
  const { coreSandbox } = await loadSandboxModules();
  const secrets = [
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    "gho_abcdefghijklmnopqrstuvwxyz0123456789",
    "ghu_abcdefghijklmnopqrstuvwxyz0123456789",
    "ghs_abcdefghijklmnopqrstuvwxyz0123456789",
    "ghr_abcdefghijklmnopqrstuvwxyz0123456789",
    "github_pat_abcdefghijklmnopqrstuvwxyz0123456789",
    "eyJhbGciOiJIUzI1NiJ9.payload.signature",
    "plain-github-token",
    "ark-secret-value",
    "openai-secret-value",
    "anthropic-secret-value",
    "sk-proj-abcdefghijklmnopqrstuvwxyz",
  ];
  const input = [
    `token1 ${secrets[0]}`,
    `token2 ${secrets[1]}`,
    `token3 ${secrets[2]}`,
    `token4 ${secrets[3]}`,
    `token5 ${secrets[4]}`,
    `token6 ${secrets[5]}`,
    `Authorization: Bearer ${secrets[6]}`,
    `GITHUB_TOKEN=${secrets[7]}`,
    `ARK_API_KEY=${secrets[8]}`,
    `OPENAI_API_KEY=${secrets[9]}`,
    `ANTHROPIC_API_KEY=${secrets[10]}`,
    `provider ${secrets[11]}`,
    "normal output 123",
  ].join("\n");

  const redacted = coreSandbox.redactSecrets(input);
  for (const secret of secrets) {
    assert.equal(redacted.includes(secret), false, `secret leaked: ${secret}`);
  }
  assert.match(redacted, /\[REDACTED\]/);
  assert.match(redacted, /normal output 123/);
  assert.equal(coreSandbox.redactSecrets("plain output"), "plain output");

  const structuredSecrets = [
    "colon-github-secret",
    "colon-ark-secret",
    "quoted-ark-secret",
    "json-ark-secret",
    "json-github-secret",
    "single-quoted-openai-secret",
  ];
  const structuredInput = [
    `GITHUB_TOKEN: ${structuredSecrets[0]}`,
    `ARK_API_KEY: ${structuredSecrets[1]}`,
    `ARK_API_KEY="${structuredSecrets[2]}"`,
    `{"ARK_API_KEY":"${structuredSecrets[3]}","GITHUB_TOKEN":"${structuredSecrets[4]}"}`,
    `OPENAI_API_KEY='${structuredSecrets[5]}'`,
  ].join("\n");
  const structuredRedacted = coreSandbox.redactSecrets(structuredInput);
  for (const secret of structuredSecrets) {
    assert.equal(structuredRedacted.includes(secret), false, `structured secret leaked: ${secret}`);
  }
  assert.ok(structuredRedacted.includes('ARK_API_KEY="[REDACTED]"'));
  assert.ok(structuredRedacted.includes('"ARK_API_KEY":"[REDACTED]"'));
  assert.ok(structuredRedacted.includes("OPENAI_API_KEY='[REDACTED]'"));
});

test("buildSandboxEnvironment uses only the fixed allowlist and overrides HOME/TMPDIR", async () => {
  const { coreSandbox } = await loadSandboxModules();
  assert.deepEqual(coreSandbox.SANDBOX_ENV_ALLOWLIST, [
    "PATH",
    "HOME",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "CI",
    "NO_COLOR",
  ]);

  const baseEnv: Record<string, string | undefined> = {
    PATH: "/usr/bin:/bin",
    HOME: "/real/home",
    TMPDIR: "/real/tmp",
    LANG: "en_US.UTF-8",
    LC_ALL: "C",
    CI: "true",
    NO_COLOR: "1",
    GITHUB_TOKEN: "ghp_secret",
    ARK_API_KEY: "ark_secret",
    NODE_OPTIONS: "--inspect",
    SECRET_VALUE: "hidden",
  };
  const env = coreSandbox.buildSandboxEnvironment(baseEnv, "/sandbox/home");
  assert.deepEqual(
    Object.keys(env).sort(),
    ["CI", "HOME", "LANG", "LC_ALL", "NO_COLOR", "PATH", "TMPDIR"].sort(),
  );
  assert.equal(env.PATH, "/usr/bin:/bin");
  assert.equal(env.HOME, "/sandbox/home");
  assert.equal(env.TMPDIR, "/sandbox/home");
  assert.equal(env.LANG, "en_US.UTF-8");
  assert.equal(env.LC_ALL, "C");
  assert.equal(env.CI, "true");
  assert.equal(env.NO_COLOR, "1");
  assert.equal("GITHUB_TOKEN" in env, false);
  assert.equal("ARK_API_KEY" in env, false);
  assert.equal("NODE_OPTIONS" in env, false);
  assert.equal("SECRET_VALUE" in env, false);

  assert.deepEqual(coreSandbox.buildSandboxEnvironment({ SECRET_VALUE: "x" }, "/home/s"), {
    HOME: "/home/s",
    TMPDIR: "/home/s",
  });
});

test("validateSandboxRequest rejects shell-string mode, config env extensions, and malformed fields", async () => {
  const { coreSandbox } = await loadSandboxModules();
  const valid = coreSandbox.validateSandboxRequest({
    argv: ["node", "--version"],
    cwd: "/tmp",
    timeoutMs: 1000,
  });
  assert.deepEqual(valid.argv, ["node", "--version"]);
  assert.equal(valid.cwd, "/tmp");
  assert.equal(valid.timeoutMs, 1000);
  assert.equal(valid.maxOutputBytes, coreSandbox.DEFAULT_MAX_OUTPUT_BYTES);

  const invalidInputs: unknown[] = [
    null,
    "echo hi",
    { argv: "echo hi", cwd: "/tmp", timeoutMs: 1000 },
    { argv: [], cwd: "/tmp", timeoutMs: 1000 },
    { argv: ["echo", ""], cwd: "/tmp", timeoutMs: 1000 },
    { argv: ["echo", "bad\0arg"], cwd: "/tmp", timeoutMs: 1000 },
    { argv: ["echo"], cwd: "relative", timeoutMs: 1000 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 0 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: -1 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 1.5 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: Number.NaN },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 4_000_000 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 1000, maxOutputBytes: 0 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 1000, maxOutputBytes: 1.5 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 1000, maxOutputBytes: 20 * 1024 * 1024 },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 1000, env: { GITHUB_TOKEN: "x" } },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 1000, shell: true },
    { argv: ["echo"], cwd: "/tmp", timeoutMs: 1000, signal: { aborted: false } },
  ];
  for (const input of invalidInputs) {
    assert.throws(
      () => coreSandbox.validateSandboxRequest(input),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }

  const controller = new AbortController();
  const withSignal = coreSandbox.validateSandboxRequest({
    argv: ["echo"],
    cwd: "/tmp",
    timeoutMs: 1000,
    maxOutputBytes: 128,
    signal: controller.signal,
  });
  assert.equal(withSignal.maxOutputBytes, 128);
  assert.equal(withSignal.signal, controller.signal);
});

test("buildMacSandboxProfile denies network, protected paths, keychain IPC, and credential tools", async () => {
  const { coreSandbox } = await loadSandboxModules();
  const profile = coreSandbox.buildMacSandboxProfile({
    protectedPaths: [
      "/Users/test/.config/opencode/loomcode",
      '/tmp/protected "quoted"\\path',
      "/Users/test/.config/opencode/loomcode",
    ],
  });
  assert.match(profile, /\(version 1\)/);
  assert.match(profile, /\(allow default\)/);
  assert.match(profile, /\(deny network\*\)/);
  assert.match(profile, /\(deny file-read\* file-write\*/);
  assert.ok(profile.includes('"/Users/test/.config/opencode/loomcode"'));
  assert.ok(profile.includes('\\"quoted\\"'));
  assert.ok(profile.includes("\\\\path"));
  assert.equal(profile.match(/\/Users\/test\/\.config\/opencode\/loomcode/g)?.length, 2);
  assert.match(profile, /\(deny mach-lookup/);
  assert.ok(profile.includes('"com.apple.securityd"'));
  assert.ok(profile.includes('"com.apple.SecurityServer"'));
  assert.match(profile, /\(deny process-exec/);
  assert.ok(profile.includes('"/usr/bin/security"'));

  const custom = coreSandbox.buildMacSandboxProfile({
    protectedPaths: ["/opt/loom-secret"],
    credentialTools: ["/usr/local/bin/credential-helper"],
    machServices: ["com.example.secret-service"],
  });
  assert.ok(custom.includes('"/usr/local/bin/credential-helper"'));
  assert.ok(custom.includes('"com.example.secret-service"'));

  const invalidOptions: unknown[] = [
    { protectedPaths: [] },
    { protectedPaths: ["relative/path"] },
    { protectedPaths: ["/tmp/bad\npath"] },
    { protectedPaths: ["/tmp/ok"], credentialTools: ["relative-tool"] },
    { protectedPaths: ["/tmp/ok"], machServices: [""] },
  ];
  for (const options of invalidOptions) {
    assert.throws(
      () =>
        coreSandbox.buildMacSandboxProfile(
          options as { protectedPaths: string[]; credentialTools?: string[] },
        ),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }
});

test("buildLinuxSandboxArgs orders mounts to hide secrets while re-exposing worktree and sandbox home", async () => {
  const { coreSandbox } = await loadSandboxModules();
  const args = coreSandbox.buildLinuxSandboxArgs({
    cwd: "/home/user/project",
    sandboxHome: "/tmp/loomcode-home",
    protectedPaths: [
      "/home/user/.config/opencode/loomcode",
      "/home/user/.local/share/opencode/loomcode/locks",
      "/opt/loom-secrets",
    ],
    protectedFiles: ["/opt/loom-secret-file", "/home/user/.netrc", "/home/user/project/trust.json"],
    argv: ["node", "--version"],
    uid: 1000,
    credentialTools: [
      "/usr/bin/secret-tool",
      "/usr/bin/gpg",
      "/home/user/.local/bin/hidden-credential-tool",
      "/opt/loom-secrets/hidden-by-protected-dir",
    ],
  });

  assert.equal(hasPair(args, "--ro-bind", "/"), true);
  assert.equal(hasPair(args, "--tmpfs", "/home"), true);
  assert.equal(hasPair(args, "--tmpfs", "/tmp"), true);
  assert.equal(hasPair(args, "--tmpfs", "/run/user/1000"), true);
  assert.equal(hasPair(args, "--tmpfs", "/run/dbus"), true);
  assert.ok(args.includes("--unshare-net"));
  assert.ok(args.includes("--die-with-parent"));
  assert.ok(args.includes("--new-session"));
  assert.equal(hasPair(args, "--tmpfs", "/opt/loom-secrets"), true);
  assert.equal(
    hasPair(args, "--tmpfs", "/home/user/.config/opencode/loomcode"),
    false,
    "paths under /home are hidden by tmpfs /home",
  );
  assert.ok(tripleIndex(args, "--ro-bind", "/dev/null", "/opt/loom-secret-file") >= 0);
  assert.equal(
    tripleIndex(args, "--ro-bind", "/dev/null", "/home/user/.netrc"),
    -1,
    "files under /home are hidden by tmpfs /home",
  );
  const deferredTrustFile = tripleIndex(
    args,
    "--ro-bind",
    "/dev/null",
    "/home/user/project/trust.json",
  );
  const cwdBindIndexForTrust = pairIndex(args, "--bind", "/home/user/project");
  assert.ok(deferredTrustFile > cwdBindIndexForTrust);
  assert.equal(
    hasPair(args, "--tmpfs", "/home/user/project/trust.json"),
    false,
    "protected files are hidden with /dev/null binds, not tmpfs",
  );
  assert.equal(hasPair(args, "--dir", "/home/user"), true);
  assert.equal(hasPair(args, "--dir", "/home/user/project"), true);
  assert.equal(hasPair(args, "--dir", "/tmp/loomcode-home"), true);
  assert.equal(hasPair(args, "--bind", "/home/user/project"), true);
  const cwdBind = pairIndex(args, "--bind", "/home/user/project");
  const homeBind = pairIndex(args, "--bind", "/tmp/loomcode-home");
  assert.ok(cwdBind >= 0 && homeBind >= 0);
  assert.ok(args[cwdBind + 2] === "/home/user/project");
  assert.ok(args[homeBind + 2] === "/tmp/loomcode-home");
  assert.ok(pairIndex(args, "--dir", "/home/user") < cwdBind);
  assert.ok(pairIndex(args, "--tmpfs", "/home") < cwdBind);
  assert.ok(pairIndex(args, "--tmpfs", "/tmp") < homeBind);
  assert.ok(
    args.some(
      (arg, index) =>
        arg === "--ro-bind" &&
        args[index + 1] === "/dev/null" &&
        args[index + 2] === "/usr/bin/secret-tool",
    ),
  );
  assert.ok(
    args.some(
      (arg, index) =>
        arg === "--ro-bind" &&
        args[index + 1] === "/dev/null" &&
        args[index + 2] === "/usr/bin/gpg",
    ),
  );
  assert.equal(
    tripleIndex(args, "--ro-bind", "/dev/null", "/home/user/.local/bin/hidden-credential-tool"),
    -1,
    "credential tools under hidden /home are already unavailable",
  );
  assert.equal(
    tripleIndex(args, "--ro-bind", "/dev/null", "/opt/loom-secrets/hidden-by-protected-dir"),
    -1,
    "credential tools inside protected paths are already unavailable",
  );
  const separator = args.indexOf("--");
  assert.ok(separator > 0);
  assert.deepEqual(args.slice(separator + 1), ["node", "--version"]);

  assert.throws(
    () =>
      coreSandbox.buildLinuxSandboxArgs({
        cwd: "relative",
        sandboxHome: "/tmp/home",
        protectedPaths: ["/opt/secret"],
        argv: ["echo"],
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  assert.throws(
    () =>
      coreSandbox.buildLinuxSandboxArgs({
        cwd: "/home/user/project",
        sandboxHome: "/tmp/home",
        protectedPaths: ["relative"],
        argv: ["echo"],
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  assert.throws(
    () =>
      coreSandbox.buildLinuxSandboxArgs({
        cwd: "/home/user/project",
        sandboxHome: "/tmp/home",
        protectedPaths: ["/opt/secret"],
        argv: [],
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );

  assert.throws(
    () =>
      coreSandbox.buildLinuxSandboxArgs({
        cwd: "/home/user/project",
        sandboxHome: "/tmp/home",
        protectedPaths: ["/opt/secret"],
        protectedFiles: "bad" as unknown as string[],
        argv: ["echo"],
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  assert.throws(
    () =>
      coreSandbox.buildLinuxSandboxArgs({
        cwd: "/home/user/project",
        sandboxHome: "/tmp/home",
        protectedPaths: ["/opt/secret"],
        baseTmpfsPaths: "bad" as unknown as string[],
        argv: ["echo"],
      }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );

  const filteredBaseArgs = coreSandbox.buildLinuxSandboxArgs({
    cwd: "/home/user/project",
    sandboxHome: "/tmp/loomcode-home",
    protectedPaths: ["/opt/loom-secrets"],
    baseTmpfsPaths: ["/tmp", "/home"],
    argv: ["node", "--version"],
    uid: 1000,
  });
  assert.equal(hasPair(filteredBaseArgs, "--tmpfs", "/tmp"), true);
  assert.equal(hasPair(filteredBaseArgs, "--tmpfs", "/home"), true);
  assert.equal(hasPair(filteredBaseArgs, "--tmpfs", "/run/user/1000"), false);
  assert.equal(hasPair(filteredBaseArgs, "--tmpfs", "/run/dbus"), false);

  const fileOnlyArgs = coreSandbox.buildLinuxSandboxArgs({
    cwd: "/opt/project",
    sandboxHome: "/var/tmp/loom-home",
    protectedPaths: [],
    protectedFiles: ["/opt/loom-secret-file"],
    argv: ["echo", "ok"],
  });
  assert.ok(tripleIndex(fileOnlyArgs, "--ro-bind", "/dev/null", "/opt/loom-secret-file") >= 0);
  assert.equal(
    fileOnlyArgs.some(
      (arg, index) => arg === "--tmpfs" && fileOnlyArgs[index + 1] === "/opt/loom-secret-file",
    ),
    false,
  );

  const runUserArgs = coreSandbox.buildLinuxSandboxArgs({
    cwd: "/run/user/1000/project",
    sandboxHome: "/tmp/loom-home",
    protectedPaths: ["/opt/secret"],
    baseTmpfsPaths: ["/tmp", "/run/user/1000"],
    argv: ["echo", "ok"],
  });
  const runUserDirIndex = pairIndex(runUserArgs, "--dir", "/run/user/1000/project");
  const runUserBindIndex = pairIndex(runUserArgs, "--bind", "/run/user/1000/project");
  assert.ok(runUserDirIndex >= 0 && runUserBindIndex > runUserDirIndex);

  const nestedBaseArgs = coreSandbox.buildLinuxSandboxArgs({
    cwd: "/tmp/loom/project",
    sandboxHome: "/tmp/loom-home",
    protectedPaths: ["/opt/secret"],
    baseTmpfsPaths: ["/tmp", "/tmp/loom"],
    argv: ["echo", "ok"],
  });
  assert.equal(hasPair(nestedBaseArgs, "--dir", "/tmp/loom/project"), true);
});

test("verification core validates check inputs, builds bound payloads, and computes safe evidence paths", async () => {
  const { coreVerification } = await loadSandboxModules();
  const baseInput = {
    checkName: "unit",
    argv: ["node", "--version"],
    cwd: "/tmp",
    timeoutMs: 1000,
    commitSha: GIT_A,
    baseCommitSha: GIT_B,
    treeKind: "subject",
    subjectTreeSha: GIT_C,
    runId: "run-1",
  };
  const normalized = coreVerification.validateVerificationCheckInput(baseInput);
  assert.equal(normalized.checkName, "unit");
  assert.equal(normalized.treeKind, "subject");
  assert.equal(normalized.boundTreeSha, GIT_C);
  assert.equal(normalized.candidateTreeSha, undefined);

  const candidate = coreVerification.validateVerificationCheckInput({
    ...baseInput,
    treeKind: "candidate",
    candidateTreeSha: GIT_D,
  });
  assert.equal(candidate.boundTreeSha, GIT_D);
  assert.equal(candidate.candidateTreeSha, GIT_D);

  const invalidInputs: unknown[] = [
    { ...baseInput, checkName: "Unit Test" },
    { ...baseInput, checkName: "" },
    { ...baseInput, runId: "../escape" },
    { ...baseInput, runId: "run/1" },
    { ...baseInput, commitSha: "short" },
    { ...baseInput, baseCommitSha: "A".repeat(40) },
    { ...baseInput, treeKind: "candidate" },
    { ...baseInput, treeKind: "other" },
    { ...baseInput, subjectTreeSha: "not-a-sha" },
    { ...baseInput, candidateTreeSha: "bad" },
    { ...baseInput, timeoutMs: 0 },
    { ...baseInput, argv: "node --version" },
  ];
  for (const input of invalidInputs) {
    assert.throws(
      () => coreVerification.validateVerificationCheckInput(input),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }

  assert.equal(
    coreVerification.verificationEvidencePath(GIT_C, "run-1"),
    `.loom/evidence/verification/${GIT_C}-run-1.json`,
  );
  assert.throws(
    () => coreVerification.verificationEvidencePath(GIT_C, "../run"),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  assert.throws(
    () => coreVerification.verificationEvidencePath("bad", "run-1"),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );

  const startedAt = "2026-12-19T10:00:00.000Z";
  const finishedAt = "2026-12-19T10:00:01.000Z";
  const successRun = {
    exitCode: 0,
    signal: null,
    stdout: "ok\n",
    stderr: "",
    outputSummary: "ok\n",
    timedOut: false,
    aborted: false,
    truncated: false,
    durationMs: 1000,
    startedAt,
    finishedAt,
  };
  const subjectPayload = coreVerification.buildVerificationPayload({
    ...normalized,
    run: successRun,
  });
  assert.equal(subjectPayload.checkName, "unit");
  assert.deepEqual(subjectPayload.command, ["node", "--version"]);
  assert.equal(subjectPayload.exitCode, 0);
  assert.equal(subjectPayload.passed, true);
  assert.equal(subjectPayload.treeKind, "subject");
  assert.equal(subjectPayload.boundTreeSha, GIT_C);
  assert.equal(subjectPayload.subjectTreeSha, GIT_C);
  assert.equal("candidateTreeSha" in subjectPayload, false);
  assert.equal(subjectPayload.commitSha, GIT_A);
  assert.equal(subjectPayload.baseCommitSha, GIT_B);
  assert.equal(subjectPayload.startedAt, startedAt);
  assert.equal(subjectPayload.finishedAt, finishedAt);
  assert.equal(subjectPayload.runId, "run-1");

  const candidatePayload = coreVerification.buildVerificationPayload({
    ...candidate,
    run: successRun,
  });
  assert.equal(candidatePayload.boundTreeSha, GIT_D);
  assert.equal(candidatePayload.subjectTreeSha, GIT_C);
  assert.equal(candidatePayload.candidateTreeSha, GIT_D);

  const failedPayload = coreVerification.buildVerificationPayload({
    ...normalized,
    run: {
      ...successRun,
      exitCode: 7,
      outputSummary: "GITHUB_TOKEN=ghp_secretsecretsecret failed\n",
    },
  });
  assert.equal(failedPayload.passed, false);
  assert.equal(failedPayload.exitCode, 7);
  assert.equal(String(failedPayload.outputSummary).includes("ghp_secretsecretsecret"), false);

  const signalledPayload = coreVerification.buildVerificationPayload({
    ...normalized,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGTERM",
      outputSummary: "",
    },
  });
  assert.equal(signalledPayload.passed, false);
  assert.equal(typeof signalledPayload.exitCode, "number");
  assert.notEqual(signalledPayload.exitCode, 0);
  assert.match(String(signalledPayload.outputSummary), /SIGTERM/);

  const timedOutPayload = coreVerification.buildVerificationPayload({
    ...normalized,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      outputSummary: "partial",
    },
  });
  assert.equal(timedOutPayload.passed, false);
  assert.match(String(timedOutPayload.outputSummary), /timed out/i);
  assert.match(String(timedOutPayload.outputSummary), /partial/);

  const abortedPayload = coreVerification.buildVerificationPayload({
    ...normalized,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGKILL",
      aborted: true,
      outputSummary: "partial",
    },
  });
  assert.equal(abortedPayload.passed, false);
  assert.match(String(abortedPayload.outputSummary), /abort/i);

  for (const failedRun of [
    { ...successRun, exitCode: 0, timedOut: true, outputSummary: "zero-timeout" },
    { ...successRun, exitCode: 0, aborted: true, outputSummary: "zero-abort" },
    { ...successRun, exitCode: 0, signal: "SIGTERM", outputSummary: "zero-signal" },
  ]) {
    const normalizedFailed = coreVerification.buildVerificationPayload({
      ...normalized,
      run: failedRun,
    });
    assert.equal(normalizedFailed.passed, false);
    assert.equal(typeof normalizedFailed.exitCode, "number");
    assert.notEqual(normalizedFailed.exitCode, 0);
  }

  const deduplicated = coreVerification.buildVerificationPayload({
    ...normalized,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGKILL",
      aborted: true,
      outputSummary: "[aborted]",
    },
  });
  assert.equal(deduplicated.outputSummary, "[aborted]\n[signal SIGKILL]");

  const bounded = coreVerification.buildVerificationPayload({
    ...normalized,
    maxOutputBytes: 16,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      outputSummary: "partial output",
    },
  });
  assert.ok(String(bounded.outputSummary).length <= 16);
  assert.match(String(bounded.outputSummary), /timed out/i);

  const emptyOutput = coreVerification.buildVerificationPayload({
    ...normalized,
    maxOutputBytes: 32,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      outputSummary: "",
    },
  });
  assert.equal(emptyOutput.outputSummary, "[timed out] [signal SIGKILL]");

  const markerOnlyBudget = coreVerification.buildVerificationPayload({
    ...normalized,
    maxOutputBytes: 12,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      outputSummary: "hello",
    },
  });
  assert.equal(markerOnlyBudget.outputSummary, "[timed out]");

  const tooSmallForMarker = coreVerification.buildVerificationPayload({
    ...normalized,
    maxOutputBytes: 5,
    run: {
      ...successRun,
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      outputSummary: "",
    },
  });
  assert.equal(tooSmallForMarker.outputSummary, "[time");
});

test("sandbox core validation covers malformed signal-like values and profile edge cases", async () => {
  const { coreSandbox } = await loadSandboxModules();
  const invalidSignals: unknown[] = [
    "not-a-signal",
    { aborted: "no", addEventListener: () => undefined, removeEventListener: () => undefined },
    { aborted: false, addEventListener: 1, removeEventListener: () => undefined },
    { aborted: false, addEventListener: () => undefined, removeEventListener: 1 },
  ];
  for (const signal of invalidSignals) {
    assert.throws(
      () =>
        coreSandbox.validateSandboxRequest({
          argv: ["echo"],
          cwd: "/tmp",
          timeoutMs: 1000,
          signal,
        }),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }

  for (const options of [
    null,
    {},
    { protectedPaths: ["/tmp/ok"], credentialTools: "bad" },
    { protectedPaths: ["/tmp/ok"], credentialTools: [] },
    { protectedPaths: ["/tmp/ok"], machServices: [] },
    { protectedPaths: ["/tmp/ok"], machServices: "bad" },
  ]) {
    assert.throws(
      () =>
        coreSandbox.buildMacSandboxProfile(
          options as unknown as {
            protectedPaths: string[];
            credentialTools?: string[];
          },
        ),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }

  const defaultLinuxArgs = coreSandbox.buildLinuxSandboxArgs({
    cwd: "/opt/project",
    sandboxHome: "/var/tmp/loom-home",
    protectedPaths: ["/opt/secret"],
    argv: ["/bin/echo", "ok"],
  });
  assert.equal(hasPair(defaultLinuxArgs, "--bind", "/opt/project"), true);
  assert.equal(hasPair(defaultLinuxArgs, "--bind", "/var/tmp/loom-home"), true);
  assert.equal(hasPair(defaultLinuxArgs, "--dir", "/opt/project"), false);
  assert.equal(hasPair(defaultLinuxArgs, "--tmpfs", "/opt/secret"), true);
  assert.deepEqual(defaultLinuxArgs.slice(defaultLinuxArgs.indexOf("--") + 1), ["/bin/echo", "ok"]);

  const nestedProtectedArgs = coreSandbox.buildLinuxSandboxArgs({
    cwd: "/home/user/project",
    sandboxHome: "/tmp/loom-home",
    protectedPaths: ["/home/user/project/.secret", "/tmp/loom-home/secret"],
    argv: ["echo", "ok"],
  });
  const cwdBindIndex = pairIndex(nestedProtectedArgs, "--bind", "/home/user/project");
  const nestedTmpfsIndex = pairIndex(nestedProtectedArgs, "--tmpfs", "/home/user/project/.secret");
  assert.ok(cwdBindIndex >= 0 && nestedTmpfsIndex > cwdBindIndex);
  const homeBindIndex = pairIndex(nestedProtectedArgs, "--bind", "/tmp/loom-home");
  const homeTmpfsIndex = pairIndex(nestedProtectedArgs, "--tmpfs", "/tmp/loom-home/secret");
  assert.ok(homeBindIndex >= 0 && homeTmpfsIndex > homeBindIndex);

  for (const options of [
    null,
    {},
    {
      cwd: "/home/user/project",
      sandboxHome: "/tmp/home",
      protectedPaths: ["/opt/secret"],
      argv: ["echo"],
      uid: -1,
    },
    {
      cwd: "/home/user/project",
      sandboxHome: "/tmp/home",
      protectedPaths: ["/opt/secret"],
      argv: ["echo"],
      credentialTools: "bad",
    },
  ]) {
    assert.throws(
      () =>
        coreSandbox.buildLinuxSandboxArgs(
          options as unknown as {
            cwd: string;
            sandboxHome: string;
            protectedPaths: string[];
            argv: string[];
          },
        ),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }

  const env = coreSandbox.buildSandboxEnvironment(
    { PATH: "/bin", LANG: undefined, SECRET: "x" },
    "/tmp/sandbox-home",
  );
  assert.deepEqual(env, { HOME: "/tmp/sandbox-home", TMPDIR: "/tmp/sandbox-home", PATH: "/bin" });
});

test("verification core rejects malformed inputs and run results with path-specific errors", async () => {
  const { coreVerification } = await loadSandboxModules();
  const baseInput = {
    checkName: "unit",
    argv: ["node", "--version"],
    cwd: "/tmp",
    timeoutMs: 1000,
    commitSha: GIT_A,
    baseCommitSha: GIT_B,
    treeKind: "subject",
    subjectTreeSha: GIT_C,
    runId: "run-1",
  };
  assert.throws(
    () => coreVerification.validateVerificationCheckInput(null),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  assert.throws(
    () => coreVerification.validateVerificationCheckInput({ ...baseInput, extra: true }),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  const controller = new AbortController();
  const withSignal = coreVerification.validateVerificationCheckInput({
    ...baseInput,
    signal: controller.signal,
  });
  assert.equal(withSignal.signal, controller.signal);

  const successRun = {
    exitCode: 0,
    signal: null,
    stdout: "ok",
    stderr: "",
    outputSummary: "ok",
    timedOut: false,
    aborted: false,
    truncated: false,
    durationMs: 10,
    startedAt: "2026-12-19T10:00:00.000Z",
    finishedAt: "2026-12-19T10:00:01.000Z",
  };
  assert.throws(
    () => coreVerification.buildVerificationPayload(null as never),
    (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
  );
  const invalidRuns: unknown[] = [
    null,
    { ...successRun, exitCode: "0" },
    { ...successRun, exitCode: 1.25 },
    { ...successRun, signal: "" },
    { ...successRun, signal: 7 },
    { ...successRun, stdout: 123 },
    { ...successRun, timedOut: "no" },
    { ...successRun, durationMs: Number.POSITIVE_INFINITY },
    { ...successRun, durationMs: "10" },
  ];
  for (const run of invalidRuns) {
    assert.throws(
      () => coreVerification.buildVerificationPayload({ ...withSignal, run }),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }
  const truncated = coreVerification.buildVerificationPayload({
    ...baseInput,
    run: { ...successRun, truncated: true, outputSummary: "" },
  });
  assert.equal(truncated.outputSummary, "[truncated]");
  const withSignalPayload = coreVerification.buildVerificationPayload({
    ...baseInput,
    signal: controller.signal,
    run: successRun,
  });
  assert.equal(withSignalPayload.passed, true);
});

test("VerificationEvidenceProducer requires runner, keys, and workspace ports", async () => {
  const { verificationProducer } = await loadSandboxModules();
  const Ctor = verificationProducer.VerificationEvidenceProducer;
  const invalidOptions: unknown[] = [
    null,
    [],
    {},
    { runner: { run: () => undefined } },
    { runner: { run: () => undefined }, keys: { signPlugin: () => undefined } },
    {
      runner: { run: () => undefined },
      keys: { signPlugin: () => undefined },
      workspace: {},
    },
  ];
  for (const options of invalidOptions) {
    assert.throws(
      () => new Ctor(options as never),
      (error: unknown) => assertSandboxError(error, "SANDBOX_INVALID"),
    );
  }
  const valid = new Ctor({
    runner: { run: () => Promise.resolve({}) },
    keys: { signPlugin: () => Promise.resolve({}) },
    workspace: { writeFile: () => Promise.resolve("") },
  } as never);
  assert.equal(typeof valid.runCheck, "function");
});

test("sandbox error classes fill default codes, paths, and next actions", async () => {
  const errors = await loadCoreModule<{
    SandboxError: new (
      message: string,
      options: { path: string; code?: string; nextAction?: string },
    ) => Error & { code: string; path: string; nextAction: string };
    SandboxUnavailableError: new (
      message: string,
      options?: { path?: string; nextAction?: string },
    ) => Error & { code: string; path: string; nextAction: string };
  }>("src/core/errors.ts");
  const invalid = new errors.SandboxError("bad request", { path: "sandbox.request" });
  assert.equal(invalid.code, "SANDBOX_INVALID");
  assert.equal(invalid.path, "sandbox.request");
  assert.ok(invalid.nextAction.length > 0);
  const unavailable = new errors.SandboxUnavailableError("no sandbox");
  assert.equal(unavailable.code, "SANDBOX_UNAVAILABLE");
  assert.equal(unavailable.path, "sandbox");
  assert.ok(unavailable.nextAction.length > 0);
  const custom = new errors.SandboxUnavailableError("custom", {
    path: "sandbox.custom",
    nextAction: "Install the sandbox.",
  });
  assert.equal(custom.path, "sandbox.custom");
  assert.equal(custom.nextAction, "Install the sandbox.");
});
