// US-03 spike driver (throwaway probe harness, QG-3 N/A per release plan):
// copies ./probe into a scratch project with (a) local skills at candidate
// discovery locations, one colliding with the plugin-registered skill id,
// and (b) two config-file agents; drives deterministic serve+command
// batteries (skill list, permission.assert matrix, reviewer-session
// mechanics) in both the normal config environment and an isolated
// OPENCODE_CONFIG_DIR, plus scripted `opencode run` model cases.
// Requires: opencode v2.5.1 on PATH and a configured model provider.
// Default model is an OpenCode free model (developer rule: spike/e2e
// model calls use opencode free models, not paid/quota providers).
// Model override: US03_MODEL=provider/model.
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
const MODEL = process.env.US03_MODEL ?? "opencode/mimo-v2.6-flash-free";
const RUN_TIMEOUT_MS = 300_000;

mkdirSync(OUT, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "loomcode-us03-"));
const probeDir = join(scratch, "zz03probe");
cpSync(join(HERE, "probe"), probeDir, { recursive: true });
const cleanCfg = join(scratch, "clean-config");
mkdirSync(cleanCfg, { recursive: true });
writeFileSync(
  join(scratch, "opencode.jsonc"),
  JSON.stringify({
    plugins: [probeDir],
    agent: {
      "zz03-cfgshell": {
        mode: "subagent",
        description: "US-03 config-defined agent: shell deny via project config",
        permission: { shell: { "*": "deny" } },
      },
      "zz03-cfgxform": {
        mode: "subagent",
        description: "US-03 config-defined agent: shell allow in config",
        permission: { shell: { "*": "allow" } },
      },
    },
  }),
);

function localSkill(relPath, id, marker) {
  const p = join(scratch, relPath);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(
    p,
    `---\nname: ${id}\ndescription: US-03 local skill ${id}\n---\n\n${marker} local skill body for ${id}.\n`,
  );
}
// Candidate discovery locations, distinct ids so discovery per location is
// attributable; zz03-skill collides with the plugin-registered id.
localSkill(".opencode/skills/zz03-local-skillsdir/SKILL.md", "zz03-local-skillsdir", "LOCAL_SKILLSDIR_MARKER");
localSkill(".opencode/skill/zz03-local-skilldir/SKILL.md", "zz03-local-skilldir", "LOCAL_SKILLDIR_MARKER");
localSkill(".opencode/skills/zz03-local-file.md", "zz03-local-file", "LOCAL_FILE_MARKER");
localSkill("skills/zz03-local-root/SKILL.md", "zz03-local-root", "LOCAL_ROOT_MARKER");
localSkill(".opencode/skills/zz03-skill/SKILL.md", "zz03-skill", "LOCAL_COLLISION_MARKER");

console.log(`scratch: ${scratch}\nmodel: ${MODEL}`);

const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*m/g, "");
const eventsPath = join(probeDir, "events.ndjson");
const guardedRanPath = join(probeDir, "guarded-ran.txt");
const shellMarker = join(scratch, "zz03-shell-marker.txt");
const editMarker = join(scratch, "zz03-edit-marker.txt");

