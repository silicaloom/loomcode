import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { repoRoot } from "../helpers/fixtures.ts";
import {
  assertTask006Error,
  loadTask006Modules,
  makeManualClock,
  type GuardPort,
  type LockLease,
  type LockOwner,
} from "../helpers/task006.ts";

async function tempDir(
  t: { after(fn: () => unknown): void },
  prefix = "loomcode-lock-",
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeSerializedGuard(): GuardPort & { calls: number } {
  let tail: Promise<unknown> = Promise.resolve();
  const guard = {
    calls: 0,
    withGuard<T>(operation: () => Promise<T> | T): Promise<T> {
      guard.calls += 1;
      const run = tail.then(() => operation());
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
  return guard;
}

const OWNER: LockOwner = { pid: 4242, host: "test-host" };

test("FileLockManager validates options and requires a real guard port", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  const { FileLockManager } = modules.fileLock;
  for (const options of [
    {},
    { lockDir: "", projectId: "loomcode-test" },
    { lockDir: dir, projectId: "" },
    { lockDir: dir, projectId: "../escape" },
    { lockDir: dir, projectId: "loomcode-test", leaseMs: 0 },
    { lockDir: dir, projectId: "loomcode-test", leaseMs: 1.5 },
    { lockDir: dir, projectId: "loomcode-test", ownerLiveness: "no" },
    { lockDir: dir, projectId: "loomcode-test", deriveActiveTask: 7 },
    { lockDir: dir, projectId: "loomcode-test", guard: {} },
    { lockDir: dir, projectId: "loomcode-test", clock: {} },
    { lockDir: dir, projectId: "loomcode-test", runIdGenerator: "x" },
  ]) {
    assert.throws(
      () => new FileLockManager(options),
      (error: unknown) => assertTask006Error(error, "LOCK_INVALID"),
    );
  }
  const manager = new FileLockManager({
    lockDir: dir,
    projectId: "loomcode-test",
    guard: makeSerializedGuard(),
    clock: makeManualClock(),
  });
  assert.equal(typeof manager.acquire, "function");
  assert.equal(typeof manager.renew, "function");
  assert.equal(typeof manager.release, "function");
  assert.equal(typeof manager.assertFencing, "function");
  assert.equal(typeof manager.runFenced, "function");
  assert.equal(typeof manager.inspect, "function");
  assert.equal(typeof manager.recoverStale, "function");
});

test("FileLockManager acquires, renews, fences, releases, and increments tokens atomically", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  const clock = makeManualClock("2026-12-19T10:00:00.000Z");
  const guard = makeSerializedGuard();
  let generated = 0;
  const manager = new modules.fileLock.FileLockManager({
    lockDir: dir,
    projectId: "loomcode-test",
    guard,
    clock,
    leaseMs: 10_000,
    hostname: "test-host",
    ownerLiveness: () => true,
    runIdGenerator: () => `run-${++generated}`,
  });

  const lease = await manager.acquire({ owner: OWNER, taskId: "task-006" });
  assert.equal(lease.token, 1);
  assert.equal(lease.record.fencingToken, 1);
  assert.equal(lease.record.runId, "run-1");
  assert.equal(lease.record.taskId, "task-006");
  assert.deepEqual(lease.record.owner, OWNER);
  assert.equal(lease.record.heartbeatAt, "2026-12-19T10:00:00.000Z");
  const lockText = await readFile(join(dir, "loomcode-test.lock"), "utf8");
  assert.deepEqual(JSON.parse(lockText), lease.record);
  assert.equal(await readFile(join(dir, "loomcode-test.fencing"), "utf8"), "1");
  const files = await readdir(dir);
  assert.equal(
    files.some((name) => name.includes(".tmp-")),
    false,
  );
  const inspected = await manager.inspect();
  assert.deepEqual(inspected.lock, lease.record);
  assert.equal(inspected.stale, false);

  await assert.rejects(
    () => manager.acquire({ owner: { pid: 9999, host: "test-host" }, taskId: "task-007" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD"),
  );
  await assert.rejects(
    () => manager.acquire({ owner: OWNER, taskId: "task-007", runId: "custom-run" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD"),
  );

  clock.advance(2500);
  const renewed = await manager.renew(1);
  assert.equal(renewed.token, 1);
  assert.equal(renewed.record.heartbeatAt, "2026-12-19T10:00:02.500Z");
  assert.equal(renewed.record.fencingToken, 1);

  const asserted = await manager.assertFencing(1);
  assert.equal(asserted.fencingToken, 1);
  await assert.rejects(
    () => manager.assertFencing(2),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );
  await assert.rejects(
    () => manager.renew(2),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );

  let ran = false;
  const fencedResult = await manager.runFenced(1, async () => {
    ran = true;
    return "ok";
  });
  assert.equal(ran, true);
  assert.equal(fencedResult, "ok");
  let rejectedRan = false;
  await assert.rejects(
    () =>
      manager.runFenced(2, () => {
        rejectedRan = true;
      }),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );
  assert.equal(rejectedRan, false);

  await assert.rejects(
    () => manager.release(2),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );
  assert.deepEqual((await manager.inspect()).lock, renewed.record);
  assert.equal(await manager.release(1), true);
  assert.equal(await manager.release(1), false);
  await assert.rejects(() => readFile(join(dir, "loomcode-test.lock"), "utf8"), { code: "ENOENT" });
  assert.equal((await manager.inspect()).lock, null);
  await assert.rejects(
    () => manager.renew(1),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );

  const next = await manager.acquire({ owner: OWNER, taskId: "task-006", runId: "custom-run" });
  assert.equal(next.token, 2);
  assert.equal(next.record.runId, "custom-run");
  assert.equal(await readFile(join(dir, "loomcode-test.fencing"), "utf8"), "2");
  assert.ok(guard.calls >= 12);
});

test("FileLockManager derives durable active task state and refuses concurrent starts", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  const clock = makeManualClock();
  const guard = makeSerializedGuard();
  let activeTask: Record<string, unknown> | null = {
    taskId: "task-001",
    state: "active",
    stale: false,
    branch: "task/task-001-baseline",
  };
  const manager = new modules.fileLock.FileLockManager({
    lockDir: dir,
    projectId: "loomcode-test",
    guard,
    clock,
    leaseMs: 5000,
    hostname: "test-host",
    ownerLiveness: () => true,
    deriveActiveTask: async () => activeTask as never,
  });

  await assert.rejects(
    () => manager.acquire({ owner: OWNER, taskId: "task-006" }),
    (error: unknown) => {
      assertTask006Error(error, "LOCK_HELD", /task-001/);
      assert.deepEqual(
        (error as { context?: Record<string, unknown> }).context?.activeTask,
        activeTask,
      );
      return true;
    },
  );
  assert.equal((await manager.inspect()).lock, null);

  activeTask = {
    taskId: "task-002",
    state: "cleanup-pending",
    stale: false,
    branch: "task/task-002-keys",
  };
  await assert.rejects(
    () => manager.acquire({ owner: OWNER, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD", /task-002/),
  );

  activeTask = { taskId: "task-003", state: "active", stale: true, branch: "task/task-003-git" };
  const lease = await manager.acquire({ owner: OWNER, taskId: "task-006" });
  assert.equal(lease.token, 1);
  await manager.release(lease.token);

  let deriveCalls = 0;
  const broken = new modules.fileLock.FileLockManager({
    lockDir: dir,
    projectId: "loomcode-test",
    guard,
    clock,
    leaseMs: 5000,
    hostname: "test-host",
    deriveActiveTask: async () => {
      deriveCalls += 1;
      throw new Error("durable state unavailable");
    },
  });
  await assert.rejects(
    () => broken.acquire({ owner: OWNER, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_IO", /durable state unavailable/),
  );
  assert.equal(deriveCalls, 1);
  assert.equal((await manager.inspect()).lock, null);
});

test("FileLockManager stale takeover requires expired heartbeat and inactive owner with a single winner", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  const clock = makeManualClock("2026-12-19T10:00:00.000Z");
  const guard = makeSerializedGuard();
  let ownerAlive = true;
  const makeManager = () =>
    new modules.fileLock.FileLockManager({
      lockDir: dir,
      projectId: "loomcode-test",
      guard,
      clock,
      leaseMs: 1000,
      hostname: "test-host",
      ownerLiveness: () => ownerAlive,
      runIdGenerator: () => "generated-run",
    });
  const first = makeManager();
  const initial = await first.acquire({ owner: OWNER, taskId: "task-001" });
  assert.equal(initial.token, 1);

  clock.advance(2000);
  const freshAfterExpiry = makeManager();
  await assert.rejects(
    () => freshAfterExpiry.acquire({ owner: { pid: 777, host: "test-host" }, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD"),
  );
  assert.equal((await first.inspect()).stale, false);

  ownerAlive = false;
  clock.set("2026-12-19T10:00:00.500Z");
  await assert.rejects(
    () => freshAfterExpiry.acquire({ owner: { pid: 777, host: "test-host" }, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD"),
  );

  clock.advance(1500);
  assert.equal((await first.inspect()).stale, true);
  const racers = [makeManager(), makeManager(), makeManager()];
  const results = await Promise.allSettled(
    racers.map((manager) =>
      manager.acquire({ owner: { pid: 800, host: "test-host" }, taskId: "task-006" }),
    ),
  );
  const fulfilled = results.filter(
    (result): result is PromiseFulfilledResult<LockLease> => result.status === "fulfilled",
  );
  const rejected = results.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 2);
  assert.equal(fulfilled[0].value.token, 2);
  assert.equal(fulfilled[0].value.record.taskId, "task-006");
  for (const failure of rejected) {
    assertTask006Error(failure.reason, "LOCK_HELD");
  }
  assert.equal(await readFile(join(dir, "loomcode-test.fencing"), "utf8"), "2");

  await assert.rejects(
    () => first.renew(1),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );
  await assert.rejects(
    () => first.release(1),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );
  await assert.rejects(
    () => first.runFenced(1, () => "stale"),
    (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
  );
  const current = await racers[0].inspect();
  assert.equal(current.lock?.fencingToken, 2);
  assert.equal(current.lock?.taskId, "task-006");
});

test("FileLockManager serializes renew/release against takeover in both orderings", async (t) => {
  const modules = await loadTask006Modules();
  for (const ordering of ["renew-first", "takeover-first"] as const) {
    const dir = await tempDir(t, `loomcode-lock-${ordering}-`);
    const clock = makeManualClock("2026-12-19T10:00:00.000Z");
    const guard = makeSerializedGuard();
    let ownerAlive = false;
    const makeManager = () =>
      new modules.fileLock.FileLockManager({
        lockDir: dir,
        projectId: "loomcode-test",
        guard,
        clock,
        leaseMs: 1000,
        hostname: "test-host",
        ownerLiveness: () => ownerAlive,
        runIdGenerator: () => "run",
      });
    const oldManager = makeManager();
    const oldLease = await oldManager.acquire({ owner: OWNER, taskId: "task-001" });
    clock.advance(2000);
    const newManager = makeManager();
    if (ordering === "renew-first") {
      ownerAlive = true;
      const renewal = await oldManager.renew(oldLease.token);
      assert.equal(renewal.token, oldLease.token);
      await assert.rejects(
        () => newManager.acquire({ owner: { pid: 900, host: "test-host" }, taskId: "task-006" }),
        (error: unknown) => assertTask006Error(error, "LOCK_HELD"),
      );
      assert.equal(await oldManager.release(oldLease.token), true);
    } else {
      const newLease = await newManager.acquire({
        owner: { pid: 900, host: "test-host" },
        taskId: "task-006",
      });
      assert.equal(newLease.token, 2);
      await assert.rejects(
        () => oldManager.renew(oldLease.token),
        (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
      );
      await assert.rejects(
        () => oldManager.release(oldLease.token),
        (error: unknown) => assertTask006Error(error, "LOCK_FENCING_MISMATCH"),
      );
      assert.equal((await newManager.inspect()).lock?.fencingToken, 2);
    }
  }
});

test("FileLockManager rejects corrupt lock/counter files and recovers only stale locks", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  const clock = makeManualClock();
  const guard = makeSerializedGuard();
  const manager = new modules.fileLock.FileLockManager({
    lockDir: dir,
    projectId: "loomcode-test",
    guard,
    clock,
    leaseMs: 1000,
    hostname: "test-host",
    ownerLiveness: () => false,
    runIdGenerator: () => "run",
  });

  await writeFile(join(dir, "loomcode-test.lock"), "{not json", "utf8");
  await assert.rejects(
    () => manager.inspect(),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID", /lock file/i),
  );
  await assert.rejects(
    () => manager.acquire({ owner: OWNER, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID"),
  );
  await assert.rejects(
    () => manager.recoverStale(),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID"),
  );
  await rm(join(dir, "loomcode-test.lock"));

  await writeFile(
    join(dir, "loomcode-test.lock"),
    JSON.stringify({
      runId: "run",
      taskId: "task-001",
      owner: OWNER,
      heartbeatAt: "not-a-date",
      fencingToken: 1,
    }),
    "utf8",
  );
  await assert.rejects(
    () => manager.acquire({ owner: OWNER, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID"),
  );
  await rm(join(dir, "loomcode-test.lock"));

  await writeFile(join(dir, "loomcode-test.fencing"), "not-a-number", "utf8");
  await assert.rejects(
    () => manager.acquire({ owner: OWNER, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID", /fencing/i),
  );
  await writeFile(join(dir, "loomcode-test.fencing"), "-3", "utf8");
  await assert.rejects(
    () => manager.acquire({ owner: OWNER, taskId: "task-006" }),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID", /fencing/i),
  );
  await writeFile(join(dir, "loomcode-test.fencing"), "0", "utf8");

  const lease = await manager.acquire({ owner: OWNER, taskId: "task-001" });
  assert.equal(lease.token, 1);
  assert.equal(await manager.recoverStale(), null);
  assert.equal((await manager.inspect()).lock?.taskId, "task-001");
  clock.advance(1500);
  const recovered = await manager.recoverStale();
  assert.equal(recovered?.taskId, "task-001");
  assert.equal((await manager.inspect()).lock, null);
  assert.equal(await readFile(join(dir, "loomcode-test.fencing"), "utf8"), "1");
  assert.equal(await manager.recoverStale(), null);
});

test("FileLockManager uses default liveness/hostname/clock/runId generation and tolerates dead PIDs", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  const guard = makeSerializedGuard();
  const manager = new modules.fileLock.FileLockManager({
    lockDir: dir,
    projectId: "loomcode-test",
    guard,
    leaseMs: 1000,
    clock: new modules.systemClock.SystemClock(),
  });
  const lease = await manager.acquire({
    owner: { pid: process.pid, host: hostname() },
    taskId: "task-006",
  });
  assert.ok(lease.record.runId.length > 0);
  assert.equal((await manager.inspect()).stale, false);
  assert.equal(await manager.release(lease.token), true);

  const deadLease = await manager.acquire({
    owner: { pid: 2_000_000_000, host: hostname() },
    taskId: "task-006",
  });
  assert.equal(deadLease.token, 2);
  await assert.rejects(
    () => manager.acquire({ owner: { pid: process.pid, host: hostname() }, taskId: "task-007" }),
    (error: unknown) => assertTask006Error(error, "LOCK_HELD"),
  );
  assert.equal((await manager.inspect()).stale, false);
});

test("FileGuard validates options, serializes concurrent guards, and releases after errors", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  assert.throws(
    () => new modules.fileLock.FileGuard({ guardPath: "" }),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID"),
  );
  assert.throws(
    () => new modules.fileLock.FileGuard({ guardPath: join(dir, "guard"), retryDelayMs: -1 }),
    (error: unknown) => assertTask006Error(error, "LOCK_INVALID"),
  );
  const guard = new modules.fileLock.FileGuard({
    guardPath: join(dir, "project.guard"),
    retryDelayMs: 2,
  });
  let active = 0;
  let maxActive = 0;
  const order: number[] = [];
  const first = guard.withGuard(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    order.push(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    active -= 1;
    return "first";
  });
  const second = guard.withGuard(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    order.push(2);
    active -= 1;
    return "second";
  });
  assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);
  assert.equal(maxActive, 1);
  assert.deepEqual(order, [1, 2]);

  await assert.rejects(
    () =>
      guard.withGuard(async () => {
        throw new Error("operation failed");
      }),
    /operation failed/,
  );
  assert.equal(await guard.withGuard(() => "recovered"), "recovered");
  const files = await readdir(dir);
  assert.ok(files.includes("project.guard"));
});

test("FileGuard is released by the OS when a child process crashes while holding the guard", async (t) => {
  const modules = await loadTask006Modules();
  const dir = await tempDir(t);
  const guardPath = join(dir, "crash.guard");
  const guard = new modules.fileLock.FileGuard({ guardPath, retryDelayMs: 5 });
  const fileLockUrl = pathToFileURL(join(repoRoot, "src/adapters/file-lock.ts")).href;
  const script = `
    import { FileGuard } from ${JSON.stringify(fileLockUrl)};
    const guard = new FileGuard({ guardPath: ${JSON.stringify(guardPath)}, retryDelayMs: 5 });
    await guard.withGuard(async () => {
      process.stdout.write("locked\\n");
      await new Promise(() => {});
    });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("child did not acquire guard")), 5000);
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      if (output.includes("locked")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once("exit", (code) => {
      if (!output.includes("locked")) {
        clearTimeout(timer);
        reject(new Error(`child exited before locking: ${String(code)}`));
      }
    });
  });

  let parentEntered = false;
  const parentGuard = guard.withGuard(() => {
    parentEntered = true;
    return "parent";
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(parentEntered, false);
  child.kill("SIGKILL");
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const result = await Promise.race([
    parentGuard,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("guard was not released after crash")), 5000),
    ),
  ]);
  assert.equal(result, "parent");
  assert.equal(parentEntered, true);
});
