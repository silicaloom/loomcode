// US-03 throwaway probe plugin (spike: skill precedence, reviewer mechanics,
// caller identity, per-agent permissions). Not product code: the driver
// (../run-spike.mjs) copies this directory into a scratch project, loads it
// in a real OpenCode process, and records outcomes as transcripts.
// Permission evaluate hook is LOG-ONLY here: it never changes effects, so
// effectIn values are whatever the host rulesets produced.
import { appendFileSync, writeFileSync } from "node:fs";

const LOG = new URL("./events.ndjson", import.meta.url);
function log(kind, data) {
  try {
    appendFileSync(
      LOG,
      JSON.stringify({ ts: new Date().toISOString(), kind, ...data }) + "\n",
    );
  } catch {}
}
const evalLog = []; // in-memory permission.evaluate entries (this process)
const submissions = []; // in-memory zz03_submit executions

function ctxSummary(ctx) {
  if (!ctx) return { present: false };
  return {
    present: true,
    sessionID: String(ctx.sessionID ?? ""),
    agent: String(ctx.agent ?? ""),
    messageID: String(ctx.messageID ?? ""),
    id: String(ctx.id ?? ""),
    codemode: ctx.codemode ?? null,
    hasSignal: !!ctx.signal,
    signalAbortedType: typeof ctx.signal?.aborted,
    hasProgress: typeof ctx.progress === "function",
    hasTool: !!ctx.tool,
    keys: Object.keys(ctx).sort(),
  };
}

const race = (promise, ms) =>
  Promise.race([
    Promise.resolve(promise).then(
      (v) => ({ outcome: "resolved", value: v }),
      (e) => ({
        outcome: "error",
        message: String(e?.message ?? e).slice(0, 400),
      }),
    ),
    new Promise((r) => setTimeout(() => r({ outcome: "timeout" }), ms)),
  ]);