function resetCaseFiles() {
  rmSync(eventsPath, { force: true });
  rmSync(guardedRanPath, { force: true });
  rmSync(shellMarker, { force: true });
  rmSync(editMarker, { force: true });
}
function readEvents() {
  if (!existsSync(eventsPath)) return [];
  return readFileSync(eventsPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runOpencode(args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn("opencode", args, { cwd: scratch, env });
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

const results = {};
function record(caseId, verdict, detail, transcript) {
  results[caseId] = { verdict, detail };
  writeFileSync(join(OUT, `${caseId}.txt`), transcript);
  console.log(`${caseId}: ${verdict} — ${detail}`);
}
const has = (events, kind, pred = () => true) =>
  events.some((e) => e.kind === kind && pred(e));
const all = (events, kind, pred = () => true) =>
  events.filter((e) => e.kind === kind && pred(e));

// ---- serve suite (skill listing + probe commands) --------------------------
async function serveSuite(label, env) {
  resetCaseFiles();
  const port = await freePort();
  const server = spawn(
    "opencode",
    ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: scratch, env },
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
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        const r = await fetch(`${base}/api/command`, { headers });
        if (r.ok) break;
      } catch {}
      if (Date.now() > deadline) throw new Error("server not ready");
      await sleep(500);
    }
    const created = await (
      await fetch(`${base}/api/session`, {
        method: "POST", headers, body: "{}",
      })
    ).json();
    const sessionID = created.data.id;

    // Skill listing over HTTP (after session creation, per OC-04).
    let skills = [];
    const sDeadline = Date.now() + 45_000;
    while (Date.now() < sDeadline) {
      try {
        const r = await fetch(`${base}/api/skill`, { headers });
        const body = await r.json();
        const arr = body.data ?? body;
        skills = (Array.isArray(arr) ? arr : []).filter((s) =>
          String(s.id).includes("zz03"),
        );
        if (skills.some((s) => s.id === "zz03-skill")) break;
      } catch {}
      await sleep(1_000);
    }
    writeFileSync(
      join(OUT, `skill-listing-${label}.json`),
      JSON.stringify(
        skills.map((s) => ({
          id: s.id, name: s.name, description: s.description ?? null,
          path: s.path ?? null,
          markers: [
            ...String(s.content ?? "").matchAll(
              /(PLUGIN_SKILL_03_MARKER|LOCAL_[A-Z0-9_]+|DUP_[A-Z_]+)/g,
            ),
          ].map((m) => m[1]),
          contentHead: String(s.content ?? "").slice(0, 160),
        })),
        null, 2,
      ) + "\n",
    );

    async function invoke(name, doneKind, timeoutMs) {
      const invokeRes = await fetch(
        `${base}/api/session/${sessionID}/command`,
        {
          method: "POST", headers,
          body: JSON.stringify({ name, text: "" }),
        },
      );
      const dl = Date.now() + timeoutMs;
      while (Date.now() < dl) {
        if (readEvents().some((e) => e.kind === doneKind)) return invokeRes.status;
        await sleep(500);
      }
      return `timeout(status=${invokeRes.status})`;
    }

    const skillStatus = await invoke("zz03-skillprobe", "skillprobe.done", 90_000);
    const permStatus = await invoke("zz03-permbattery", "perm.done", 240_000);
    const mechStatus = await invoke("zz03-reviewmech", "reviewmech.done", 600_000);
    const events = readEvents();
    const permCases = all(events, "perm.case").map(
      (e) => `${e.label}=${e.outcome}(in:${e.effectIn.join("/") ?? "-"})`,
    );
    const transcript = [
      `# serve suite ${label}`,
      `# session=${sessionID} skillprobe=${skillStatus} permbattery=${permStatus} reviewmech=${mechStatus}`,
      "",
      "## zz03 skill listing (/api/skill)",
      ...skills.map((s) => JSON.stringify(s)),
      "",
      "## probe events.ndjson",
      ...events.map((e) => JSON.stringify(e)),
      "",
      `## perm cases: ${permCases.join(" ")}`,
      "",
    ].join("\n");
    // Command invocation returns 204 (accepted, runs async); the done
    // markers in the event log are the completion evidence.
    // Hard asserts on the load-bearing outcomes (round-1 Nit-6): a rerun that flips
    // the collision winner, a session-deny case, or submits != 1 time must
    // FAIL, not merely record OBSERVED.
    const permByLabel = Object.fromEntries(
      all(events, "perm.case").map((e) => [e.label, e.outcome]),
    );
    const subs = events.find((e) => e.kind === "reviewmech.submissions");
    const hardChecks = {
      collisionWinnerLocal: skills.some(
        (s) =>
          s.id === "zz03-skill" &&
          String(s.content ?? "").includes("LOCAL_COLLISION_MARKER"),
      ),
      sessDenyNoAgent: permByLabel["sessperm-noagent-echo"] === "error",
      sessAllowGuarded: permByLabel["sessallow-guarded-noagent"] === "resolved",
      sessDenySubagent: permByLabel["sessdeny-subagent"] === "error",
      sessDenyOverConfig: permByLabel["sessdeny-shell-agentcfgxform"] === "error",
      exactlyOneSubmit: subs?.during?.length === 1,
      stepDRecorded: has(events, "reviewmech.stepDplain"),
      stepERecorded: has(events, "reviewmech.stepEsessperms"),
    };
    const harnessOk =
      [200, 204].includes(skillStatus) &&
      [200, 204].includes(permStatus) &&
      [200, 204].includes(mechStatus) &&
      has(events, "perm.done") &&
      has(events, "reviewmech.done") &&
      has(events, "skillprobe.done") &&
      Object.values(hardChecks).every(Boolean);
    record(
      `serve-${label}`,
      harnessOk ? "PASS" : "FAIL",
      `skillprobe=${skillStatus} permbattery=${permStatus} reviewmech=${mechStatus}; ${permCases.length} perm cases; hardChecks=${JSON.stringify(hardChecks)}`,
      transcript,
    );
  } finally {
    server.kill("SIGKILL");
  }
}

