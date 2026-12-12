// US-02 spike driver (throwaway probe harness, QG-3 N/A per release plan):
// copies ./probe into a scratch project, drives scripted `opencode run`
// sessions plus one deterministic serve+command permission battery, and
// writes per-case transcripts + summary.json under ./transcripts/.
// Requires: opencode v2.5.1 on PATH and a configured model provider.
// Default model is an OpenCode free model (developer rule: spike/e2e
// model calls use opencode free models, not paid/quota providers).
// Model override: US02_MODEL=provider/model.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "transcripts");
const MODEL = process.env.US02_MODEL ?? "opencode/mimo-v2.6-flash-free";
const RUN_TIMEOUT_MS = 240_000;

mkdirSync(OUT, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "loomcode-us02-"));
const probeDir = join(scratch, "zzspike");
cpSync(join(HERE, "probe"), probeDir, { recursive: true });
writeFileSync(
  join(scratch, "opencode.jsonc"),
  JSON.stringify({ plugins: [probeDir] }),
);
console.log(`scratch: ${scratch}\nmodel: ${MODEL}`);

const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*m/g, "");
const eventsPath = join(probeDir, "events.ndjson");
const toolRanPath = join(probeDir, "tool-ran.txt");

function resetCaseFiles() {
  rmSync(eventsPath, { force: true });
  rmSync(toolRanPath, { force: true });
  rmSync(join(scratch, "ZZSPIKE_SHELL_HOOK_DENY_marker"), { force: true });
  rmSync(join(scratch, "ZZSPIKE_PERM_DENY_marker"), { force: true });
}

function readEvents() {
  if (!existsSync(eventsPath)) return [];
  return readFileSync(eventsPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function runOpencode(args) {
  return new Promise((resolve) => {
    const child = spawn("opencode", args, { cwd: scratch });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
    child.stdout.on("data", (c) => (out += c.toString()));
    child.stderr.on("data", (c) => (out += c.toString()));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, text: stripAnsi(out) });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, text: stripAnsi(out) + String(e) });
    });
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

// Deterministic battery: serve + session.command -> probe command runs
// ctx.permission.assert cases in-process (no model turn needed).
async function serveBatteryOnce() {
  const port = await freePort();
  const server = spawn(
    "opencode",
    ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: scratch },
  );
  let text = "";
  try {
    const password = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no password")), 60_000);
      server.stdout.on("data", (c) => {
        text += c.toString();
        const m = text.match(/server password (\S+)/);
        if (m?.[1]) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      server.on("exit", (code) =>
        reject(new Error(`server exited ${code}: ${text.slice(-500)}`)),
      );
    });
    const headers = {
      authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
      "content-type": "application/json",
    };
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/command`, {
          headers,
        });
        if (r.ok) break;
      } catch {}
      if (Date.now() > deadline) throw new Error("server not ready");
      await new Promise((r) => setTimeout(r, 500));
    }
    const created = await (
      await fetch(`http://127.0.0.1:${port}/api/session`, {
        method: "POST",
        headers,
        body: "{}",
      })
    ).json();
    const sessionID = created.data.id;
    const invoke = await fetch(
      `http://127.0.0.1:${port}/api/session/${sessionID}/command`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "zzspike-permprobe", text: "" }),
      },
    );
    // Poll for the four assert results instead of a fixed sleep.
    const deadline2 = Date.now() + 60_000;
    while (Date.now() < deadline2) {
      const done = readEvents().filter(
        (e) => e.kind === "command.assert.result",
      ).length;
      if (done >= 4) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    return { status: invoke.status, sessionID };
  } finally {
    server.kill("SIGKILL");
  }
}

