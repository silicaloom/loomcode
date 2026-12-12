import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = new URL("../../", import.meta.url).pathname;
const EXPECTED_TOOLS = [
  "init",
  "record_approval",
  "begin_change",
  "status",
  "start_task",
  "record_evidence",
  "record_tdd",
  "run_verification",
  "open_pr",
  "request_review",
  "submit_review",
  "record_resolution",
  "merge",
  "open_release_pr",
  "create_tag",
];

interface AgentInfo {
  id: string;
  mode: string;
  permissions: Array<{ action: string; resource: string; effect: string }>;
}

function runOpencode(
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("opencode", args, { cwd, env: process.env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(`opencode ${args.join(" ")} timed out after ${timeoutMs}ms`),
      );
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(
          new Error(
            `opencode ${args.join(" ")} exited ${code}: ${stderr.slice(-2000)}`,
          ),
        );
      }
    });
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        reject(new Error("no ephemeral port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(
  child: ChildProcess,
  port: number,
): Promise<string> {
  let buffer = "";
  const password = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("server did not start in 60s")),
      60_000,
    );
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const match = buffer.match(/server password (\S+)/);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(`server exited early with ${code}: ${buffer.slice(-1000)}`),
      );
    });
  });

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/command`, {
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
        },
      });
      if (response.ok) return password;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("server did not become ready in 60s");
}

describe("real OpenCode process load (US-01, detailed design SS11.3)", () => {
  it("starts with the plugin and lists loomcode tools, agents, skill, and commands", async () => {
    const scratch = await mkdtemp(join(tmpdir(), "loomcode-load-"));
    const probeDir = join(scratch, "zzprobe");
    await mkdir(probeDir, { recursive: true });
    await writeFile(
      join(probeDir, "package.json"),
      JSON.stringify({
        name: "zz-probe",
        private: true,
        type: "module",
        exports: { ".": "./index.mjs" },
      }),
    );
    await writeFile(
      join(probeDir, "index.mjs"),
      [
        'import { writeFileSync } from "node:fs";',
        "export default {",
        '  id: "zz-probe",',
        "  setup: async (ctx) => {",
        "    await ctx.tool.transform((editor) => {",
        '      writeFileSync(new URL("./tools.json", import.meta.url), JSON.stringify(editor.list().map((t) => t.id)));',
        "    });",
        "    await ctx.skill.transform((editor) => {",
        '      writeFileSync(new URL("./skills.json", import.meta.url), JSON.stringify(editor.list().map((s) => s.id)));',
        "    });",
        "  },",
        "};",
        "",
      ].join("\n"),
    );
    await writeFile(
      join(scratch, "opencode.jsonc"),
      JSON.stringify({ plugins: [REPO_ROOT, probeDir] }),
    );

    // Agents via the standalone CLI in a real process.
    const agentsOut = await runOpencode(
      ["--standalone", "debug", "agents"],
      scratch,
      120_000,
    );
    const agents = JSON.parse(agentsOut) as AgentInfo[];
    const loomAgents = agents.filter((a) => a.id.startsWith("loomcode-"));
    expect(loomAgents.map((a) => a.id).sort()).toEqual([
      "loomcode-implementer",
      "loomcode-reviewer",
    ]);
    expect(loomAgents.every((a) => a.mode === "subagent")).toBe(true);
    // Reviewer must be permission-denied edit/shell in the real host, not prompt-only.
    const reviewer = loomAgents.find((a) => a.id === "loomcode-reviewer");
    const reviewerPermissions = reviewer?.permissions ?? [];
    expect(
      reviewerPermissions.some(
        (p) => p.action === "edit" && p.effect === "deny",
      ),
    ).toBe(true);
    expect(
      reviewerPermissions.some(
        (p) => p.action === "shell" && p.effect === "deny",
      ),
    ).toBe(true);

    // Tools + skill via the probe plugin's in-process transform snapshots.
    const toolIds = JSON.parse(
      await readFile(join(probeDir, "tools.json"), "utf8"),
    ) as string[];
    for (const name of EXPECTED_TOOLS) {
      expect(toolIds).toContain(name);
    }
    const skillIds = JSON.parse(
      await readFile(join(probeDir, "skills.json"), "utf8"),
    ) as string[];
    expect(skillIds).toContain("loomcode-design-principles");

    // Commands via the real server API.
    const port = await freePort();
    const server = spawn(
      "opencode",
      ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      { cwd: scratch, env: process.env },
    );
    try {
      const password = await waitForServer(server, port);
      const headers = {
        authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
      };
      // Command transforms apply lazily on first session/agent resolution;
      // create a session, then poll until the loomcode commands appear.
      await fetch(`http://127.0.0.1:${port}/api/session`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: "{}",
      });
      let names: string[] = [];
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const response = await fetch(`http://127.0.0.1:${port}/api/command`, {
          headers,
        });
        const body = (await response.json()) as {
          data: Array<{ name: string }>;
        };
        names = body.data.map((c) => c.name);
        if (names.includes("loomcode-status")) break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      expect(names).toContain("loomcode-status");
      expect(names).toContain("loomcode-init");
      expect(names).toContain("loomcode-release");
    } finally {
      server.kill("SIGTERM");
    }
  }, 300_000);
});