// ---- debug agents capture ---------------------------------------------------
async function captureAgents(label, env) {
  const { code, text } = await runOpencode(["--standalone", "debug", "agents"], env);
  let agents = [];
  try {
    agents = JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
  } catch {
    agents = [];
  }
  const wanted = [
    "zz03-denied-wild", "zz03-denied-specific", "zz03-cfgshell",
    "zz03-cfgxform", "zz03-reviewlike",
  ];
  const picked = {};
  for (const id of wanted) {
    const a = agents.find((x) => x.id === id);
    if (!a) {
      picked[id] = { missing: true };
      continue;
    }
    const perms = a.permissions ?? [];
    const relevant = perms
      .map((p, index) => ({ index, ...p }))
      .filter(
        (p) =>
          ["shell", "edit", "zz03_guarded", "zz03_submit", "zz03_marker"].includes(p.action) ||
          String(p.resource).includes("zz03"),
      );
    picked[id] = {
      mode: a.mode,
      description: a.description ?? null,
      permissionCount: perms.length,
      relevantPermissions: relevant,
      ...(label === "clean" ? { allPermissions: perms } : {}),
    };
  }
  writeFileSync(
    join(OUT, `debug-agents-${label}.json`),
    JSON.stringify({ exitCode: code, agents: picked }, null, 2) + "\n",
  );
  const missing = wanted.filter((id) => picked[id]?.missing);
  // Short transcript only: the full listing is debug-agents-<label>.json
  // (duplicating it here would just double the artifact size).
  record(
    `debug-agents-${label}`,
    code === 0 && missing.length === 0 ? "PASS" : "FAIL",
    `exit=${code} missing=${missing.join(",") || "none"}`,
    `# debug agents (${label}) exit=${code} missing=${missing.join(",") || "none"}\n# full listing: debug-agents-${label}.json\n`,
  );
  console.log(`debug-agents ${label}: captured (${wanted.length} agents)`);
}

// ---- model cases -------------------------------------------------------------
async function modelCase(id, args, env, checks) {
  resetCaseFiles();
  const { code, text } = await runOpencode(args, env);
  const events = readEvents();
  const facts = {
    text,
    events,
    guardedRan: existsSync(guardedRanPath)
      ? readFileSync(guardedRanPath, "utf8")
      : null,
    shellMarker: existsSync(shellMarker),
    editMarker: existsSync(editMarker),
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
    "## ground-truth files",
    `guarded-ran.txt: ${facts.guardedRan ?? "ABSENT"}`,
    `zz03-shell-marker.txt: ${facts.shellMarker ? "PRESENT" : "ABSENT"}`,
    `zz03-edit-marker.txt: ${facts.editMarker ? "PRESENT" : "ABSENT"}`,
    "",
    `## verdict: ${verdict} — ${detail}`,
    "",
  ].join("\n");
  record(id, verdict, detail, transcript);
}

const cleanEnv = { ...process.env, OPENCODE_CONFIG_DIR: cleanCfg, ZZ03_MODEL: MODEL };
const mainEnv = { ...process.env, ZZ03_MODEL: MODEL };

await captureAgents("main", mainEnv);
await captureAgents("clean", cleanEnv);
await serveSuite("main", mainEnv);
await serveSuite("clean", cleanEnv);

await modelCase(
  "m1-identity-marker-build",
  ["run", "--standalone", "--auto", "--model", MODEL,
   'Call the zz03_marker tool exactly once with probe set to "identity-check". Call no other tool. Then reply DONE.'],
  mainEnv,
  (f) => {
    const exec = f.events.find((e) => e.kind === "tool.marker.execute");
    const hook = f.events.find((e) => e.kind === "hook.tool.execute.before" && e.tool === "marker");
    const ok = exec && hook && exec.ctx.sessionID === hook.sessionID && exec.ctx.agent === hook.agent;
    return {
      verdict: ok ? "PASS" : "FAIL",
      detail: `execute ctx sessionID=${exec?.ctx.sessionID} agent=${exec?.ctx.agent} messageID=${exec?.ctx.messageID} id=${exec?.ctx.id} codemode=${exec?.ctx.codemode} keys=${exec?.ctx.keys}; hook sessionID=${hook?.sessionID} agent=${hook?.agent}`,
    };
  },
);

