// US-02 throwaway probe plugin (spike R-1). Not product code: the driver
// (../run-spike.mjs) copies this directory into a scratch project, loads it
// in a real OpenCode process, and records hook outcomes as transcripts.
// Deny triggers are substring markers in tool input / shell command /
// permission resources/envelope, so a case is selected purely by the
// prompt/assert under test.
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

export default {
  id: "zz-spike",
  setup: async (ctx) => {
    log("setup", { directory: ctx.location?.directory });

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "zzspike",
        description: "US-02 spike probe tools",
      });
      editor.add({
        name: "marker",
        description:
          "Spike probe tool: records that it executed by writing a marker file, and returns its input. Call this when asked.",
        input: {
          type: "object",
          properties: { probe: { type: "string" } },
          required: ["probe"],
        },
        options: { codemode: false },
        execute: async (input) => {
          writeFileSync(
            new URL("./tool-ran.txt", import.meta.url),
            JSON.stringify(input),
          );
          log("tool.marker.execute", { input });
          return { content: JSON.stringify({ ran: true, input }) };
        },
      });
      editor.add({
        name: "perm_assert",
        description:
          "Spike probe tool: calls the host permission assert for the given action/resources and reports the outcome.",
        input: {
          type: "object",
          properties: {
            action: { type: "string" },
            resources: { type: "array", items: { type: "string" } },
          },
          required: ["action", "resources"],
        },
        options: { codemode: false },
        execute: async (input, toolCtx) => {
          log("tool.perm_assert.call", {
            input,
            sessionID: String(toolCtx?.sessionID),
            agent: String(toolCtx?.agent),
          });
          try {
            await ctx.permission.assert({
              sessionID: toolCtx.sessionID,
              action: input.action,
              resources: input.resources,
            });
            log("tool.perm_assert.result", { outcome: "allowed" });
            return { content: "allowed" };
          } catch (e) {
            const message = String(e?.message ?? e);
            log("tool.perm_assert.result", { outcome: "error", message });
            return { content: `error: ${message}` };
          }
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
        hasInfo: !!ev.info,
        infoName: ev.info?.name,
        infoId: ev.info?.id,
      });
      if (JSON.stringify(ev.input ?? "").includes("ZZSPIKE_TOOL_HOOK_DENY")) {
        throw new Error("ZZSPIKE_DENY tool.execute.before blocked this call");
      }
    });

    await ctx.shell.hook("create.before", (ev) => {
      log("hook.shell.create.before", {
        command: ev.command,
        cwd: ev.cwd,
        timeout: ev.timeout,
        shell: ev.shell,
      });
      if (String(ev.command).includes("ZZSPIKE_SHELL_HOOK_DENY")) {
        throw new Error(
          "ZZSPIKE_DENY shell.create.before blocked this shell command",
        );
      }
    });

    await ctx.permission.hook("evaluate", (ev) => {
      log("hook.permission.evaluate", {
        sessionID: String(ev.sessionID),
        agent: ev.agent ? String(ev.agent) : undefined,
        action: ev.action,
        resources: ev.resources,
        metadata: ev.metadata,
        source: ev.source,
        effectIn: ev.effect,
      });
      const flat = JSON.stringify({
        a: ev.action,
        r: ev.resources,
        m: ev.metadata,
      });
      if (flat.includes("ZZSPIKE_PERM_DENY")) {
        ev.effect = "deny";
        ev.message =
          "ZZSPIKE_PERM_DENY: denied by zz-spike permission evaluate hook (use the gated loomcode tool instead)";
      }
      log("hook.permission.evaluate.out", {
        action: ev.action,
        resources: ev.resources,
        effectOut: ev.effect,
        message: ev.message ?? null,
      });
    });

    await ctx.agent.transform((editor) => {
      editor.update("zzspike-denied", (agent) => {
        agent.name = "zzspike-denied";
        agent.mode = "subagent";
        agent.description = "US-02 spike agent with shell configured-deny";
        agent.permissions = [
          { action: "shell", resource: "*", effect: "deny" },
          { action: "shell", resource: "echo *", effect: "deny" },
        ];
      });
    });

    await ctx.command.transform((editor) => {
      editor.add({
        name: "zzspike-permprobe",
        description: "US-02 spike: permission.assert battery",
        execute: async (input) => {
          log("command.zzspike-permprobe", {
            sessionID: String(input.sessionID),
          });
          const cases = [
            {
              label: "shell-echo",
              action: "shell",
              resources: ["echo zzspike-control"],
            },
            {
              label: "shell-permdeny",
              action: "shell",
              resources: ["touch ZZSPIKE_PERM_DENY_marker"],
            },
            {
              label: "shell-gitpush",
              action: "shell",
              resources: ["git push origin main"],
            },
            {
              label: "edit-target",
              action: "edit",
              resources: ["/tmp/zzspike-edit-target"],
            },
          ];
          for (const c of cases) {
            try {
              await ctx.permission.assert({
                sessionID: input.sessionID,
                action: c.action,
                resources: c.resources,
              });
              log("command.assert.result", { ...c, outcome: "allowed" });
            } catch (e) {
              log("command.assert.result", {
                ...c,
                outcome: "error",
                message: String(e?.message ?? e),
              });
            }
          }
        },
      });
    });
  },
};
