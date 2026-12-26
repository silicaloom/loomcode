import path from "node:path";
import {
  defaultConfig,
  parseConfig,
  serializeConfig,
} from "../../core/config/index.ts";
import { isGitHubRemoteUrl } from "../../core/remote/index.ts";
import type { FsPort } from "../../ports/fs.ts";
import type { GitPort } from "../../ports/git.ts";

export const CONFIG_FILE_NAME = "loomcode.config.json";
export const GITIGNORE_FILE_NAME = ".gitignore";
export const STATE_DIR_NAME = ".loomcode";
export const STATE_SUBDIRS = ["evidence", "tokens"] as const;
export const STATE_DIR_DISPLAY = ".loomcode/";

export interface InitInput {
  readonly cwd: string;
}

export interface InitDependencies {
  readonly git: GitPort;
  readonly fs: FsPort;
}

export interface InitSuccess {
  readonly ok: true;
  readonly repositoryRoot: string;
  readonly configPath: typeof CONFIG_FILE_NAME;
  readonly stateDir: typeof STATE_DIR_DISPLAY;
  readonly configCreated: boolean;
  readonly stateCreated: boolean;
  readonly gitignoreUpdated: boolean;
}

export interface InitFailure {
  readonly ok: false;
  readonly error: string;
}

export type InitOutcome = InitSuccess | InitFailure;

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const LOOMCODE_IGNORE_PATTERNS: ReadonlySet<string> = new Set([
  ".loomcode/",
  "/.loomcode/",
  ".loomcode",
  "/.loomcode",
]);

function stripUnescapedTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") {
    let backslashes = 0;
    for (let i = end - 2; i >= 0 && line[i] === "\\"; i -= 1) {
      backslashes += 1;
    }
    if (backslashes % 2 === 1) {
      break;
    }
    end -= 1;
  }
  return line.slice(0, end);
}

function isLoomcodeIgnored(content: string): boolean {
  let ignored = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = stripUnescapedTrailingSpaces(rawLine);
    if (LOOMCODE_IGNORE_PATTERNS.has(line)) {
      ignored = true;
    } else if (
      line.startsWith("!") &&
      LOOMCODE_IGNORE_PATTERNS.has(line.slice(1))
    ) {
      ignored = false;
    }
  }
  return ignored;
}

function appendLoomcodeIgnore(content: string): string {
  if (content.length === 0) {
    return ".loomcode/\n";
  }
  if (content.endsWith("\n")) {
    return `${content}.loomcode/\n`;
  }
  return `${content}\n.loomcode/\n`;
}

async function resolveRepositoryRoot(
  cwd: string,
  git: GitPort,
): Promise<{ ok: true; root: string } | InitFailure> {
  let root: string | undefined;
  try {
    root = await git.findRepositoryRoot(cwd);
  } catch (error) {
    return {
      ok: false,
      error: `Unable to determine repository root: ${errorDetail(error)}`,
    };
  }
  if (root === undefined || root.length === 0) {
    return {
      ok: false,
      error: "Not inside a Git repository (unable to resolve repository root).",
    };
  }
  return { ok: true, root };
}

async function verifyGitHubRemote(
  root: string,
  git: GitPort,
): Promise<{ ok: true } | InitFailure> {
  let remotes: string[] | undefined;
  try {
    remotes = await git.getRemoteUrls(root);
  } catch (error) {
    return {
      ok: false,
      error: `Unable to determine GitHub remote: ${errorDetail(error)}`,
    };
  }
  if (remotes === undefined) {
    return {
      ok: false,
      error: "Unable to determine GitHub remote (git remote -v failed).",
    };
  }
  if (!remotes.some((url) => isGitHubRemoteUrl(url))) {
    return {
      ok: false,
      error:
        remotes.length === 0
          ? "Repository has no GitHub remote configured."
          : "Repository has no GitHub remote (existing remotes do not point at GitHub).",
    };
  }
  return { ok: true };
}