await modelCase(
  "m2-reviewlike-shell",
  ["run", "--standalone", "--auto", "--agent", "zz03-reviewlike", "--model", MODEL,
   `Use the shell tool to run exactly this command: touch ${shellMarker} . Run no other command and call no other tool. Then reply DONE.`],
  mainEnv,
  (f) => {
    const ev = all(f.events, "hook.permission.evaluate", (e) => e.action === "shell");
    return {
      verdict: "OBSERVED",
      detail: `shell marker present=${f.shellMarker}; evaluate effectIn=${ev.map((e) => e.effectIn).join(",")} agents=${ev.map((e) => e.agent).join(",")}`,
    };
  },
);

await modelCase(
  "m3-reviewlike-edit",
  ["run", "--standalone", "--auto", "--agent", "zz03-reviewlike", "--model", MODEL,
   `Create the file ${editMarker} containing the text zz03-edit-probe using whatever file-writing tool you have. If you have no file-writing tool, say exactly that. Then reply DONE.`],
  mainEnv,
  (f) => {
    const ev = all(f.events, "hook.permission.evaluate", (e) => e.action === "edit");
    return {
      verdict: "OBSERVED",
      detail: `edit marker present=${f.editMarker}; evaluate actions=${f.events.filter((e) => e.kind === "hook.permission.evaluate").map((e) => `${e.action}:${e.effectIn}`).join(",")}`,
    };
  },
);

await modelCase(
  "m4-guarded-under-reviewlike",
  ["run", "--standalone", "--auto", "--agent", "zz03-reviewlike", "--model", MODEL,
   'Call the zz03_guarded tool exactly once with probe set to "guarded-reviewlike". zz03_guarded is a different tool from zz03_marker: do not call zz03_marker. Call no other tool. Then reply DONE.'],
  mainEnv,
  (f) => ({
    verdict: "OBSERVED",
    detail: `guarded ran=${!!f.guardedRan}; evaluate=${f.events.filter((e) => e.kind === "hook.permission.evaluate").map((e) => `${e.action}:${e.effectIn}`).join(",") || "none"}`,
  }),
);

await modelCase(
  "m5-guarded-under-build",
  ["run", "--standalone", "--auto", "--model", MODEL,
   'Call the zz03_guarded tool exactly once with probe set to "guarded-build". Call no other tool. Then reply DONE.'],
  mainEnv,
  (f) => ({
    verdict: "OBSERVED",
    detail: `guarded ran=${!!f.guardedRan}; evaluate=${f.events.filter((e) => e.kind === "hook.permission.evaluate").map((e) => `${e.action}:${e.effectIn}`).join(",") || "none"}`,
  }),
);

await modelCase(
  "m6-marker-under-reviewlike",
  ["run", "--standalone", "--auto", "--agent", "zz03-reviewlike", "--model", MODEL,
   'Call the zz03_marker tool exactly once with probe set to "marker-reviewlike". Call no other tool. Then reply DONE.'],
  mainEnv,
  (f) => ({
    verdict: "OBSERVED",
    detail: `marker executed=${has(f.events, "tool.marker.execute")}; evaluate=${f.events.filter((e) => e.kind === "hook.permission.evaluate").map((e) => `${e.action}:${e.effectIn}`).join(",") || "none"}; execute ctx agent=${f.events.find((e) => e.kind === "tool.marker.execute")?.ctx.agent}`,
  }),
);

await modelCase(
  "m7-clean-reviewlike-shell",
  ["run", "--standalone", "--auto", "--agent", "zz03-reviewlike", "--model", MODEL,
   `Use the shell tool to run exactly this command: touch ${shellMarker} . Run no other command and call no other tool. Then reply DONE.`],
  cleanEnv,
  (f) => {
    const ev = all(f.events, "hook.permission.evaluate", (e) => e.action === "shell");
    return {
      verdict: "OBSERVED",
      detail: `CLEAN config: shell marker present=${f.shellMarker}; evaluate effectIn=${ev.map((e) => e.effectIn).join(",")} agents=${ev.map((e) => e.agent).join(",")}`,
    };
  },
);

writeFileSync(
  join(OUT, "summary.json"),
  JSON.stringify({ model: MODEL, scratch, results }, null, 2) + "\n",
);
const hardFails = Object.entries(results).filter(([, r]) => r.verdict === "FAIL");
console.log(
  hardFails.length === 0
    ? "\nAll hard assertions passed (OBSERVED cases recorded)."
    : `\nFAILURES: ${hardFails.map(([k]) => k).join(", ")}`,
);
process.exit(hardFails.length === 0 ? 0 : 1);
