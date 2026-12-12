import { vi } from "vitest";

export interface CapturedTool {
  name: string;
  description: string;
  execute: (input: unknown, context: unknown) => Promise<unknown>;
  input: unknown;
  options?: unknown;
}

export interface CapturedAgent {
  id: string;
  name: string;
  mode: string;
  hidden: boolean;
  description?: string;
  system?: string;
  permissions: Array<{ action: string; resource: string; effect: string }>;
  request: { settings: object; headers: object; body: object };
}

export interface CapturedSkill {
  id: string;
  name: string;
  description?: string;
  path: string;
  content: string;
}

export interface CapturedCommand {
  name: string;
  description?: string;
  execute: (input: { sessionID: string }) => Promise<void>;
}

export interface FakeCtx {
  ctx: Record<string, unknown>;
  tools: CapturedTool[];
  toolNamespace: string | undefined;
  agents: CapturedAgent[];
  skills: CapturedSkill[];
  commands: CapturedCommand[];
  syntheticCalls: Array<{ sessionID: string; text: string }>;
}

/** Minimal stand-in for the host Plugin.Context transform editors (detailed design SS2). */
export function makeFakeCtx(directory: string): FakeCtx {
  const tools: CapturedTool[] = [];
  const agents: CapturedAgent[] = [];
  const skills: CapturedSkill[] = [];
  const commands: CapturedCommand[] = [];
  const syntheticCalls: Array<{ sessionID: string; text: string }> = [];
  let toolNamespace: string | undefined;

  const toolEditor = {
    namespace: (ns: string | { name: string }) => {
      toolNamespace = typeof ns === "string" ? ns : ns.name;
    },
    add: (tool: CapturedTool) => {
      tools.push(tool);
    },
    list: () => tools,
    get: (id: string) => tools.find((t) => t.name === id),
    update: () => undefined,
    remove: () => undefined,
  };

  const agentEditor = {
    list: () => agents,
    get: (id: string) => agents.find((a) => a.id === id),
    default: () => undefined,
    update: (id: string, mutate: (agent: CapturedAgent) => void) => {
      let agent = agents.find((a) => a.id === id);
      if (!agent) {
        agent = {
          id,
          name: id,
          mode: "primary",
          hidden: false,
          permissions: [],
          request: { settings: {}, headers: {}, body: {} },
        };
        agents.push(agent);
      }
      mutate(agent);
    },
    remove: (id: string) => {
      const index = agents.findIndex((a) => a.id === id);
      if (index >= 0) agents.splice(index, 1);
    },
  };

  const skillEditor = {
    list: () => skills,
    get: (id: string) => skills.find((s) => s.id === id),
    add: (skill: CapturedSkill) => {
      skills.push(skill);
    },
    update: () => undefined,
    remove: () => undefined,
  };

  const commandEditor = {
    add: (command: CapturedCommand) => {
      commands.push(command);
    },
  };

  const ctx = {
    location: { directory },
    tool: {
      transform: async (cb: (editor: typeof toolEditor) => void) => {
        cb(toolEditor);
        return { dispose: async () => undefined };
      },
    },
    agent: {
      transform: async (cb: (editor: typeof agentEditor) => void) => {
        cb(agentEditor);
        return { dispose: async () => undefined };
      },
    },
    skill: {
      transform: async (cb: (editor: typeof skillEditor) => void) => {
        cb(skillEditor);
        return { dispose: async () => undefined };
      },
    },
    command: {
      transform: async (cb: (editor: typeof commandEditor) => void) => {
        cb(commandEditor);
        return { dispose: async () => undefined };
      },
    },
    session: {
      synthetic: vi.fn(async (input: { sessionID: string; text: string }) => {
        syntheticCalls.push(input);
      }),
    },
  };

  return {
    get ctx() {
      return ctx;
    },
    tools,
    get toolNamespace() {
      return toolNamespace;
    },
    agents,
    skills,
    commands,
    syntheticCalls,
  } as FakeCtx;
}