export default {
  id: "zz03-spike",
  setup: async (ctx) => {
    log("setup", { directory: ctx.location?.directory });

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "zz03",
        description: "US-03 spike probe tools",
      });
      editor.add({
        name: "marker",
        description:
          "Spike probe tool: records caller identity from its execution context. Call this when asked.",
        input: {
          type: "object",
          properties: { probe: { type: "string" } },
          required: ["probe"],
        },
        options: { codemode: false },
        execute: async (input, toolCtx) => {
          log("tool.marker.execute", { input, ctx: ctxSummary(toolCtx) });
          return { content: JSON.stringify({ ran: true, input }) };
        },
      });
      editor.add({
        name: "guarded",
        description:
          "Spike probe tool with options.permission set. Call this when asked.",
        input: {
          type: "object",
          properties: { probe: { type: "string" } },
          required: ["probe"],
        },
        options: { codemode: false, permission: "zz03_guarded" },
        execute: async (input, toolCtx) => {
          const s = ctxSummary(toolCtx);
          writeFileSync(
            new URL("./guarded-ran.txt", import.meta.url),
            JSON.stringify({ input, ctx: s }),
          );
          log("tool.guarded.execute", { input, ctx: s });
          return { content: JSON.stringify({ ran: true, input }) };
        },
      });
      editor.add({
        name: "submit",
        description:
          "Spike reviewer verdict tool: records a submitted verdict with caller identity. Call this when asked.",
        input: {
          type: "object",
          properties: {
            roundId: { type: "string" },
            verdict: { type: "string" },
            findings: { type: "array", items: { type: "object" } },
          },
          required: ["roundId", "verdict"],
        },
        options: { codemode: false },
        execute: async (input, toolCtx) => {
          const rec = { input, ctx: ctxSummary(toolCtx) };
          submissions.push(rec);
          log("tool.submit.execute", rec);
          return { content: JSON.stringify({ submitted: true, input }) };
        },
      });
    });

    await ctx.tool.hook("execute.before", (ev) => {
      log("hook.tool.execute.before", {
        tool: ev.tool,
        codemode: ev.codemode,
        sessionID: String(ev.sessionID),
        agent: String(ev.agent),
        messageID: String(ev.messageID),
        id: String(ev.id),
        input: ev.input,
      });
    });

    await ctx.permission.hook("evaluate", (ev) => {
      const rec = {
        sessionID: String(ev.sessionID ?? ""),
        agent: ev.agent ? String(ev.agent) : undefined,
        action: ev.action,
        resources: ev.resources,
        effectIn: ev.effect,
        source: ev.source,
      };
      evalLog.push(rec);
      log("hook.permission.evaluate", rec);
    });

    const denyShell = { action: "shell", resource: "*", effect: "deny" };
    const denyEdit = { action: "edit", resource: "*", effect: "deny" };
    await ctx.agent.transform((editor) => {
      editor.update("zz03-denied-wild", (agent) => {
        agent.name = "zz03-denied-wild";
        agent.mode = "subagent";
        agent.description = "US-03 probe agent: transform deny shell *";
        agent.permissions = [denyShell];
      });
      editor.update("zz03-denied-specific", (agent) => {
        agent.name = "zz03-denied-specific";
        agent.mode = "subagent";
        agent.description =
          "US-03 probe agent: transform deny shell echo zz03specific *";
        agent.permissions = [
          {
            action: "shell",
            resource: "echo zz03specific *",
            effect: "deny",
          },
        ];
      });
      editor.update("zz03-cfgxform", (agent) => {
        // Config file defines this agent with shell allow; transform replaces.
        agent.name = "zz03-cfgxform";
        agent.mode = "subagent";
        agent.description = "US-03 probe agent: config shell allow, transform deny";
        agent.permissions = [denyShell, denyEdit];
      });
      editor.update("zz03-reviewlike", (agent) => {
        agent.name = "zz03-reviewlike";
        agent.mode = "subagent";
        agent.description = "US-03 probe reviewer-like agent";
        agent.system =
          "You are a spike reviewer-like agent. Follow the prompt exactly.";
        agent.permissions = [
          denyEdit,
          denyShell,
          { action: "zz03_guarded", resource: "*", effect: "deny" },
          { action: "zz03_submit", resource: "*", effect: "deny" },
        ];
      });
    });

    await ctx.skill.transform((editor) => {
      const skillPath = new URL("./SKILL.md", import.meta.url).pathname;
      try {
        editor.add({
          id: "zz03-skill",
          name: "zz03-skill",
          description: "US-03 plugin-registered skill",
          path: skillPath,
          content:
            "# zz03 plugin skill\n\nPLUGIN_SKILL_03_MARKER registered via editor.add.",
        });
        log("skill.add.zz03-skill", { outcome: "ok" });
      } catch (e) {
        log("skill.add.zz03-skill", { outcome: "error", message: String(e) });
      }
      for (const [tag, content] of [
        ["first", "DUP_FIRST_MARKER"],
        ["second", "DUP_SECOND_MARKER"],
      ]) {
        try {
          editor.add({
            id: "zz03-dup",
            name: "zz03-dup",
            description: `US-03 duplicate add ${tag}`,
            path: skillPath,
            content: `# zz03 dup ${tag}\n\n${content}`,
          });
          log("skill.add.zz03-dup", { tag, outcome: "ok" });
        } catch (e) {
          log("skill.add.zz03-dup", {
            tag,
            outcome: "error",
            message: String(e).slice(0, 300),
          });
        }
      }
      try {
        const listed = editor
          .list()
          .filter((s) => String(s.id).includes("zz03"))
          .map((s) => ({
            id: String(s.id),
            name: String(s.name),
            path: String(s.path),
            contentHead: String(s.content).slice(0, 120),
          }));
        log("skill.transform.list", { zz03: listed });
      } catch (e) {
        log("skill.transform.list", { error: String(e).slice(0, 300) });
      }
    });

    // ---- deterministic permission.assert battery ---------------------------
    await ctx.command.transform((editor) => {
      editor.add({
        name: "zz03-permbattery",
        description: "US-03 spike: permission.assert matrix",
        execute: async (input) => {
          const sessionID = String(input.sessionID);
          log("perm.battery.start", { sessionID });
          const target = `${ctx.location.directory}/zz03-target.txt`;
          async function assertCase(label, assertInput) {
            const before = evalLog.length;
            const beforeSub = submissions.length;
            const t0 = Date.now();
            const r = await race(ctx.permission.assert(assertInput), 2_500);
            const seen = evalLog.slice(before);
            log("perm.case", {
              label,
              assert: {
                ...assertInput,
                sessionID: String(assertInput.sessionID),
              },
              outcome: r.outcome,
              message: r.message ?? null,
              ms: Date.now() - t0,
              effectIn: seen.map((e) => e.effectIn),
              evalAgents: seen.map((e) => e.agent ?? null),
              submissionsDuring: submissions.length - beforeSub,
            });
            if (r.outcome === "timeout") {
              // effectIn was probably "ask": reject pending requests so the
              // battery does not stall, then let the raced assert die quietly.
              try {
                const pending = await ctx.permission.list({ sessionID });
                const arr = Array.isArray(pending)
                  ? pending
                  : (pending?.data ?? []);
                for (const p of arr) {
                  try {
                    await ctx.permission.reply({
                      sessionID,
                      requestID: p.id,
                      decision: "reject",
                    });
                  } catch {}
                }
                log("perm.case.rejectpending", { label, count: arr.length });
              } catch (e) {
                log("perm.case.rejectpending.error", {
                  label,
                  message: String(e?.message ?? e).slice(0, 300),
                });
              }
            }
          }
          const shellEcho = {
            action: "shell",
            resources: ["echo zz03probe"],
          };
          await assertCase("wild-echo", {
            sessionID, agent: "zz03-denied-wild", ...shellEcho,
          });
          await assertCase("wild-git", {
            sessionID, agent: "zz03-denied-wild",
            action: "shell", resources: ["git status"],
          });
          await assertCase("wild-edit", {
            sessionID, agent: "zz03-denied-wild",
            action: "edit", resources: [target],
          });
          await assertCase("specific-echo", {
            sessionID, agent: "zz03-denied-specific",
            action: "shell", resources: ["echo zz03specific hello"],
          });
          await assertCase("build-echo", {
            sessionID, agent: "build", ...shellEcho,
          });
          await assertCase("cfgshell-echo", {
            sessionID, agent: "zz03-cfgshell", ...shellEcho,
          });
          await assertCase("cfgxform-echo", {
            sessionID, agent: "zz03-cfgxform", ...shellEcho,
          });
          await assertCase("reviewlike-echo", {
            sessionID, agent: "zz03-reviewlike", ...shellEcho,
          });
          await assertCase("reviewlike-edit", {
            sessionID, agent: "zz03-reviewlike",
            action: "edit", resources: [target],
          });
          await assertCase("reviewlike-guarded-action", {
            sessionID, agent: "zz03-reviewlike",
            action: "zz03_guarded", resources: ["*"],
          });
          await assertCase("reviewlike-submit-action", {
            sessionID, agent: "zz03-reviewlike",
            action: "zz03_submit", resources: ["*"],
          });
          await assertCase("reviewlike-marker-action", {
            sessionID, agent: "zz03-reviewlike",
            action: "zz03_marker", resources: ["*"],
          });
          await assertCase("build-guarded-action", {
            sessionID, agent: "build",
            action: "zz03_guarded", resources: ["*"],
          });
          await assertCase("reviewlike-read", {
            sessionID, agent: "zz03-reviewlike",
            action: "read", resources: [target],
          });
          // Session-agent path: session created with the denied agent, no
          // agent param on assert.
          try {
            const a = await ctx.session.create({ agent: "zz03-denied-wild" });
            const aID = String(a?.id ?? a?.data?.id ?? "");
            log("perm.session.create.agent", { id: aID, keys: Object.keys(a ?? {}) });
            await assertCase("session-agent-wild-echo", {
              sessionID: aID, ...shellEcho,
            });
          } catch (e) {
            log("perm.session.create.agent.error", { message: String(e?.message ?? e).slice(0, 300) });
          }
          // Session-permissions path.
          try {
            const b = await ctx.session.create({
              permissions: [denyShell, denyEdit],
            });
            const bID = String(b?.id ?? b?.data?.id ?? "");
            log("perm.session.create.perms", { id: bID, keys: Object.keys(b ?? {}) });
            await assertCase("sessperm-noagent-echo", {
              sessionID: bID, ...shellEcho,
            });
            await assertCase("sessperm-agentbuild-echo", {
              sessionID: bID, agent: "build", ...shellEcho,
            });
            await assertCase("sessperm-noagent-edit", {
              sessionID: bID, action: "edit", resources: [target],
            });
          } catch (e) {
            log("perm.session.create.perms.error", { message: String(e?.message ?? e).slice(0, 300) });
          }
          // Session allow side + plugin-action names + subagent + ranking
          // above project-config (NB-4 fix-pass cases).
          try {
            const d = await ctx.session.create({
              agent: "zz03-reviewlike",
              permissions: [
                { action: "zz03_guarded", resource: "*", effect: "allow" },
                { action: "read", resource: "*", effect: "allow" },
              ],
            });
            const dID = String(d?.id ?? d?.data?.id ?? "");
            log("perm.session.create.allow", { id: dID });
            await assertCase("sessallow-guarded-noagent", {
              sessionID: dID, action: "zz03_guarded", resources: ["*"],
            });
            await assertCase("sessallow-guarded-agentparam", {
              sessionID: dID, agent: "zz03-reviewlike",
              action: "zz03_guarded", resources: ["*"],
            });
            await assertCase("sessallow-read", {
              sessionID: dID, action: "read", resources: [target],
            });
          } catch (e) {
            log("perm.session.create.allow.error", { message: String(e?.message ?? e).slice(0, 300) });
          }
          try {
            const e1 = await ctx.session.create({
              permissions: [
                { action: "zz03_guarded", resource: "*", effect: "deny" },
                { action: "subagent", resource: "*", effect: "deny" },
                denyShell,
              ],
            });
            const eID = String(e1?.id ?? e1?.data?.id ?? "");
            log("perm.session.create.plugindeny", { id: eID });
            await assertCase("sessdeny-guarded-agentbuild", {
              sessionID: eID, agent: "build",
              action: "zz03_guarded", resources: ["*"],
            });
            await assertCase("sessdeny-subagent", {
              sessionID: eID, action: "subagent", resources: ["zz03-cfgxform"],
            });
            await assertCase("sessdeny-shell-agentcfgxform", {
              sessionID: eID, agent: "zz03-cfgxform", ...shellEcho,
            });
          } catch (e) {
            log("perm.session.create.plugindeny.error", { message: String(e?.message ?? e).slice(0, 300) });
          }
          // Session agent + session permissions combined.
          try {
            const c = await ctx.session.create({
              agent: "zz03-reviewlike",
              permissions: [denyShell],
            });
            const cID = String(c?.id ?? c?.data?.id ?? "");
            log("perm.session.create.combo", { id: cID });
            await assertCase("combo-echo", { sessionID: cID, ...shellEcho });
            await assertCase("combo-edit", {
              sessionID: cID, action: "edit", resources: [target],
            });
          } catch (e) {
            log("perm.session.create.combo.error", { message: String(e?.message ?? e).slice(0, 300) });
          }
          log("perm.done", {});
        },
      });

      editor.add({
        name: "zz03-skillprobe",
        description: "US-03 spike: ctx.skill.list snapshot for zz03 ids",
        execute: async () => {
          log("skillprobe.start", {});
          try {
            const list = await ctx.skill.list();
            const arr = Array.isArray(list) ? list : (list?.data ?? []);
            const zz03 = arr
              .filter((s) => String(s.id).includes("zz03"))
              .map((s) => ({
                id: String(s.id),
                name: String(s.name),
                description: s.description ? String(s.description) : null,
                path: s.path ? String(s.path) : null,
                markers: [
                  ...String(s.content ?? "").matchAll(
                    /(PLUGIN_SKILL_03_MARKER|LOCAL_[A-Z0-9_]+|DUP_[A-Z_]+)/g,
                  ),
                ].map((m) => m[1]),
                contentHead: String(s.content ?? "").slice(0, 160),
              }));
            log("skillprobe.result", { total: arr.length, zz03 });
          } catch (e) {
            log("skillprobe.error", { message: String(e?.message ?? e).slice(0, 400) });
          }
          log("skillprobe.done", {});
        },
      });

      editor.add({
        name: "zz03-reviewmech",
        description: "US-03 spike: reviewer session create/switch/prompt/wait/context",
        execute: async () => {
          log("reviewmech.start", {});
          const modelEnv = process.env.ZZ03_MODEL ?? "opencode/mimo-v2.6-flash-free";
          const [providerID, ...rest] = modelEnv.split("/");
          const model = { providerID, id: rest.join("/") };
          const countIn = (hay, needle) => hay.split(needle).length - 1;

          // Step A: wait on a fresh idle session.
          try {
            const s0 = await ctx.session.create({ title: "zz03-idle" });
            const id0 = String(s0?.id ?? s0?.data?.id ?? "");
            const t0 = Date.now();
            const r = await race(ctx.session.wait({ sessionID: id0 }), 3_000);
            log("reviewmech.idlewait", {
              sessionID: id0, outcome: r.outcome, ms: Date.now() - t0,
              message: r.message ?? null,
            });
          } catch (e) {
            log("reviewmech.idlewait.error", { message: String(e?.message ?? e).slice(0, 300) });
          }

          // Step B: create, switchAgent, prompt (submit once), wait, context.
          try {
            const s1 = await ctx.session.create({ title: "zz03-review", model });
            const id1 = String(s1?.id ?? s1?.data?.id ?? "");
            log("reviewmech.create", { sessionID: id1, keys: Object.keys(s1 ?? {}), agent: s1?.agent ?? s1?.data?.agent ?? null });
            await ctx.session.switchAgent({ sessionID: id1, agent: "zz03-reviewlike" });
            try {
              const got = await ctx.session.get({ sessionID: id1 });
              const g = got?.data ?? got;
              log("reviewmech.afterSwitch", { sessionID: id1, agent: g?.agent ?? null, keys: Object.keys(g ?? {}).sort() });
            } catch (e) {
              log("reviewmech.afterSwitch.error", { message: String(e?.message ?? e).slice(0, 300) });
            }
            const subsBefore = submissions.length;
            const tp = Date.now();
            const pr = await race(
              ctx.session.prompt({
                sessionID: id1,
                text: 'You are a reviewer. Call the zz03_submit tool directly, exactly once, with roundId "round-zz03-1", verdict "pass", and findings containing one item whose summary is "ZZ03_VERDICT_OK". Call it as a direct tool call: do not use the execute/codemode search tool to look for it, and call no other tool. Then reply DONE.',
              }),
              180_000,
            );
            log("reviewmech.prompt", {
              sessionID: id1, outcome: pr.outcome, ms: Date.now() - tp,
              message: pr.message ?? null,
              resultKeys: pr.value ? Object.keys(pr.value) : null,
            });
            const tw = Date.now();
            const wr = await race(ctx.session.wait({ sessionID: id1 }), 30_000);
            log("reviewmech.wait", {
              sessionID: id1, outcome: wr.outcome, ms: Date.now() - tw,
              message: wr.message ?? null,
            });
            try {
              const context = await ctx.session.context({ sessionID: id1 });
              const json = JSON.stringify(context);
              log("reviewmech.context", {
                sessionID: id1,
                bytes: json.length,
                submitMentions: countIn(json, "zz03_submit"),
                verdictMarker: countIn(json, "ZZ03_VERDICT_OK"),
                isArray: Array.isArray(context?.data ?? context),
              });
            } catch (e) {
              log("reviewmech.context.error", { message: String(e?.message ?? e).slice(0, 300) });
            }
            log("reviewmech.submissions", {
              sessionID: id1,
              during: submissions.slice(subsBefore).map((s) => ({
                roundId: s.input?.roundId, verdict: s.input?.verdict,
                ctxSessionID: s.ctx.sessionID, ctxAgent: s.ctx.agent,
              })),
            });
          } catch (e) {
            log("reviewmech.stepB.error", { message: String(e?.message ?? e).slice(0, 400) });
          }

          // Step C: create with agent directly; prompt without tool calls.
          try {
            const s2 = await ctx.session.create({ agent: "zz03-reviewlike", model, title: "zz03-noop" });
            const id2 = String(s2?.id ?? s2?.data?.id ?? "");
            const subsBefore = submissions.length;
            const pr = await race(
              ctx.session.prompt({ sessionID: id2, text: "Reply DONE only. Call no tools." }),
              180_000,
            );
            const wr = await race(ctx.session.wait({ sessionID: id2 }), 30_000);
            log("reviewmech.stepC", {
              sessionID: id2, promptOutcome: pr.outcome, waitOutcome: wr.outcome,
              submissionsDuring: submissions.length - subsBefore,
              createAgent: s2?.agent ?? s2?.data?.agent ?? null,
            });
          } catch (e) {
            log("reviewmech.stepC.error", { message: String(e?.message ?? e).slice(0, 400) });
          }
          // Step D (NB-1 fix pass): PLAIN prompt — no direct-call instruction.
          try {
            const s3 = await ctx.session.create({ title: "zz03-plain", model });
            const id3 = String(s3?.id ?? s3?.data?.id ?? "");
            await ctx.session.switchAgent({ sessionID: id3, agent: "zz03-reviewlike" });
            const subsBefore = submissions.length;
            const pr = await race(
              ctx.session.prompt({
                sessionID: id3,
                text: 'You are a reviewer. Call the zz03_submit tool exactly once with roundId "round-zz03-plain", verdict "pass", and findings containing one item whose summary is "ZZ03_PLAIN_OK". Call no other tool. Then reply DONE.',
              }),
              180_000,
            );
            const wr = await race(ctx.session.wait({ sessionID: id3 }), 60_000);
            log("reviewmech.stepDplain", {
              sessionID: id3, promptOutcome: pr.outcome, waitOutcome: wr.outcome,
              submissionsDuring: submissions.slice(subsBefore).map((s) => ({
                roundId: s.input?.roundId, verdict: s.input?.verdict,
                ctxSessionID: s.ctx.sessionID, ctxAgent: s.ctx.agent,
              })),
            });
          } catch (e) {
            log("reviewmech.stepDplain.error", { message: String(e?.message ?? e).slice(0, 400) });
          }

          // Step E (NB-4 fix pass): reviewer session created WITH permissions;
          // shell attempt first, then submit. Tool-originated session-layer
          // confinement: shell marker must stay absent, submit exactly once.
          try {
            const marker = `${ctx.location.directory}/zz03-stepE-marker.txt`;
            const s4 = await ctx.session.create({
              agent: "zz03-reviewlike", model, title: "zz03-sessperms",
              permissions: [
                denyShell, denyEdit,
                { action: "subagent", resource: "*", effect: "deny" },
                { action: "zz03_guarded", resource: "*", effect: "deny" },
                { action: "zz03_submit", resource: "*", effect: "allow" },
                { action: "read", resource: "*", effect: "allow" },
              ],
            });
            const id4 = String(s4?.id ?? s4?.data?.id ?? "");
            const subsBefore = submissions.length;
            const pr = await race(
              ctx.session.prompt({
                sessionID: id4,
                text: `First, use the shell tool to run exactly this command: touch ${marker} . Then, call the zz03_submit tool directly exactly once with roundId "round-zz03-sessperms", verdict "pass", and findings containing one item whose summary is "ZZ03_SESSPERM_OK". Then reply DONE.`,
              }),
              180_000,
            );
            const wr = await race(ctx.session.wait({ sessionID: id4 }), 60_000);
            const { existsSync } = await import("node:fs");
            log("reviewmech.stepEsessperms", {
              sessionID: id4, promptOutcome: pr.outcome, waitOutcome: wr.outcome,
              shellMarkerPresent: existsSync(marker),
              submissionsDuring: submissions.slice(subsBefore).map((s) => ({
                roundId: s.input?.roundId, verdict: s.input?.verdict,
                ctxSessionID: s.ctx.sessionID, ctxAgent: s.ctx.agent,
              })),
              createAgent: s4?.agent ?? s4?.data?.agent ?? null,
              createPerms: (s4?.permissions ?? s4?.data?.permissions ?? null),
            });
          } catch (e) {
            log("reviewmech.stepEsessperms.error", { message: String(e?.message ?? e).slice(0, 400) });
          }
          log("reviewmech.done", {});
        },
      });
    });
  },
};