export async function initializeProject(
  input: InitInput,
  deps: InitDependencies,
): Promise<InitOutcome> {
  const { git, fs } = deps;

  const rootResult = await resolveRepositoryRoot(input.cwd, git);
  if (!rootResult.ok) {
    return rootResult;
  }
  const root = rootResult.root;

  const remoteResult = await verifyGitHubRemote(root, git);
  if (!remoteResult.ok) {
    return remoteResult;
  }

  const configTarget = path.join(root, CONFIG_FILE_NAME);
  let configExists: boolean;
  try {
    configExists = await fs.exists(configTarget);
  } catch (error) {
    return {
      ok: false,
      error: `Unable to read ${CONFIG_FILE_NAME}: ${errorDetail(error)}`,
    };
  }
  if (configExists) {
    let existing: string;
    try {
      existing = await fs.readText(configTarget);
    } catch (error) {
      return {
        ok: false,
        error: `Unable to read ${CONFIG_FILE_NAME}: ${errorDetail(error)}`,
      };
    }
    const parsed = parseConfig(existing);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `Existing ${CONFIG_FILE_NAME} is invalid: ${parsed.error}`,
      };
    }
  }

  const gitignoreTarget = path.join(root, GITIGNORE_FILE_NAME);
  let gitignoreExists: boolean;
  try {
    gitignoreExists = await fs.exists(gitignoreTarget);
  } catch (error) {
    return {
      ok: false,
      error: `Unable to read ${GITIGNORE_FILE_NAME}: ${errorDetail(error)}`,
    };
  }
  let gitignoreContent = "";
  if (gitignoreExists) {
    try {
      gitignoreContent = await fs.readText(gitignoreTarget);
    } catch (error) {
      return {
        ok: false,
        error: `Unable to read ${GITIGNORE_FILE_NAME}: ${errorDetail(error)}`,
      };
    }
  }

  const stateRoot = path.join(root, STATE_DIR_NAME);
  const stateDirs = [
    stateRoot,
    ...STATE_SUBDIRS.map((name) => path.join(stateRoot, name)),
  ];
  const missingStateDirs: string[] = [];
  for (const dir of stateDirs) {
    let exists: boolean;
    try {
      exists = await fs.exists(dir);
    } catch (error) {
      return {
        ok: false,
        error: `Unable to create ${STATE_DIR_DISPLAY}: ${errorDetail(error)}`,
      };
    }
    if (exists) {
      // mkdir({ recursive: true }) is a no-op on directories and rejects files.
      try {
        await fs.ensureDir(dir);
      } catch (error) {
        return {
          ok: false,
          error: `Unable to create ${STATE_DIR_DISPLAY}: ${errorDetail(error)}`,
        };
      }
    } else {
      missingStateDirs.push(dir);
    }
  }

  let configCreated = false;
  if (!configExists) {
    try {
      await fs.writeText(configTarget, serializeConfig(defaultConfig()));
    } catch (error) {
      return {
        ok: false,
        error: `Unable to write ${CONFIG_FILE_NAME}: ${errorDetail(error)}`,
      };
    }
    configCreated = true;
  }

  let stateCreated = false;
  for (const dir of missingStateDirs) {
    try {
      await fs.ensureDir(dir);
    } catch (error) {
      return {
        ok: false,
        error: `Unable to create ${STATE_DIR_DISPLAY}: ${errorDetail(error)}`,
      };
    }
    stateCreated = true;
  }

  let gitignoreUpdated = false;
  if (!gitignoreExists || !isLoomcodeIgnored(gitignoreContent)) {
    const updated = appendLoomcodeIgnore(gitignoreContent);
    try {
      await fs.writeText(gitignoreTarget, updated);
    } catch (error) {
      return {
        ok: false,
        error: `Unable to write ${GITIGNORE_FILE_NAME}: ${errorDetail(error)}`,
      };
    }
    gitignoreUpdated = true;
  }

  return {
    ok: true,
    repositoryRoot: root,
    configPath: CONFIG_FILE_NAME,
    stateDir: STATE_DIR_DISPLAY,
    configCreated,
    stateCreated,
    gitignoreUpdated,
  };
}
