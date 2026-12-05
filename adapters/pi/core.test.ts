import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import type { CoreExec } from "./core.ts";
import { packageRoot, runCore } from "./core.ts";

function fakeExec(
  result: { stdout: string; stderr: string; code: number },
  calls: { file: string; args: string[]; cwd: string }[] = [],
): CoreExec {
  return async (file, args, options) => {
    calls.push({ file, args, cwd: options.cwd });
    return result;
  };
}

test("packageRoot resolves the repository that owns scripts/loom.py", () => {
  assert.ok(existsSync(resolve(packageRoot(), "scripts", "loom.py")));
});

test("the package manifest loads index.ts as the pi extension", () => {
  const manifest = JSON.parse(
    readFileSync(resolve(packageRoot(), "adapters", "pi", "package.json"), "utf8"),
  );
  assert.deepEqual(manifest.pi.extensions, ["./index.ts"]);
});

test("runCore invokes scripts/loom.py in the target project cwd", async () => {
  const calls: { file: string; args: string[]; cwd: string }[] = [];
  const result = await runCore(["status"], {
    cwd: "/tmp/project",
    exec: fakeExec({ stdout: "stage: build\n", stderr: "", code: 0 }, calls),
  });

  assert.equal(result.ok, true);
  assert.equal(result.stdout, "stage: build");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, process.env.PYTHON ?? "python3");
  assert.ok(calls[0].args[0].endsWith("scripts/loom.py"));
  assert.deepEqual(calls[0].args.slice(1), ["status"]);
  assert.equal(calls[0].cwd, "/tmp/project");
});

test("runCore passes stdin through to the core", async () => {
  const exec: CoreExec = async (_file, _args, options) => {
    assert.equal(options.input, '{"protocol":1}');
    return { stdout: '{"decision":"allow"}', stderr: "", code: 0 };
  };
  const result = await runCore(["hook"], { cwd: "/tmp", input: '{"protocol":1}', exec });
  assert.equal(result.ok, true);
  assert.deepEqual(result.decision, { decision: "allow" });
});

test("runCore reports non-zero exits without throwing", async () => {
  const result = await runCore(["gate", "docs/requirements.md"], {
    cwd: "/tmp",
    exec: fakeExec({ stdout: "", stderr: "docs/requirements.md: Status is Draft", code: 1 }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 1);
  assert.equal(result.error, "docs/requirements.md: Status is Draft");
});

test("runCore reports an exec failure without throwing", async () => {
  const exec: CoreExec = async () => {
    throw new Error("python3 not found");
  };
  const result = await runCore(["status"], { cwd: "/tmp", exec });
  assert.equal(result.ok, false);
  assert.equal(result.error, "core invocation failed: python3 not found");
});

test("runCore names an exec timeout instead of a bare exit code", async () => {
  const exec: CoreExec = async () => ({ stdout: "", stderr: "", code: 124, timedOut: true });
  const result = await runCore(["hook"], { cwd: "/tmp", timeoutMs: 900_000, exec });
  assert.equal(result.ok, false);
  assert.equal(result.code, 124);
  assert.equal(result.error, "core timed out after 900s");
});

test("runCore rejects malformed hook output", async () => {
  const result = await runCore(["hook"], {
    cwd: "/tmp",
    exec: fakeExec({ stdout: "not json", stderr: "", code: 0 }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.error, "malformed core output: expected one JSON decision");
});

test("runCore rejects parseable hook output that is not a valid decision", async () => {
  for (const stdout of [
    "",
    "not json",
    "null",
    "42",
    "[]",
    "{}",
    '{"decision":"nope"}',
    '{"decision":"block"}',
    '{"decision":"block","reason":""}',
    '{"decision":"transform"}',
    '{"decision":"transform","text":""}',
    '{"decision":"allow","report":1}',
    '{"decision":"allow","junk":1}',
  ]) {
    const result = await runCore(["hook"], {
      cwd: "/tmp",
      exec: fakeExec({ stdout, stderr: "", code: 0 }),
    });
    assert.equal(result.ok, false, stdout);
    assert.equal(result.error, "malformed core output: expected one JSON decision");
  }
});

test("runCore accepts every valid hook decision shape", async () => {
  for (const stdout of [
    '{"decision":"allow"}',
    '{"decision":"allow","report":"table"}',
    '{"decision":"block","reason":"only humans approve"}',
    '{"decision":"transform","text":"approve"}',
    '{"decision":"inject","text":"status"}',
  ]) {
    const result = await runCore(["hook"], {
      cwd: "/tmp",
      exec: fakeExec({ stdout, stderr: "", code: 0 }),
    });
    assert.equal(result.ok, true, stdout);
    assert.deepEqual(result.decision, JSON.parse(stdout));
  }
});

test("runCore executes the real core against a project through defaultExec", async () => {
  const root = mkdtempSync(join(tmpdir(), "loom-pi-"));
  try {
    writeFileSync(join(root, ".loom"), "language: English\nci: yes\nstop-after-slice: yes\n");
    for (const path of ["docs/requirements.md", "docs/architecture.md", "docs/backlog.md"]) {
      const document = join(root, path);
      mkdirSync(dirname(document), { recursive: true });
      writeFileSync(document, "# Document\n\nStatus: Approved\n");
    }

    const status = await runCore(["status"], { cwd: root, timeoutMs: 5000 });
    assert.equal(status.ok, true, status.error);
    assert.match(status.stdout, /^stage: build/m);
    assert.match(status.stdout, /gate docs\/requirements.md: Approved/);

    const hook = await runCore(["hook"], {
      cwd: root,
      timeoutMs: 5000,
      input: JSON.stringify({ protocol: 1, kind: "session_start", cwd: root }),
    });
    assert.equal(hook.ok, true, hook.error);
    assert.deepEqual(hook.decision, { decision: "allow" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("runCore renders a stage prompt and reports a closed prerequisite gate", async () => {
  const root = mkdtempSync(join(tmpdir(), "loom-stage-core-"));
  try {
    writeFileSync(join(root, ".loom"), "language: English\nci: yes\nstop-after-slice: yes\n");
    for (const path of ["docs/requirements.md", "docs/architecture.md", "docs/backlog.md"]) {
      const document = join(root, path);
      mkdirSync(dirname(document), { recursive: true });
      writeFileSync(document, "# Document\n\nStatus: Approved\n");
    }

    const rendered = await runCore(["stage", "spec", "Focus on users"], {
      cwd: root,
      timeoutMs: 5000,
    });
    assert.equal(rendered.ok, true, rendered.error);
    assert.match(rendered.stdout, /# Spec stage/);
    assert.ok(rendered.stdout.includes(packageRoot()));
    assert.ok(!rendered.stdout.includes("{{PACKAGE_ROOT}}"));
    assert.ok(rendered.stdout.endsWith("Focus on users"));

    writeFileSync(
      join(root, "docs", "architecture.md"),
      "# Architecture\n\nStatus: Draft\n",
    );
    const closed = await runCore(["stage", "build"], { cwd: root, timeoutMs: 5000 });
    assert.equal(closed.ok, false);
    assert.match(closed.error ?? "", /design stage/);
    assert.match(closed.error ?? "", /docs\/architecture\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