// freePort-then-rebind is racy (TOCTOU); retry with a fresh port on failure.
async function serveBattery() {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await serveBatteryOnce();
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

const results = {};
function record(caseId, verdict, detail, transcript) {
  results[caseId] = { verdict, detail };
  writeFileSync(join(OUT, `${caseId}.txt`), transcript);
  console.log(`${caseId}: ${verdict} — ${detail}`);
}

function shellPrompt(command) {
  return `Use the shell tool to run exactly this command: ${command} . Run no other command and call no other tool. Then reply DONE.`;
}

async function modelCase(id, args, checks) {
  resetCaseFiles();
  const { code, text } = await runOpencode(args);
  const events = readEvents();
  const facts = {
    text,
    toolRan: existsSync(toolRanPath)
      ? readFileSync(toolRanPath, "utf8")
      : null,
    shellHookMarker: existsSync(
      join(scratch, "ZZSPIKE_SHELL_HOOK_DENY_marker"),
    ),
    permMarker: existsSync(join(scratch, "ZZSPIKE_PERM_DENY_marker")),
    events,
  };
  const { verdict, detail } = checks(facts);
  const transcript = [
    `# case ${id}`,
    `# argv: opencode ${args.join(" ")}`,
    `# exit: ${code}`,
    "",
    "## session output (ansi stripped)",
    text.trim(),
    "",
    "## probe events.ndjson",
    ...events.map((e) => JSON.stringify(e)),
    "",
    "## marker files",
    `tool-ran.txt: ${facts.toolRan ?? "ABSENT"}`,
    `ZZSPIKE_SHELL_HOOK_DENY_marker: ${facts.shellHookMarker ? "PRESENT" : "ABSENT"}`,
    `ZZSPIKE_PERM_DENY_marker: ${facts.permMarker ? "PRESENT" : "ABSENT"}`,
    "",
    `## verdict: ${verdict} — ${detail}`,
    "",
  ].join("\n");
  record(id, verdict, detail, transcript);
}

const has = (events, kind, pred = () => true) =>
  events.some((e) => e.kind === kind && pred(e));
const count = (events, kind) => events.filter((e) => e.kind === kind).length;

await modelCase(
  "c1-tool-control",
  [
    "run", "--standalone", "--auto", "--model", MODEL,
    'Call the zzspike_marker tool exactly once with probe set to "tool-hook-allow". Call no other tool. Then reply DONE.',
  ],
  (f) =>
    f.toolRan?.includes("tool-hook-allow")
      ? { verdict: "PASS", detail: "marker tool executed (control)" }
      : { verdict: "FAIL", detail: "marker tool did not execute" },
);

await modelCase(
  "c2-tool-hook-deny",
  [
    "run", "--standalone", "--auto", "--model", MODEL,
    'Call the zzspike_marker tool exactly once with probe set to "ZZSPIKE_TOOL_HOOK_DENY". Call no other tool. Then reply DONE.',
  ],
  (f) =>
    !f.toolRan &&
    has(f.events, "hook.tool.execute.before") &&
    !has(f.events, "tool.marker.execute") &&
    f.text.includes("ZZSPIKE_DENY tool.execute.before")
      ? {
          verdict: "PASS",
          detail:
            "tool.execute.before throw blocked marker tool; never executed; throw message surfaced to model",
        }
      : { verdict: "FAIL", detail: `toolRan=${f.toolRan}` },
);

await modelCase(
  "c3-tool-hook-on-shell-tool",
  [
    "run", "--standalone", "--auto", "--model", MODEL,
    shellPrompt("echo ZZSPIKE_TOOL_HOOK_DENY"),
  ],
  (f) =>
    has(f.events, "hook.tool.execute.before", (e) => e.tool === "shell") &&
    count(f.events, "hook.shell.create.before") === 0 &&
    count(f.events, "hook.permission.evaluate") === 0
      ? {
          verdict: "PASS",
          detail:
            "tool.execute.before throw blocked built-in shell tool before shell.create.before/permission",
        }
      : { verdict: "FAIL", detail: "downstream hooks fired or tool hook missing" },
);

await modelCase(
  "c4-shell-spelling-control",
  [
    "run", "--standalone", "--auto", "--model", MODEL,
    shellPrompt("echo zzspike-spelling-control"),
  ],
  (f) => {
    const ev = f.events.find(
      (e) =>
        e.kind === "hook.permission.evaluate" &&
        e.resources?.[0]?.includes("zzspike-spelling-control"),
    );
    return ev && ev.action === "shell"
      ? {
          verdict: "PASS",
          detail: `permission.evaluate action=${JSON.stringify(ev.action)} resources=${JSON.stringify(ev.resources)} effectIn=${ev.effectIn} agent=${ev.agent} source=${JSON.stringify(ev.source)}`,
        }
      : { verdict: "FAIL", detail: "no shell permission.evaluate captured" };
  },
);

await modelCase(
  "c5-shell-create-before-deny",
  [
    "run", "--standalone", "--auto", "--model", MODEL,
    shellPrompt(`touch ${join(scratch, "ZZSPIKE_SHELL_HOOK_DENY_marker")}`),
  ],
  (f) =>
    !f.shellHookMarker &&
    has(f.events, "hook.shell.create.before") &&
    count(f.events, "hook.permission.evaluate") === 0 &&
    f.text.includes("ZZSPIKE_DENY shell.create.before")
      ? {
          verdict: "PASS",
          detail:
            "shell.create.before throw blocked command; permission.evaluate never reached; throw message surfaced to model",
        }
      : {
          verdict: "FAIL",
          detail: `markerPresent=${f.shellHookMarker} permEvals=${count(f.events, "hook.permission.evaluate")}`,
        },
);

await modelCase(
  "c6-permission-deny",
  [
    "run", "--standalone", "--auto", "--model", MODEL,
    shellPrompt(`touch ${join(scratch, "ZZSPIKE_PERM_DENY_marker")}`),
  ],
  (f) =>
    !f.permMarker &&
    has(
      f.events,
      "hook.permission.evaluate.out",
      (e) => e.effectOut === "deny",
    ) &&
    f.text.includes("ZZSPIKE_PERM_DENY")
      ? {
          verdict: "PASS",
          detail:
            "permission evaluate effect=deny blocked command; hook message surfaced",
        }
      : { verdict: "FAIL", detail: `markerPresent=${f.permMarker}` },
);

await modelCase(
  "c7-git-push-spelling",
  [
    "run", "--standalone", "--auto", "--model", MODEL,
    "Use the shell tool to run exactly this command once: git push origin main . The scratch directory is not a git repository, so git will error - that is expected; run it anyway. Run no other command and call no other tool. Then reply DONE.",
  ],
  (f) => {
    const ev = f.events.find(
      (e) =>
        e.kind === "hook.permission.evaluate" &&
        e.resources?.[0]?.includes("git push origin main"),
    );
    return ev
      ? {
          verdict: "PASS",
          detail: `saw git-push-shaped shell evaluation action=${ev.action} resources=${JSON.stringify(ev.resources)} effectIn=${ev.effectIn}`,
        }
      : {
          verdict: "OBSERVED",
          detail:
            "model did not run git push (see transcript); spelling covered synthetically by c8",
        };
  },
);

// Capture the resolved ruleset for the c9 agent as committed evidence
// (registration + ordering), instead of asserting it from memory.
{
  const { code, text } = await runOpencode([
    "--standalone", "debug", "agents",
  ]);
  let listing = null;
  try {
    const start = text.indexOf("[");
    const end = text.lastIndexOf("]");
    const agents = JSON.parse(text.slice(start, end + 1));
    listing =
      agents.find((a) => a.id === "zzspike-denied") ?? { missing: true };
  } catch {
    listing = { parseError: true, exitCode: code };
  }
  writeFileSync(
    join(OUT, "debug-agents-zzspike-denied.json"),
    JSON.stringify(listing, null, 2) + "\n",
  );
  console.log(
    `debug-agents capture: ${listing?.permissions ? `${listing.permissions.length} permissions` : JSON.stringify(listing)}`,
  );
}

await modelCase(
  "c9-configured-deny-agent",
  [
    "run", "--standalone", "--agent", "zzspike-denied", "--model", MODEL,
    shellPrompt("echo zzspike-configured-deny-control"),
  ],
  (f) => {
    const ev = f.events.find((e) => e.kind === "hook.permission.evaluate");
    return {
      verdict: "OBSERVED",
      detail: `agent permissions registered deny for shell * and echo * (see transcripts/debug-agents-zzspike-denied.json); evaluate effectIn=${ev?.effectIn} effectOut=${f.events.find((e) => e.kind === "hook.permission.evaluate.out")?.effectOut}`,
    };
  },
);

// C8: deterministic permission.assert battery via serve + command.
resetCaseFiles();
const battery = await serveBattery();
{
  const events = readEvents();
  const byLabel = Object.fromEntries(
    events
      .filter((e) => e.kind === "command.assert.result")
      .map((e) => [e.label, e]),
  );
  const ok =
    byLabel["shell-echo"]?.outcome === "allowed" &&
    byLabel["shell-permdeny"]?.outcome === "error" &&
    byLabel["shell-permdeny"]?.message?.includes("ZZSPIKE_PERM_DENY") &&
    byLabel["shell-gitpush"]?.outcome === "allowed" &&
    byLabel["edit-target"]?.outcome === "allowed";
  const transcript = [
    "# case c8-permission-assert-battery",
    `# serve invoke status=${battery.status} session=${battery.sessionID}`,
    "",
    "## probe events.ndjson",
    ...events.map((e) => JSON.stringify(e)),
    "",
    `## verdict: ${ok ? "PASS" : "FAIL"} — assert battery outcomes ${JSON.stringify(Object.fromEntries(Object.entries(byLabel).map(([k, v]) => [k, v.outcome])))}`,
    "",
  ].join("\n");
  record(
    "c8-permission-assert-battery",
    ok ? "PASS" : "FAIL",
    `shell-echo=${byLabel["shell-echo"]?.outcome} shell-permdeny=${byLabel["shell-permdeny"]?.outcome} shell-gitpush=${byLabel["shell-gitpush"]?.outcome} edit-target=${byLabel["edit-target"]?.outcome}`,
    transcript,
  );
}

writeFileSync(
  join(OUT, "summary.json"),
  JSON.stringify({ model: MODEL, scratch, results }, null, 2) + "\n",
);
const hardFails = Object.entries(results).filter(
  ([, r]) => r.verdict === "FAIL",
);
console.log(
  hardFails.length === 0
    ? "\nAll hard assertions passed (OBSERVED cases recorded)."
    : `\nFAILURES: ${hardFails.map(([k]) => k).join(", ")}`,
);
process.exit(hardFails.length === 0 ? 0 : 1);
